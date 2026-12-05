import { observe, workflowState, type WorkflowState } from './workflow'
import type { CreatedBranchProof, RemovedBranchProof } from './merged-cleanup'
import { metadata, taskOrder, type RoleAgents, type IssueMetadata, type Provider } from './metadata'
import { admissionPaths, orderedAdmissions, pathKey } from './merge-admission'
import type { MergeResult } from './merge'
import { advanceEffort, currentEffort, effortFreshMs, parseEffortEstimate, type EffortEstimate, type EffortHistory } from './effort'

export interface PipelineConfig {
  branchPrefix?: 'story/'
  roleAgents?: RoleAgents
  id: string
  repository: string
  projectId: string
  hostId?: string
  base: string
  agent: string
  maxRemediations: number
  assisted?: boolean
  sensitivePaths?: string[]
  agentTimeoutMs?: number
}

export interface PipelineIssue extends IssueMetadata {
  number: number
  title: string
  body?: string
  dependsOn: number[]
}

export function worktreeName(id:string, issue:number) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(id) || !Number.isSafeInteger(issue) || issue < 1)
    throw new Error('Invalid issue or execution for branch naming')
  return 'autopilot-' + issue + '-' + id
}

export function issueBranch(config:Pick<PipelineConfig,'id'|'branchPrefix'>, issue:Pick<PipelineIssue,'number'|'title'>) {
  const local = worktreeName(config.id,issue.number)
  if (config.branchPrefix === undefined) return local
  if (config.branchPrefix !== 'story/') throw new Error('Unsupported branch prefix')
  const slug = issue.title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+/,'').slice(0,32).replace(/-+$/,'') || 'issue'
  return config.branchPrefix + issue.number + '-' + slug + '-' + config.id
}
export interface ReviewFinding {severity: 'blocker' | 'major' | 'minor' | 'info'; path: string; line: number; message: string}

export type Phase = 'queued' | 'implement' | 'working' | 'pull' | 'review' | 'reviewing' |
  'checks' | 'approval' | 'merge' | 'remediate' | 'cleanup' | 'complete' | 'blocked' | 'cancelled'
export interface PipelineTask extends PipelineIssue {
  operatorApproval?: {runId:string;pr:number;head:string;generation:number}
  activityAt?: number
  effort?: EffortEstimate
  effortHistory?: EffortHistory
  effortLastKnown?: true
  effortNotBefore?: number
  phase: Phase
  failure?: boolean
  history?: {state: WorkflowState; at: string}[]
  attempts: number
  activity: string[]
  workspace?: string
  branch?: string
  localBranch?: string
  reviewIntent?: {id:string;head:string;workspace?:string;launching?:boolean}
  initialPanes?: Record<string,{id:string; incarnation:string; outputAt:number}[]>
  createdBranches?: Record<string,CreatedBranchProof>
  cleanupJournal?: Record<string,{path:string;common:string;branch:string;head:string;confirmed:boolean;instance?:string;removedBranch?:RemovedBranchProof}>
  reviewWorkspaces?: {workspace: string; branch: string; head: string; terminal?: string}[]
  assignment?: {id: string; startHead: string; startedAt?: number; deadline: number; workspace: string; role: 'author' | 'reviewer'}
  nativeLaunches?: {workspace:string;assignment:string;terminal:string;paneKey:string;operation:string;closed?:boolean}[]
  completedTerminals?: {id: string; stateStartedAt: number}[]
  authoredHead?: string
  baseSha?: string
  author?: string
  reviewer?: string
  terminals: string[]
  pr?: number
  prCreatedAt?: number
  admission?: {head:string;ready:boolean;paths?:string[]}
  queueRecheck?: {head:string;at:number}
  url?: string
  head?: string
  approvedHead?: string
  submittedHead?: string
  findings?: ReviewFinding[]
  reason?: string
  pending?: Phase
  paused?: boolean
  retryWait?: { attempt: number; next: number; operation: string }
  retryPhase?: Phase
  ciFailures?: string[]
}
export interface PipelineRun {
  config: PipelineConfig & {concurrency?:number;providerCaps?:Partial<Record<Provider,number>>}
  status: 'running' | 'paused' | 'complete' | 'blocked'
  tasks: PipelineTask[]
}
export interface PipelineStore {
  load(): Promise<PipelineRun | null>
  save(run: PipelineRun): Promise<void>
}
export interface PipelineExecution {
  readEffort?(config: PipelineConfig, task: PipelineTask): Promise<EffortEstimate | undefined>
  create(config: PipelineConfig, task: PipelineTask): Promise<{workspace: string; branch: string; localBranch?: string; baseSha?: string}>
  launch(config: PipelineConfig, task: PipelineTask, role: 'implement' | 'review' | 'remediate', checkpoint?:()=>Promise<void>): Promise<string>
  stopTerminal?(task:PipelineTask,workspace:string,terminal:string):Promise<void>
  recoverReview?(config:PipelineConfig,task:PipelineTask):Promise<void>
  poll(task: PipelineTask, role: 'author' | 'reviewer'): Promise<{
    state: 'waiting' | 'done' | 'failed'; activeSince?:number; head?: string; approved?: boolean; detail?: string; findings?: ReviewFinding[]
  }>
  cleanup(config: PipelineConfig, task: PipelineTask, checkpoint?: () => Promise<void>, beforeRemove?: () => Promise<void>): Promise<void>
  publish?(config: PipelineConfig, task: PipelineTask, beforePush?:()=>Promise<void>): Promise<string>
}
export interface PipelineGithub {
  /** Acquire or renew the durable remote claim for this run/issue; reject if another run owns it. */
  claim(config: PipelineConfig, task: PipelineTask): Promise<void | { completedPr: number; url: string }>
  release(config: PipelineConfig, task: PipelineTask): Promise<void>
  pull(config: PipelineConfig, task: PipelineTask): Promise<{number: number; url: string; head: string}>
  inspect(config: PipelineConfig, task: PipelineTask): Promise<{
    head: string; merged: boolean; checks: 'pending' | 'passed' | 'failed'; detail?: string; failedChecks?: string[]; createdAt?:number
    admission?:PipelineTask['admission']
  }>
  merge(config: PipelineConfig, task: PipelineTask, expectedHead: string): Promise<MergeResult | void>
}
const sha = /^[0-9a-f]{40}$/i
export function hasOperatorApproval(c:PipelineConfig,t:PipelineTask) {
  const consent=t.operatorApproval
  return c.assisted===true && t.phase==='merge' && !!consent && consent.runId===c.id && !!t.pr && consent.pr===t.pr &&
    sha.test(consent.head) && consent.head===t.approvedHead && consent.head===t.head &&
    Number.isSafeInteger(consent.generation) && consent.generation>0
}
export class RetryableRead extends Error {
  constructor(readonly operation: string, detail: string, readonly contention = false) { super(detail) }
}

