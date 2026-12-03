export interface PipelineConfig {
  id: string
  repository: string
  projectId: string
  hostId?: string
  base: string
  agent: string
  maxRemediations: number
  concurrency?: number
  assisted?: boolean
  sensitivePaths?: string[]
  agentTimeoutMs?: number
}

export interface PipelineIssue {
  number: number
  title: string
  body?: string
  dependsOn: number[]
}
export interface ReviewFinding {severity: 'blocker' | 'major' | 'minor' | 'info'; path: string; line: number; message: string}

export type Phase = 'queued' | 'implement' | 'working' | 'pull' | 'review' | 'reviewing' |
  'checks' | 'approval' | 'merge' | 'remediate' | 'cleanup' | 'complete' | 'blocked' | 'cancelled'
export interface PipelineTask extends PipelineIssue {
  phase: Phase
  attempts: number
  activity: string[]
  workspace?: string
  branch?: string
  localBranch?: string
  initialPanes?: Record<string,{id:string; incarnation:string; outputAt:number}[]>
  cleanupJournal?: Record<string,{path:string;common:string;branch:string;head:string;confirmed:boolean}>
  reviewWorkspaces?: {workspace: string; branch: string; head: string; terminal?: string}[]
  assignment?: {id: string; startHead: string; deadline: number; workspace: string; role: 'author' | 'reviewer'}
  completedTerminals?: {id: string; stateStartedAt: number}[]
  authoredHead?: string
  baseSha?: string
  author?: string
  reviewer?: string
  terminals: string[]
  pr?: number
  url?: string
  head?: string
  approvedHead?: string
  submittedHead?: string
  findings?: ReviewFinding[]
  reason?: string
  pending?: Phase
  paused?: boolean
  retryPhase?: Phase
}
export interface PipelineRun {
  config: PipelineConfig
  status: 'running' | 'paused' | 'complete' | 'blocked'
  tasks: PipelineTask[]
}
export interface PipelineStore {
  load(): Promise<PipelineRun | null>
  save(run: PipelineRun): Promise<void>
}
export interface PipelineExecution {
  create(config: PipelineConfig, task: PipelineTask): Promise<{workspace: string; branch: string; localBranch?: string; baseSha?: string}>
  launch(config: PipelineConfig, task: PipelineTask, role: 'implement' | 'review' | 'remediate'): Promise<string>
  poll(task: PipelineTask, role: 'author' | 'reviewer'): Promise<{
    state: 'waiting' | 'done' | 'failed'; head?: string; approved?: boolean; detail?: string; findings?: ReviewFinding[]
  }>
  cleanup(config: PipelineConfig, task: PipelineTask, checkpoint?: () => Promise<void>): Promise<void>
  publish?(config: PipelineConfig, task: PipelineTask): Promise<string>
}
export interface PipelineGithub {
  /** Acquire or renew the durable remote claim for this run/issue; reject if another run owns it. */
  claim(config: PipelineConfig, task: PipelineTask): Promise<void>
  release(config: PipelineConfig, task: PipelineTask): Promise<void>
  pull(config: PipelineConfig, task: PipelineTask): Promise<{number: number; url: string; head: string}>
  inspect(config: PipelineConfig, task: PipelineTask): Promise<{
    head: string; merged: boolean; checks: 'pending' | 'passed' | 'failed'; detail?: string
  }>
  merge(config: PipelineConfig, task: PipelineTask, expectedHead: string): Promise<'waiting' | 'queued' | 'merged' | void>
}
const sha = /^[0-9a-f]{40}$/i
const settled = (phase: Phase) => ['complete', 'cancelled', 'blocked'].includes(phase)
function occupiesSlot(t: PipelineTask) {
  if (t.phase !== 'blocked') return !settled(t.phase) && t.phase !== 'queued'
  const terminal = t.assignment?.role === 'author' ? t.author : t.reviewer
  return !!(t.pending || (t.assignment && !t.completedTerminals?.some(e => e.id === terminal)))
}

