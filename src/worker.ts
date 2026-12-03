import type { OrcaWorkerApi } from 'orca/worker'
import type { DashboardAction, DashboardSnapshot, DashboardTask } from './protocol'
import { GitHub } from './github'
import { engineFor } from './engine'
import { readConfig } from './config'
import { command, dependencies, githubRead, verifyDesignation } from './policy'

const KEY = 'dashboard.v1'

type Status = 'Idle' | 'Running' | 'Paused' | 'Stopped' | 'Blocked'
type State = { revision: number; project: string; consent: string; status: Status; audit: string[] }

export function githubOrigin(raw: string): string {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)\/?$/i.exec(raw.trim())
  const repo = match?.[2].replace(/\.git$/i, '')
  if (!match || !repo || repo === '.' || repo === '..') throw new Error('Origin must identify a GitHub.com repository via HTTPS or SSH.')
  return (match[1] + '/' + repo).toLowerCase()
}

async function load(orca: OrcaWorkerApi): Promise<State> {
  const raw = await orca.storage.get(KEY)
  if (raw === null) return { revision: 0, project: '', consent: '', status: 'Idle', audit: [] }
  if (typeof raw !== 'object' || Array.isArray(raw) || typeof raw.project !== 'string' ||
      typeof raw.consent !== 'string' || typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) ||
      !['Idle','Running','Paused','Stopped','Blocked'].includes(String(raw.status)) ||
      !Array.isArray(raw.audit) || !raw.audit.every(entry => typeof entry === 'string')) throw new Error('Stored dashboard state requires recovery.')
  return raw as State
}

async function projects(orca: OrcaWorkerApi) {
  const result = await orca.host.call('project.list')
  return result.projects.filter(p => p.kind === 'git' && p.hostId === 'local' && !p.hidden)
}

type Adapters = {
  origin(path: string): Promise<string>
  github(repo: string): Pick<GitHub, 'inspect' | 'readyIssues'>
  readyLabel(repo: string, base: string): Promise<string>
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
  async readyLabel(repo, base) {
    const head = await githubRead<{ sha: string }>(repo, 'commits/' + encodeURIComponent(base))
    return (await readConfig(repo, head.sha)).readyLabel
  },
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

  async function snapshot(s: State): Promise<DashboardSnapshot> {
    lastRevision = Math.max(Date.now(), s.revision, lastRevision + 1)
    const view: DashboardSnapshot = {
      revision: lastRevision, repositories: [], repositoryId: s.project || null, onboarded: false,
      mode: 'observe', status: s.status, readiness: [], permissions: [], controls: [], modes: [],
      tasks: [], activity: [], audit: s.audit
    }
    const check = (label: string, ready: boolean, detail: string) => view.readiness.push({ label, ready, detail })
    try {
      const available = await projects(orca)
      view.repositories = available.map(({ id, name }) => ({ id, name }))
      const project = available.find(p => p.id === s.project)
      if (!project) {
        check('Orca repository', false, s.project ? 'Selected project is unavailable.' : 'Select a local Git repository.')
        return view
      }
      const repo = await adapters.origin(project.path)
      check('GitHub origin', true, repo)
      view.onboarded = s.consent === repo
      if (view.onboarded && ['Running','Paused','Blocked'].includes(s.status)) view.controls.push('emergencyStop')
      if (view.onboarded && s.status === 'Running') view.controls.push('pause')
      const gh = adapters.github(repo)
      const info = await gh.inspect()
      if (info.repo.nameWithOwner.toLowerCase() !== repo || !info.viewer) throw new Error('GitHub identity could not be verified against origin.')
      const readyLabel = await adapters.readyLabel(repo, info.repo.defaultBranchRef?.name || 'HEAD')
      const writable = reportInspection(view, info, readyLabel)
      const required = ['storage:own', 'workspace:read', 'workspace:create', 'agent:read', 'agent:launch', 'terminal:send']
      const consented = required.every(cap => orca.grantedCapabilities.includes(cap))
      for (const cap of required) {
        const granted = orca.grantedCapabilities.includes(cap)
        view.permissions.push({ label: cap, granted, detail: granted ? 'Orca permission granted' : 'Grant this permission in Orca.' })
      }
      check('Manual merge', true, 'Start creates a shared coordination branch and may publish implementation branches and draft pull requests. Merge manually.')
      if (!view.onboarded) {
        check('Read-only onboarding', true, 'Finish setup authorizes discovery of ready issues for this repository.')
        if (!['Running','Paused','Blocked'].includes(s.status)) view.controls.push('finishOnboarding')
        return view
      }
      const tracked = await adapters.engine(orca, s.project, repo).tasks()
      view.tasks.push(...tracked)
      for (const issue of await gh.readyIssues(readyLabel)) {
        if (tracked.some(task => task.issue === '#' + issue.number || task.id === String(issue.number))) continue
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
        view.tasks.push(task)
      }
      if (writable && consented && !['Running','Blocked'].includes(s.status) && (s.status === 'Paused' || view.tasks.some(t => t.stage === 'queue'))) view.controls.push('start')
      view.activity = tracked.flatMap(t => t.activity.map(entry => t.issue + ' · ' + entry)).slice(0, 50)
    } catch (error) { check('Discovery', false, message(error)) }
    return view
  }

  async function action(input: DashboardAction) {
    const s = await load(orca)
    if (input.type === 'selectRepository') {
      if (['Running','Paused','Blocked'].includes(s.status)) throw new Error('Stop the current run before switching repositories.')
      if (!(await projects(orca)).some(p => p.id === input.repositoryId)) throw new Error('Unknown local Git repository.')
      s.project = input.repositoryId
      s.consent = ''
      s.status = 'Idle'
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
        try { await engine.start() }
        catch (error) {
          await save(s, 'Start requires recovery · ' + message(error))
          throw error
        }
        s.status = 'Running'
      }
    }
    await save(s, input.type)
    const result = await snapshot(s)
    orca.panels.post('dashboard.changed', result)
    return result
  }

  orca.panels.handle('dashboard.get', () => serial(async () => snapshot(await load(orca))))
  orca.panels.handle('dashboard.action', input => serial(() => action(input)))
  async function poll() {
    if (closed || pendingPoll) return
    pendingPoll = true
    try {
      await serial(async () => {
        const s = await load(orca)
        if (closed || s.status !== 'Running') return
        try {
          const engine = await bound(s)
          await engine.tick()
          const tasks = await engine.tasks()
          if (tasks.length && tasks.every(task => task.stage === 'complete')) {
            s.status = 'Idle'
            await save(s, 'Run complete')
          }
        }
        catch (error) {
          s.status = 'Blocked'
          await save(s, 'Polling blocked · ' + message(error))
        }
        orca.panels.post('dashboard.changed', await snapshot(s))
      })
    } finally { pendingPoll = false }
  }
  const timer = setInterval(() => { void poll().catch(error => orca.log(message(error))) }, 30_000)
  return { poll, async close() { closed = true; clearInterval(timer); await tail } }
}

let current: ReturnType<typeof register> | undefined
export default function activate(orca: OrcaWorkerApi) { current = register(orca) }
export async function deactivate() { await current?.close() }