// Only wrap operations known to have no external side effects. GitHub error output can contain credentials.
export async function safeRead<T>(operation: string, fn: () => Promise<T>): Promise<T> {
  try { return await fn() }
  catch (error) {
    const text = error instanceof Error ? error.message : ''
    if (/permission|forbidden|authentication|invalid|digest|unauthorized/i.test(text)) throw error
    if (/rate limit|HTTP 429/i.test(text)) throw new RetryableRead(operation, 'GitHub rate limit')
    if (/connectivity or timeout|network|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP 50[234]/i.test(text)) throw new RetryableRead(operation, 'Network or service temporarily unavailable')
    throw error
  }
}

class MergeConflict extends Error {}
export function checkMergeConflict(state: string, mergeState: string) {
  if (state === 'OPEN' && mergeState === 'DIRTY') throw new MergeConflict('Merge conflict. Pause and reconcile the PR branch with its base manually, preserving linear history. Retry to inspect the resolved head and obtain fresh review.')
}
const settled = (phase: Phase) => ['complete', 'cancelled', 'blocked'].includes(phase)
function validate(config: PipelineConfig, issues: PipelineIssue[]) {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(config.id) || !config.projectId || !config.agent || !config.base ||
      !/^[\w.-]+\/[\w.-]+$/.test(config.repository) ||
      !Number.isSafeInteger(config.maxRemediations) || config.maxRemediations < 0 ||
      (config.agentTimeoutMs !== undefined && (!Number.isSafeInteger(config.agentTimeoutMs) || config.agentTimeoutMs < 1)))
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

function interruptEffort(t:PipelineTask, now:number) {
  delete t.effortHistory
  if (t.assignment) t.effortNotBefore=now
  if (t.effort) t.effortLastKnown=true
}