function validate(config: PipelineConfig, issues: PipelineIssue[]) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(config.id) || !config.projectId || !config.agent || !config.base ||
      !/^[\w.-]+\/[\w.-]+$/.test(config.repository) ||
      !Number.isSafeInteger(config.maxRemediations) || config.maxRemediations < 0 ||
      (config.agentTimeoutMs !== undefined && (!Number.isSafeInteger(config.agentTimeoutMs) || config.agentTimeoutMs < 1)) ||
      !Number.isSafeInteger(config.concurrency ?? 1) || (config.concurrency ?? 1) < 1)
    throw new Error('Invalid pipeline configuration')
  const deps = new Map(issues.map(i => [i.number, i.dependsOn]))
  if (!issues.length || deps.size !== issues.length || issues.some(i =>
    !Number.isSafeInteger(i.number) || i.number < 1 || !i.title || !Array.isArray(i.dependsOn)))
    throw new Error('Expected unique, positive issue numbers and titles')
  const visiting = new Set<number>(), done = new Set<number>()
  function visit(n: number) {
    if (done.has(n)) return
    if (!deps.has(n) || visiting.has(n)) throw new Error('Missing or cyclic dependency at issue #' + n)
    visiting.add(n)
    for (const d of deps.get(n)!) visit(d)
    visiting.delete(n)
    done.add(n)
  }
  for (const issue of issues) visit(issue.number)
}

function transition(t: PipelineTask, phase: Phase, reason?: string) {
  t.phase = phase
  t.reason = reason
  t.activity.unshift(reason ? phase + ' — ' + reason : phase)
  t.activity.length = Math.min(t.activity.length, 100)
}
function remediate(t: PipelineTask, config: PipelineConfig, reason: string) {
  delete t.approvedHead
  if (t.attempts >= config.maxRemediations) return transition(t, 'blocked', 'Remediation limit reached. ' + reason)
  t.attempts++
  transition(t, 'remediate', reason)
}
function recordHead(t: PipelineTask, head: string) {
  if (!sha.test(head)) throw new Error('GitHub did not provide a full head SHA')
  t.head = head
  delete t.approvedHead
  delete t.submittedHead
}

