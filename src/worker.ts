import type { OrcaWorkerApi } from 'orca/worker'
import type { AutomationMode, NewIssue, TaskRepository, DashboardAction, DashboardSnapshot, DashboardTask } from './protocol'
import { GitHub } from './github'
import { availableAgents, boundDashboard, memory, readLedger } from './worker-observability'
import type { PipelineRun } from './pipeline'
import { engineFor } from './engine'
import { readConfig } from './config'
import { command, dependencies, githubRead, verifyDesignation } from './policy'

const KEY = 'dashboard.v1'

type Status = 'Idle' | 'Running' | 'Paused' | 'Stopped' | 'Blocked'
type State = { revision: number; project: string; consent: string; status: Status; audit: string[]; mode: AutomationMode; maxConcurrency: number }

export function githubOrigin(raw: string): string {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)\/?$/i.exec(raw.trim())
  const repo = match?.[2].replace(/\.git$/i, '')
  if (!match || !repo || repo === '.' || repo === '..') throw new Error('Origin must identify a GitHub.com repository via HTTPS or SSH.')
  return (match[1] + '/' + repo).toLowerCase()
}

async function load(orca: OrcaWorkerApi): Promise<State> {
  const raw = await orca.storage.get(KEY)
  if (raw === null) return { revision: 0, project: '', consent: '', status: 'Idle', audit: [], mode: 'assisted', maxConcurrency: 3 }
  if (typeof raw !== 'object' || Array.isArray(raw) || typeof raw.project !== 'string' ||
      typeof raw.consent !== 'string' || typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) ||
      !['Idle','Running','Paused','Stopped','Blocked'].includes(String(raw.status)) ||
      !Array.isArray(raw.audit) || !raw.audit.every(entry => typeof entry === 'string')) throw new Error('Stored dashboard state requires recovery.')
  const mode = raw.mode ?? 'assisted'
  const maxConcurrency = raw.maxConcurrency ?? 3
  if (!['observe', 'assisted', 'automatic'].includes(String(mode)) || !validConcurrency(maxConcurrency)) throw new Error('Stored scheduler settings require recovery.')
  return { ...raw, mode, maxConcurrency } as State
}

function validConcurrency(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 30
}

async function projects(orca: OrcaWorkerApi) {
  const result = await orca.host.call('project.list')
  return result.projects.filter(p => p.kind === 'git' && p.hostId === 'local' && !p.hidden)
}

type Adapters = {
  origin(path: string): Promise<string>
  github(repo: string): Pick<GitHub, 'inspect' | 'readyIssues'>
  policy(repo: string, base: string): Promise<{ readyLabel: string; guardedQueue: boolean; preferredAgent?: string }>
  ledger: (repo: string) => ReturnType<typeof readLedger>
  cliAgents: typeof availableAgents
  identity(repo: string): Promise<string>
  createIssue(nodeId: string, title: string, body: string): Promise<number>
  verify: typeof verifyDesignation
  engine: typeof engineFor
}