function transition(t: PipelineTask, phase: Phase, reason?: string) {
  if (phase!=='merge') delete t.operatorApproval
  if (t.phase !== phase || !['working','reviewing'].includes(phase)) {
    delete t.effort
    delete t.effortHistory
    delete t.effortLastKnown
    delete t.effortNotBefore
  }
  t.activityAt=Date.now()
  t.phase = phase
  t.reason = reason
  observe(t,workflowState(t))
  t.activity.unshift(reason ? phase + ' — ' + reason : phase)
  t.activity.length = Math.min(t.activity.length, 100)
}
function remediate(t: PipelineTask, config: PipelineConfig, reason: string) {
  delete t.approvedHead
  if (t.attempts >= config.maxRemediations) {
    t.failure = true
    return transition(t, 'blocked', 'Remediation limit reached. ' + reason)
  }
  t.attempts++
  transition(t, 'remediate', reason)
}
function recordHead(t: PipelineTask, head: string) {
  if (!sha.test(head)) throw new Error('GitHub did not provide a full head SHA')
  t.head = head
  delete t.approvedHead
  delete t.submittedHead
  delete t.admission
  delete t.queueRecheck
}

export class PipelineController {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(private store: PipelineStore, private execution: PipelineExecution, private github: PipelineGithub,
    private clock: { now: () => number; random: () => number } = { now:Date.now, random:Math.random }, private checkpoint:()=>void = () => {}) {}
  private defer(t: PipelineTask, error: unknown) {
    if (!(error instanceof RetryableRead)) return false
    const attempt = (t.retryWait?.operation === error.operation ? t.retryWait.attempt : 0) + 1
    if (!error.contention && attempt > 6) {
      delete t.retryWait
      return false
    }
    const base = Math.min(300_000, 15_000 * 2 ** Math.min(5,attempt - 1))
    const delay = Math.min(300_000, Math.round(base * (0.8 + 0.4 * this.clock.random())))
    t.retryWait = { attempt:Math.min(attempt,7), next:this.clock.now() + delay, operation:error.operation }
    interruptEffort(t,this.clock.now())
    transition(t,t.phase,error.operation + ': ' + error.message + '. Recheck at ' + new Date(t.retryWait.next).toISOString())
    return true
  }
  private serialized<T>(f: () => Promise<T>): Promise<T> {
    const result = this.tail.then(f)
    this.tail = result.catch(() => undefined)
    return result
  }
  private async loadRun() {
    const run = await this.store.load()
    if (run?.config && ('concurrency' in run.config || 'providerCaps' in run.config)) {
      delete run.config.concurrency
      delete run.config.providerCaps
      if (run.status === 'blocked' && run.tasks.some(t => !t.paused && !settled(t.phase) &&
          (t.phase !== 'queued' || t.dependsOn.every(n => run.tasks.some(d => d.number === n && d.phase === 'complete')))))
        run.status = 'running'
      await this.store.save(run)
    }
    return run
  }
  get() { return this.serialized(() => this.loadRun()) }
  start(config: PipelineConfig, issues: PipelineIssue[]) {
    return this.serialized(async () => {
      validate(config, issues)
      const previous = await this.store.load()
      if (previous && previous.status !== 'complete') throw new Error('An unfinished run already exists')
      const tasks: PipelineTask[] = issues.map(issue => ({...issue,...metadata(issue.body ?? '')})).sort(taskOrder)
        .map(issue => ({...issue, branch: issueBranch(config,issue), phase: 'queued', activityAt:this.clock.now(), attempts: 0, activity: ['queued'], terminals: []}))
      const run: PipelineRun = {config, status: 'running', tasks}
      await this.store.save(run)
      return run
    })
  }
  private edit(f: (run: PipelineRun) => void | Promise<void>) {
    return this.serialized(async () => {
      const run = await this.loadRun()
      if (!run) throw new Error('No pipeline run')
      await f(run)
      await this.store.save(run)
      return run
    })
  }
  pause() { return this.edit(run => {
    if (run.status !== 'complete') run.status = 'paused'
    for (const t of run.tasks) delete t.operatorApproval
  }) }
  resume() { return this.edit(run => {
    if (run.status === 'paused') {
      for (const t of run.tasks) interruptEffort(t,this.clock.now())
      run.status = 'running'
    }
  }) }
  action(number: number, action: 'pause' | 'resume' | 'cancel' | 'approve' | 'retry', approval?:PipelineTask['operatorApproval']) {
    return this.edit(run => {
      const t = run.tasks.find(t => t.number === number)
      if (!t || t.pending) throw new Error('Task needs reconciliation')
      if (action==='approve' && approval && run.config.assisted===true && run.status==='running' && !t.paused &&
          t.phase==='approval' && !t.submittedHead && approval.runId===run.config.id && approval.pr===t.pr &&
          sha.test(approval.head) && approval.head===t.head && t.head===t.approvedHead && Number.isSafeInteger(approval.generation) && approval.generation>0) {
        t.operatorApproval=approval
        transition(t,'merge')
      } else if (action === 'pause' && !settled(t.phase)) {
        delete t.operatorApproval
        if (!t.paused) t.activityAt=this.clock.now()
        t.paused=true
      } else if (action === 'resume' && t.paused) {
        t.activityAt=this.clock.now()
        interruptEffort(t,this.clock.now())
        t.paused=false
      } else if (action === 'cancel' && t.phase === 'queued' && !t.workspace) transition(t, 'cancelled')
      else if (action === 'retry' && t.phase === 'blocked' && t.retryPhase) {
        transition(t, t.retryPhase)
        delete t.retryPhase
        if (run.status === 'blocked') run.status = 'running'
      } else throw new Error('Action unavailable for this task')
    })
  }
  tick(heartbeatOnly = false) {
    return this.edit(async run => {
      if (run.status !== 'running') return
      const work = [...run.tasks].sort(taskOrder)
      const completed=new Set(work.filter(t=>t.phase==='complete').map(t=>t.number))
      const admissions = orderedAdmissions(work.filter(t=>t.phase==='merge'),completed)
      const admittedPaths=new Map<string,number>()
      for (const t of [...work.filter(t=>t.phase!=='merge'),...admissions]) {
        this.checkpoint()
        if (t.paused || settled(t.phase) || (t.retryWait && t.retryWait.next > this.clock.now())) continue
        if (heartbeatOnly && (t.phase === 'queued' || t.pending)) continue
        if (t.pending) {
          transition(t, 'blocked', 'Reconcile interrupted ' + t.pending + ' operation before continuing')
          continue
        }
        if (t.retryWait) interruptEffort(t,this.clock.now())
        if (t.phase === 'queued') {
          if (!t.dependsOn.every(n => run.tasks.some(d => d.number === n && d.phase === 'complete'))) continue
        }
        const phase = t.phase
        const mutation = ['queued','implement','remediate','review','pull','merge','cleanup'].includes(phase)
        try {
          const result = await this.github.claim(run.config, t)
          if (result) {
            if (phase !== 'queued' || t.workspace || t.terminals.length || t.pending) throw new Error('Cannot adopt external completion after local execution')
            t.pr = result.completedPr
            t.url = result.url
            delete t.retryWait
            transition(t,'complete','Completed externally in verified merged PR #' + result.completedPr)
            await this.store.save(run)
            continue
          }
        } catch (error) {
          if (this.defer(t,error)) { await this.store.save(run); continue }
          t.retryPhase = phase
          transition(t, 'blocked', 'Remote ownership unavailable. ' + String(error))
          await this.store.save(run)
          continue
        }
        this.checkpoint()
        if (heartbeatOnly) { interruptEffort(t,this.clock.now()); continue }
        if (phase==='merge' && (run.config.assisted===false || hasOperatorApproval(run.config,t))) {
          const wait=t.queueRecheck, remaining=(wait?.at ?? 0)-this.clock.now()
          if (wait && wait.head===t.head && remaining>0 && remaining<=60_000) continue
          delete t.queueRecheck
          const unresolved = t.dependsOn.find(n=>!run.tasks.some(d=>d.number===n && d.phase==='complete'))
          if (unresolved!==undefined) {
            t.reason='Waiting for dependency #'+unresolved+' before queue admission'
            continue
          }
          const prior=admissionPaths(t)?.map(p=>admittedPaths.get(pathKey(p))).find(n=>n!==undefined)
          if (prior!==undefined) {
            t.reason='Recheck overlapping files after queue admission of PR #'+prior
            continue
          }
        }
        if (mutation) {
          if (phase === 'queued') observe(t,'CLAIMED')
          t.pending = phase
          observe(t,workflowState(t))
          await this.store.save(run)
        }
        try {
          await this.advance(run.config, t, () => this.store.save(run))
          if (phase==='merge' && t.pr && t.head && t.submittedHead===t.head)
            for (const path of admissionPaths(t) ?? []) admittedPaths.set(pathKey(path),t.pr)
          if (t.retryWait && t.reason?.includes('. Recheck at ')) delete t.reason
          delete t.retryWait
          delete t.pending
        } catch (error) {
          if (this.defer(t,error)) {
            delete t.pending
            await this.store.save(run)
            continue
          }
          if (error instanceof MergeConflict) {
            delete t.pending
            t.retryPhase = 'checks'
          } else if (!mutation) t.retryPhase = phase
          transition(t, 'blocked', String(error))
        }
        await this.store.save(run)
      }
      if (run.tasks.every(t => t.phase === 'complete' || t.phase === 'cancelled')) run.status = 'complete'
      else if (run.tasks.every(t => settled(t.phase) || (t.phase === 'queued' &&
        t.dependsOn.some(n => run.tasks.find(d => d.number === n)?.phase !== 'complete'))) &&
        run.tasks.some(t => t.phase === 'blocked' || t.phase === 'cancelled')) run.status = 'blocked'
    })
  }
  private async advance(c: PipelineConfig, t: PipelineTask, checkpoint:()=>Promise<void>) {
    switch (t.phase) {
      case 'queued':
        Object.assign(t, await this.execution.create(c, t))
        return transition(t, 'implement')
      case 'implement': case 'remediate': case 'review': {
        const review = t.phase === 'review'
        const terminal = await this.execution.launch(c, t, t.phase, checkpoint)
        if (!terminal || t.terminals.includes(terminal)) throw new Error('Expected a fresh agent terminal')
        if (review) { t.reviewer = terminal; delete t.reviewIntent }
        else t.author = terminal
        t.terminals.push(terminal)
        return transition(t, review ? 'reviewing' : 'working')
      }
      case 'working': case 'reviewing': {
        const review = t.phase === 'reviewing'
        const report = await this.execution.poll(t, review ? 'reviewer' : 'author')
        if (report.state === 'waiting') {
          // Agent effort is advisory. Only the completion receipt and actual host state drive transitions.
          const assignment = t.assignment
          const now=this.clock.now()
          const activeTurn=report.activeSince
          if (!assignment?.startedAt || activeTurn===undefined || !Number.isSafeInteger(activeTurn) ||
              activeTurn<=0 || activeTurn>now || now>=assignment.deadline) {
            if (!currentEffort(t,now)) delete t.effort
            interruptEffort(t,now)
            return
          }
          const prior=parseEffortEstimate(t.effort,assignment.id)
          let next: EffortEstimate | undefined
          if (this.execution.readEffort) {
            try { next = parseEffortEstimate(await this.execution.readEffort(c,t),assignment.id) }
            catch { /* An absent, unreadable or partially written checkpoint supplies no estimate. */ }
          }
          const readAt=this.clock.now()
          if (!next || next.observedAt<assignment.startedAt-1000 || next.observedAt>readAt+1000 ||
              readAt-next.observedAt>=effortFreshMs || (prior && next.observedAt<prior.observedAt)) {
            // The live poll verified the terminal and workspace. Preserve only a fresh reading for this nonce.
            if (!currentEffort(t,readAt)) delete t.effort
            interruptEffort(t,readAt)
            return
          }
          t.effort=next
          const activeSince=Math.max(assignment.startedAt,activeTurn,t.effortNotBefore ?? 0)
          if (next.observedAt<activeSince) t.effortLastKnown=true
          else delete t.effortLastKnown
          t.effortHistory=advanceEffort(t.effortHistory,next,activeSince,readAt)
          return
        }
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
        if (Number.isFinite(pr.createdAt)) t.prCreatedAt=pr.createdAt
        if (pr.admission) t.admission=pr.admission
        if (pr.head !== t.head) {
          recordHead(t, pr.head)
          return transition(t, pr.merged ? 'blocked' : 'review', 'PR head changed')
        }
        if (!t.approvedHead || t.approvedHead !== pr.head) return transition(t, 'review')
        if (pr.merged) {
          observe(t,'MERGED')
          return transition(t,'cleanup')
        }
        if (t.submittedHead === pr.head) {
          if (pr.checks === 'failed') transition(t, 'blocked', 'Checks failed after queue submission; reconcile the queue entry')
          return
        }
        if (pr.checks === 'failed') {
          if (pr.failedChecks?.length) {
            const signature = JSON.stringify([...new Set(pr.failedChecks)].sort())
            if (t.ciFailures?.includes(signature)) {
              t.failure = true
              return transition(t,'blocked','Same CI checks failed after repair. Inspect the failing jobs before continuing. ' + (pr.detail ?? ''))
            }
            ;(t.ciFailures ??= []).push(signature)
          }
          return remediate(t, c, pr.detail || 'Required checks failed')
        }
        if (pr.checks !== 'passed') return t.phase === 'merge' ? transition(t, 'checks') : undefined
        if (t.phase === 'approval') return
        if (t.phase === 'checks') return transition(t, c.assisted !== false ? 'approval' : 'merge')
        // A persisted manual approval from an older client is not autonomous consent.
        if (c.assisted!==false && !hasOperatorApproval(c,t)) return transition(t,'approval')
        const result = await this.github.merge(c, t, t.approvedHead)
        if (result==='queueBusy' || result==='dependency') {
          t.queueRecheck={head:t.approvedHead,at:this.clock.now()+60_000}
          t.reason=result==='dependency' ? 'Waiting for confirmed completion of dependency issues' : 'Waiting to recheck changed files against the GitHub merge queue'
          return
        }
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