export class PipelineController {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(private store: PipelineStore, private execution: PipelineExecution, private github: PipelineGithub) {}
  private serialized<T>(f: () => Promise<T>): Promise<T> {
    const result = this.tail.then(f)
    this.tail = result.catch(() => undefined)
    return result
  }
  get() { return this.serialized(() => this.store.load()) }
  start(config: PipelineConfig, issues: PipelineIssue[]) {
    return this.serialized(async () => {
      validate(config, issues)
      const previous = await this.store.load()
      if (previous && previous.status !== 'complete') throw new Error('An unfinished run already exists')
      const tasks: PipelineTask[] = [...issues].sort((a,b) => a.number - b.number)
        .map(issue => ({...issue, branch: 'autopilot-' + issue.number + '-' + config.id, phase: 'queued', attempts: 0, activity: ['queued'], terminals: []}))
      const run: PipelineRun = {config, status: 'running', tasks}
      await this.store.save(run)
      return run
    })
  }
  private edit(f: (run: PipelineRun) => void | Promise<void>) {
    return this.serialized(async () => {
      const run = await this.store.load()
      if (!run) throw new Error('No pipeline run')
      await f(run)
      await this.store.save(run)
      return run
    })
  }
  pause() { return this.edit(run => { if (run.status === 'running') run.status = 'paused' }) }
  resume() { return this.edit(run => { if (run.status === 'paused') run.status = 'running' }) }
  action(number: number, action: 'pause' | 'resume' | 'cancel' | 'approve' | 'retry') {
    return this.edit(run => {
      const t = run.tasks.find(t => t.number === number)
      if (!t || t.pending) throw new Error('Task needs reconciliation')
      if (action === 'approve' && t.phase === 'approval' && !t.submittedHead && t.head === t.approvedHead) transition(t, 'merge')
      else if (action === 'pause' && !settled(t.phase)) t.paused = true
      else if (action === 'resume' && t.paused) t.paused = false
      else if (action === 'cancel' && t.phase === 'queued' && !t.workspace) transition(t, 'cancelled')
      else if (action === 'retry' && t.phase === 'blocked' && t.retryPhase) {
        transition(t, t.retryPhase)
        delete t.retryPhase
        if (run.status === 'blocked') run.status = 'running'
      } else throw new Error('Action unavailable for this task')
    })
  }
  tick() {
    return this.edit(async run => {
      if (run.status !== 'running') return
      for (const t of run.tasks) {
        if (t.paused || settled(t.phase)) continue
        if (t.pending) {
          transition(t, 'blocked', 'Reconcile interrupted ' + t.pending + ' operation before continuing')
          continue
        }
        if (t.phase === 'queued') {
          const deps = run.tasks.filter(d => t.dependsOn.includes(d.number))
          if (deps.some(d => d.phase !== 'complete')) continue
          const active = run.tasks.filter(occupiesSlot)
          if (active.length >= (run.config.concurrency ?? 1)) continue
        }
        const phase = t.phase
        const mutation = ['queued','implement','remediate','review','pull','merge','cleanup'].includes(phase)
        try {
          await this.github.claim(run.config, t)
        } catch (error) {
          t.retryPhase = phase
          transition(t, 'blocked', 'Remote ownership unavailable. ' + String(error))
          await this.store.save(run)
          continue
        }
        if (mutation) {
          t.pending = phase
          await this.store.save(run)
        }
        try {
          await this.advance(run.config, t)
          delete t.pending
        } catch (error) {
          if (!mutation) t.retryPhase = phase
          transition(t, 'blocked', String(error))
        }
        await this.store.save(run)
      }
      if (run.tasks.every(t => t.phase === 'complete' || t.phase === 'cancelled')) run.status = 'complete'
      else if (run.tasks.filter(t => t.phase === 'blocked' && occupiesSlot(t)).length >= (run.config.concurrency ?? 1)) run.status = 'blocked'
      else if (run.tasks.every(t => settled(t.phase) || (t.phase === 'queued' &&
        t.dependsOn.some(n => run.tasks.find(d => d.number === n)?.phase !== 'complete'))) &&
        run.tasks.some(t => t.phase === 'blocked' || t.phase === 'cancelled')) run.status = 'blocked'
    })
  }
  private async advance(c: PipelineConfig, t: PipelineTask) {
    switch (t.phase) {
      case 'queued':
        Object.assign(t, await this.execution.create(c, t))
        return transition(t, 'implement')
      case 'implement': case 'remediate': case 'review': {
        const review = t.phase === 'review'
        const terminal = await this.execution.launch(c, t, t.phase)
        if (!terminal || t.terminals.includes(terminal)) throw new Error('Expected a fresh agent terminal')
        if (review) t.reviewer = terminal
        else t.author = terminal
        t.terminals.push(terminal)
        return transition(t, review ? 'reviewing' : 'working')
      }
      case 'working': case 'reviewing': {
        const review = t.phase === 'reviewing'
        const report = await this.execution.poll(t, review ? 'reviewer' : 'author')
        if (report.state === 'waiting') return
        if (report.state === 'failed') return transition(t, 'blocked', report.detail || 'Agent failed')
        if (!review) {
          t.authoredHead = report.head
          return transition(t, 'pull', report.detail)
        }
        if (report.head !== t.head || !t.head || t.author === t.reviewer)
          return transition(t, 'blocked', 'Review did not identify the assigned head and independent reviewer')
        t.findings = report.findings
        if (report.approved !== true) return remediate(t, c, report.detail || 'Reviewer requested changes')
        t.approvedHead = t.head
        return transition(t, 'checks', report.detail)
      }
      case 'pull': {
        const expected = await this.execution.publish?.(c, t)
        const pr = await this.github.pull(c, t)
        if (expected && expected !== pr.head) throw new Error('PR head differs from the published commit')
        if (t.pr && t.pr !== pr.number) throw new Error('Pull request changed during remediation')
        if (t.attempts && t.head === pr.head) return transition(t, 'blocked', 'Remediation did not change the PR head')
        t.pr = pr.number
        t.url = pr.url
        recordHead(t, pr.head)
        return transition(t, 'review')
      }
      case 'checks': case 'approval': case 'merge': {
        const pr = await this.github.inspect(c, t)
        if (pr.head !== t.head) {
          recordHead(t, pr.head)
          return transition(t, pr.merged ? 'blocked' : 'review', 'PR head changed')
        }
        if (!t.approvedHead || t.approvedHead !== pr.head) return transition(t, 'review')
        if (pr.merged) return transition(t, 'cleanup')
        if (t.submittedHead === pr.head) {
          if (pr.checks === 'failed') transition(t, 'blocked', 'Checks failed after queue submission; reconcile the queue entry')
          return
        }
        if (pr.checks === 'failed') return remediate(t, c, pr.detail || 'Required checks failed')
        if (pr.checks !== 'passed') return t.phase === 'merge' ? transition(t, 'checks') : undefined
        if (t.phase === 'approval') return
        if (t.phase === 'checks') return transition(t, c.assisted !== false ? 'approval' : 'merge')
        const result = await this.github.merge(c, t, t.approvedHead)
        if (result === 'waiting') {
          t.reason = 'Waiting for merge requirements'
          return
        }
        t.submittedHead = t.approvedHead
        return transition(t, 'approval', result === 'queued' ? 'Queued for merge' : 'Waiting for remote merge confirmation')
      }
      case 'cleanup': {
        const pr = await this.github.inspect(c, t)
        if (!pr.merged || pr.head !== t.approvedHead) throw new Error('Cleanup requires remote merge confirmation for the approved head')
        await this.execution.cleanup(c, t)
        await this.github.release(c, t)
        return transition(t, 'complete')
      }
    }
  }
}