function reportInspection(view: DashboardSnapshot, info: Awaited<ReturnType<GitHub['inspect']>>, readyLabel: string) {
  const { repo, viewer, labels, protection, rules, workflows, instructions } = info
  const write = ['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)
  view.permissions.push({ label: 'GitHub access', granted: write, detail: viewer + ' · ' + repo.viewerPermission })
  const active = !repo.isArchived && !!repo.defaultBranchRef && repo.hasIssuesEnabled
  const hasLabel = labels.available && labels.value.includes(readyLabel)
  view.readiness.push(
    { label: 'Repository', ready: active, detail: active ? 'Default branch · ' + repo.defaultBranchRef!.name : 'Requires active repository with issues and default branch.' },
    { label: 'Issue label', ready: hasLabel, detail: hasLabel ? readyLabel : 'Required label unavailable · ' + readyLabel },
    { label: 'Branch protection', ready: protection.available, detail: protection.available ? protection.value ? 'Enabled' : 'Disabled' : 'Unknown' },
    { label: 'Branch rules', ready: rules.available, detail: rules.available ? rules.value.map(r => r.type).join(', ') || 'None reported' : 'Unknown' },
    { label: 'Workflows', ready: workflows.available, detail: workflows.available ? workflows.value.map(w => w.name).join(', ') || 'None reported' : 'Unknown' },
    { label: 'Repository instructions', ready: instructions.available, detail: instructions.available ? instructions.value.join(', ') || 'None detected' : 'Unknown' }
  )
  return write && active && hasLabel
}
const defaults: Adapters = {
  async origin(path: string) {
    return githubOrigin(await command('git', ['remote', 'get-url', 'origin'], path))
  },
  github(repo: string) { return new GitHub(repo, args => command('gh', args)) },
  async policy(repo, base) {
    const head = await githubRead<{ sha: string }>(repo, 'commits/' + encodeURIComponent(base))
    const policy = await readConfig(repo, head.sha)
    return { readyLabel: policy.readyLabel, guardedQueue: Boolean(policy.guardedQueue), preferredAgent: policy.agent }
  },
  async identity(repo) {
    const data = JSON.parse(await command('gh', ['api', '--hostname', 'github.com', 'repos/' + repo]))
    if (data.full_name?.toLowerCase() !== repo || typeof data.node_id !== 'string' || !data.node_id) throw new Error('Repository identity unavailable.')
    return data.node_id
  },
  async createIssue(nodeId, title, body) {
    const mutation = 'mutation($repo:ID!, $title:String!, $body:String!) { createIssue(input:{repositoryId:$repo,title:$title,body:$body}) { issue { number } } }'
    const result = JSON.parse(await command('gh', ['api','--hostname','github.com','graphql','-f','query=' + mutation,
      '-f','repo=' + nodeId,'-f','title=' + title,'-f','body=' + body]))
    const number = result.data?.createIssue?.issue?.number
    if (result.errors || !Number.isSafeInteger(number) || number < 1) throw new Error('Issue creation was not confirmed. Check GitHub before retrying.')
    return number
  },
  ledger: repo => readLedger(repo, args => command('gh', args)),
  cliAgents: availableAgents,
  verify: verifyDesignation,
  engine: engineFor
}

function message(error: unknown) { return error instanceof Error ? error.message : 'Operation unavailable.' }

export function register(orca: OrcaWorkerApi, adapters = defaults) {
  let tail = Promise.resolve()
  let pendingPoll = false
  let closed = false
  let lastRevision = 0
  function serial<T>(work: () => Promise<T>) {
    const next = tail.then(work)
    tail = next.then(() => {}, () => {})
    return next
  }
  async function save(s: State, note: string) {
    s.revision = Math.max(Date.now(), lastRevision + 1, s.revision + 1)
    s.audit = [new Date().toISOString() + ' · ' + note, ...s.audit].slice(0, 50)
    await orca.storage.set(KEY, s)
  }
  async function selected(s: State) {
    const project = (await projects(orca)).find(p => p.id === s.project)
    if (!project) throw new Error('Selected repository is unavailable on the local host.')
    return adapters.origin(project.path)
  }
  async function bound(s: State) {
    const repo = await selected(s)
    if (!s.consent || repo !== s.consent) throw new Error('Repository identity changed. Complete setup for the selected origin.')
    return adapters.engine(orca, s.project, repo)
  }

  const jitter = (ms: number) => Math.round(ms * (0.85 + Math.random() * 0.3))
  async function discover(repo: string, onboarded: boolean) {
    const gh = adapters.github(repo)
    const info = await gh.inspect()
    if (info.repo.nameWithOwner.toLowerCase() !== repo || !info.viewer) throw new Error('GitHub identity could not be verified against origin.')
    const { readyLabel, guardedQueue, preferredAgent } = await adapters.policy(repo, info.repo.defaultBranchRef?.name || 'HEAD')
    const tasks: DashboardTask[] = []
    if (onboarded) {
      for (const issue of await gh.readyIssues(readyLabel)) {
        const task: DashboardTask = { id: String(issue.number), issue: '#' + issue.number, title: issue.title,
          stage: 'queue', state: 'Ready', validation: 'Maintainer designation verified', retries: 0,
          dependencies: [], activity: [], actions: [] }
        try {
          await adapters.verify(repo, issue.number, { title: issue.title, body: issue.body ?? '' }, readyLabel)
          task.dependencies = dependencies(issue.body ?? '').map(n => '#' + n)
        } catch (error) {
          task.stage = 'blocked'
          task.state = 'Designation or dependencies require review'
          task.validation = message(error)
        }
        tasks.push(task)
      }
    }
    const [ledger,cliAgents,nodeId] = await Promise.all([
      onboarded ? adapters.ledger(repo).catch(() => undefined) : undefined,
      adapters.cliAgents().catch(() => undefined), adapters.identity(repo)
    ])
    return { info, readyLabel, guardedQueue, preferredAgent, tasks, nodeId, ledger, cliAgents }
  }
  type Discovery = {
    key: string; retryAt: number; failures: number; checkedAt?: number; error?: string
    pending?: Promise<void>; result?: Awaited<ReturnType<typeof discover>>
  }
  let cache: Discovery | undefined

  async function snapshot(s: State, scan = true): Promise<DashboardSnapshot> {
    lastRevision = Math.max(Date.now(), s.revision, lastRevision + 1)
    const view: DashboardSnapshot = {
      revision: lastRevision, repositories: [], repositoryId: s.project || null, onboarded: false,
      mode: s.mode, maxConcurrency: s.maxConcurrency, settingsEditable: false, status: s.status, readiness: [], permissions: [], controls: [], modes: [],
      tasks: [], activity: [], audit: s.audit
    }
    view.canOpenWorkspace = orca.grantedCapabilities.includes('workspace:write')
    const check = (label: string, ready: boolean, detail: string) => view.readiness.push({ label, ready, detail })
    try {
      const available = await projects(orca)
      view.repositories = available.map(({ id, name }) => ({ id, name }))
      const project = available.find(p => p.id === s.project)
      if (!project) {
        check('Orca repository', false, s.project ? 'Selected project is unavailable.' : 'Select a local Git repository.')
        return boundDashboard(view)
      }
      const repo = await adapters.origin(project.path)
      check('GitHub origin', true, repo)
      view.onboarded = s.consent === repo
      if (view.onboarded && ['Running','Paused','Blocked'].includes(s.status)) view.controls.push('emergencyStop')
      if (view.onboarded && s.status === 'Running') view.controls.push('pause')
      const tracked = view.onboarded ? await adapters.engine(orca, s.project, repo).tasks() : []
      if (view.onboarded) {
        view.ledger = { status: 'unknown', claims: [] }
        const key = 'engine.v1.' + s.project + '.' + repo.replace('/','.') + '.run'
        const run = await orca.storage.get(key) as unknown as PipelineRun | null
        const assignments = new Map((run?.config?.repository === repo && run.config.projectId === s.project ? run.tasks : [])
          .filter(t => t.phase === 'working' || t.phase === 'reviewing').map(t => [String(t.number), t.assignment?.role]))
        for (const task of tracked) {
          const role = assignments.get(task.id)
          if (role === 'reviewer' || role === 'author') task.role = role
        }
        view.resources = { memoryPercent: memory(), assigned: tracked.filter(t => t.role).length }
      }
      view.tasks.push(...tracked)
      view.activity = tracked.flatMap(t => t.activity.slice(0,3).map(entry => t.issue + ' · ' + entry)).slice(0, 50)
      const key = JSON.stringify([s.project, repo, view.onboarded])
      if (cache?.key !== key) cache = { key, retryAt: 0, failures: 0 }
      const entry = cache
      if (scan && !entry.pending && Date.now() >= entry.retryAt) {
        entry.pending = discover(repo, view.onboarded).then(result => {
          entry.checkedAt = Date.now()
          entry.result = result
          entry.error = undefined
          entry.failures = 0
          entry.retryAt = Date.now() + jitter(300_000)
        }, error => {
          entry.error = message(error)
          entry.failures++
          entry.retryAt = Date.now() + jitter(Math.min(600_000, 15_000 * 2 ** Math.min(6, entry.failures - 1)))
        }).finally(() => {
          entry.pending = undefined
          if (!closed && cache === entry) {
            void serial(async () => orca.panels.post('dashboard.changed', await snapshot(await load(orca), false)))
              .catch(error => orca.log(message(error)))
          }
        })
      }
      const result = entry.result
      if (entry.error) check('Discovery', false, entry.error + ' · Next retry after ' + new Date(entry.retryAt).toLocaleTimeString())
      if (entry.pending) check('GitHub discovery', true, 'Checking repository in the background.')
      if (entry.checkedAt) check('Last GitHub scan', true, new Date(entry.checkedAt).toLocaleString())
      if (!result) return boundDashboard(view)
      if (view.resources) {
        view.resources.cliAgents = result.cliAgents
        view.resources.preferredAgent = result.preferredAgent
      }
      if (view.onboarded && result.ledger && entry.checkedAt) {
        const status = entry.error || Date.now()-entry.checkedAt > 60_000 ? 'stale' : result.ledger.partial ? 'partial' : 'current'
        view.ledger = { claims: result.ledger.claims, status, observedAt: entry.checkedAt }
        const events = [...result.ledger.claims].sort((a,b)=>b.heartbeatAt-a.heartbeatAt).slice(0,10)
        view.activity.unshift(...events.map(c => '#' + c.issue + ' ? ' + c.developer + ' ? heartbeat ' + new Date(c.heartbeatAt).toISOString()))
      }
      const writable = reportInspection(view, result.info, result.readyLabel)
      const required = ['storage:own', 'workspace:read', 'workspace:create', 'agent:read', 'agent:launch', 'terminal:send']
      const consented = required.every(cap => orca.grantedCapabilities.includes(cap))
      for (const cap of required) {
        const granted = orca.grantedCapabilities.includes(cap)
        view.permissions.push({ label: cap, granted, detail: granted ? 'Orca permission granted' : 'Grant this permission in Orca.' })
      }
      const eligible = result.guardedQueue && result.info.rules.available && result.info.rules.value.some(rule => rule.type === 'merge_queue') && writable && consented
      view.guardedQueueEligible = eligible
      if (view.onboarded && !entry.error && !entry.pending && !result.info.repo.isArchived && result.info.repo.hasIssuesEnabled) {
        view.issueRepository = { projectId: s.project, fullName: repo, nodeId: result.nodeId }
      }
      view.settingsEditable = view.onboarded && s.status === 'Idle' && !entry.error && !entry.pending
      if (view.settingsEditable) view.modes = eligible ? ['observe', 'assisted', 'automatic'] : ['observe', 'assisted']
      const detail = s.mode === 'observe' ? 'Start prepares implementation branches and draft pull requests. A person reviews and merges on GitHub.'
        : s.mode === 'automatic' ? 'Start may publish branches and pull requests and request guarded merge queue admission.'
        : eligible ? 'Start prepares changes. Use Approve when the task offers guarded queue submission, or merge on GitHub.'
        : 'Start creates a shared coordination branch and may publish implementation branches and draft pull requests. Merge manually.'
      check('Automation', s.mode !== 'automatic' || eligible, detail)
      if (!view.onboarded) {
        check('Read-only onboarding', true, 'Finish setup authorizes discovery of ready issues for this repository.')
        if (!entry.error && !entry.pending && !['Running','Paused','Blocked'].includes(s.status)) view.controls.push('finishOnboarding')
        return boundDashboard(view)
      }
      view.tasks.push(...result.tasks.filter(task => !tracked.some(t => t.id === task.id)))
      if ((s.mode !== 'automatic' || eligible) && !entry.error && !entry.pending && writable && consented && !['Running','Blocked'].includes(s.status)) view.controls.push('start')

    } catch (error) { check('Discovery', false, message(error)) }
    return boundDashboard(view)
  }

  async function action(input: DashboardAction) {
    const s = await load(orca)
    if (input.type === 'selectRepository') {
      if (['Running','Paused','Blocked'].includes(s.status)) throw new Error('Stop the current run before switching repositories.')
      if (!(await projects(orca)).some(p => p.id === input.repositoryId)) throw new Error('Unknown local Git repository.')
      s.project = input.repositoryId
      s.consent = ''
      s.mode = 'assisted'
      s.status = 'Idle'
    } else if (input.type === 'setMode' || input.type === 'setConcurrency') {
      const view = await snapshot(s)
      if (!view.settingsEditable) throw new Error('Settings can change only for an onboarded, idle repository.')
      if (input.type === 'setMode') {
        if (!view.modes.includes(input.mode)) throw new Error('Mode unavailable under the current repository policy.')
        s.mode = input.mode
      } else {
        if (!validConcurrency(input.maxConcurrency)) throw new Error('Local concurrency must be an integer from 1 to 30.')
        s.maxConcurrency = input.maxConcurrency
      }
    } else if (input.type === 'task') {
      const engine = await bound(s)
      const task = (await engine.tasks()).find(t => t.id === input.taskId)
      const number = Number(input.taskId)
      if (!task?.actions.includes(input.action) || !Number.isSafeInteger(number) || number < 1) {
        throw new Error('Task control unavailable.')
      }
      if (input.action === 'approve') {
        await assertTarget(s, input.repository)
        if (s.mode !== 'assisted' || !/^[0-9a-f]{40}$/.test(input.expectedHead) || task.head !== input.expectedHead) {
          throw new Error('Review the current pull request commit before approving.')
        }
        await engine.action(number, input.action, input.expectedHead)
      } else await engine.action(number, input.action)
    } else if (input.type === 'pause' || input.type === 'emergencyStop') {
      if (!s.consent || !['Running','Paused','Blocked'].includes(s.status) || (input.type === 'pause' && s.status !== 'Running')) throw new Error('Control unavailable.')
      const engine = await bound(s)
      s.status = 'Blocked'
      await save(s, 'Suspended scheduler before ' + input.type)
      if (input.type === 'pause') await engine.pause()
      else await engine.stop()
      s.status = input.type === 'pause' ? 'Paused' : 'Stopped'
    } else {
      const view = await snapshot(s)
      if (input.type !== 'start' && input.type !== 'finishOnboarding' || !view.controls.includes(input.type)) throw new Error('Control unavailable for the current repository.')
      if (input.type === 'finishOnboarding') {
        const inspected = view.readiness.find(check => check.label === 'GitHub origin')!.detail
        if (await selected(s) !== inspected) throw new Error('Origin changed during setup.')
        s.consent = inspected
      } else {
        const engine = await bound(s)
        s.status = 'Blocked'
        await save(s, 'Starting scheduler')
        const options = { autonomous: s.mode === 'automatic', supervised: s.mode === 'assisted' && view.guardedQueueEligible === true, maxConcurrency: s.maxConcurrency }
        try { await engine.start(options) }
        catch (error) {
          await save(s, 'Start requires recovery · ' + message(error))
          throw error
        }
        s.status = 'Running'
      }
    }
    await save(s, input.type === 'task' ? input.action + ' #' + input.taskId : input.type)
    const result = await snapshot(s)
    orca.panels.post('dashboard.changed', result)
    return result
  }

  async function assertTarget(state: State, target: TaskRepository) {
    if (!target || state.project !== target.projectId || !state.consent || state.consent !== target.fullName ||
        await selected(state) !== target.fullName || await adapters.identity(target.fullName) !== target.nodeId) {
      throw new Error('Repository changed. Reopen the task in the selected repository.')
    }
  }

  orca.panels.handle('dashboard.createIssue', (input: NewIssue) => serial(async () => {
    const state = await load(orca)
    await assertTarget(state, input.repository)
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 256 ||
        typeof input.body !== 'string' || input.body.length > 8000) throw new Error('Enter a title up to 256 characters and a description up to 8000 characters.')
    let number: number
    try { number = await adapters.createIssue(input.repository.nodeId, input.title.trim(), input.body) }
    catch { throw new Error('GitHub did not confirm issue creation. Check the repository before submitting again.') }
    try { await save(state, 'Created issue #' + number) }
    catch { orca.log('Created issue #' + number + ' but could not save its audit entry.') }
    return { number }
  }))
  orca.panels.handle('dashboard.openWorkspace', input => serial(async () => {
    const state = await load(orca)
    await assertTarget(state, input.repository)
    const task = (await adapters.engine(orca, state.project, state.consent).tasks()).find(t => t.id === input.taskId)
    if (!task?.workspace) throw new Error('Task workspace unavailable.')
    const { workspaces } = await orca.host.call('workspace.list')
    if (!workspaces.some(w => w.id === task.workspace && w.projectId === state.project)) throw new Error('Task workspace no longer belongs to this project.')
    return orca.host.call('workspace.open', { workspaceId: task.workspace })
  }))
  orca.panels.handle('dashboard.get', async () => snapshot(await load(orca)))
  orca.panels.handle('dashboard.action', input => serial(() => action(input)))
  async function reconcile(s: State) {
    try {
      const engine = await bound(s)
      await engine.tick()
    } catch (error) {
      s.status = 'Blocked'
      await save(s, 'Polling blocked · ' + message(error))
    }
    const result = await snapshot(s, false)
    orca.panels.post('dashboard.changed', result)
    return result
  }
  orca.panels.handle('dashboard.tick', () => serial(async () => {
    const state = await load(orca)
    if (state.status !== 'Running') throw new Error('Sync requires a running scheduler.')
    return reconcile(state)
  }))
  async function poll() {
    if (closed || pendingPoll) return
    pendingPoll = true
    try {
      await serial(async () => {
        const state = await load(orca)
        if (!closed && state.status === 'Running') await reconcile(state)
      })
    } finally { pendingPoll = false }
  }
  const timer = setInterval(() => { void poll().catch(error => orca.log(message(error))) }, 30_000)
  return { poll, async discoverySettled() { await cache?.pending; await tail }, async close() { closed = true; clearInterval(timer); await tail } }
}

let current: ReturnType<typeof register> | undefined
export default function activate(orca: OrcaWorkerApi) { current = register(orca) }
export async function deactivate() { await current?.close() }
