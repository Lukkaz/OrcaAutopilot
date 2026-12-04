import { Buffer } from 'node:buffer'
import { parseReportedEffort } from './effort'
import type { AutomationMode, DashboardTask, Overview, OverviewProject, Ownership, Station } from './protocol'
import { display, projectPull, taskIdentity } from './worker-observability'
import type { RepositoryActivity } from './repository-activity'

type Directory = { truncated: boolean; projects: { id:string; kind:string; hostId:string|null; hidden?:boolean; path:string }[] }
type Ledger = {claims:Ownership[];partial:boolean}
export type TeamProgress = {tasks:DashboardTask[];partial:boolean;ledger?:Ledger}
type Readers = {
  currentDirectory?: ()=>Promise<Directory>
  activity?: (repo:string)=>Promise<RepositoryActivity>
  installation(project:string,repo:string): Promise<string|undefined>
  progress?: (repo:string)=>Promise<TeamProgress>
  origin(path:string): Promise<string>
  tracked(project:string,repository:string): Promise<DashboardTask[]>
  ready(repository:string): Promise<{tasks:DashboardTask[]; base:string; branchProtection:'enabled'|'disabled'|'unknown'}>
  claims(repository:string): Promise<Ledger>
  stations(repository:string): Promise<Station[]>
}

export function teamSources(repo:string, read:Pick<Readers,'claims'|'progress'>) {
  const progress = read.progress?.(repo)
  // Project stages and owners from the same ledger snapshot across a handoff.
  const claims = progress ? progress.then(p=>p.ledger ?? read.claims(repo),()=>read.claims(repo)) : read.claims(repo)
  return Promise.allSettled([claims,progress] as const)
}

async function sharedSources(repo:string, read:Readers) {
  return Promise.all([Promise.allSettled([read.ready(repo),read.stations(repo)] as const),teamSources(repo,read)])
}

function summary(task:DashboardTask,repository:string): DashboardTask {
  const pr = projectPull(task.pr,repository)
  const effort = parseReportedEffort(task.effort)
  return { ...taskIdentity(task), id:display(task.id,128), issue:display(task.issue,28), title:display(task.title,140),
    state:display(task.state,72), stage:task.stage, retries:task.retries, validation:display(task.validation,180),
    ...(pr ? {pr} : {}),
    ...(task.agent ? {agent:display(task.agent,48)} : {}),
    ...(task.head && /^[a-f0-9]{40}$/.test(task.head) ? {head:task.head} : {}),
    ...(task.role ? {role:task.role} : {}),
    ...(effort ? {effort} : {}),
    ...(task.workspace && display(task.workspace,256)===task.workspace ? {workspace:task.workspace} : {}),
    dependencies:task.dependencies.slice(0,10).map(d=>display(d,20)), actions:[], activity:task.activity.slice(0,3).map(a=>display(a,96)) }
}

export function observedTasks(tracked:DashboardTask[], ready:DashboardTask[], progress:DashboardTask[], claims:Ownership[], localInstallation?:string) {
  const local = new Map(tracked.map(task=>[task.issue,task]))
  const tasks = new Map(local)
  for (const task of ready) if (!tasks.has(task.issue)) tasks.set(task.issue,task)
  const shared = new Map(progress.map(task=>[task.issue,task]))
  const now = Date.now()
  for (const claim of claims) {
    const issue = '#'+claim.issue
    const task = shared.get(issue)
    if (claim.expiresAt<=now && task && task.stage!=='complete' && task.stage!=='blocked') {
      shared.set(issue,{...task,stage:'blocked',state:'Lease expired',role:undefined,agent:undefined,effort:undefined})
    }
  }
  const owners = new Map(claims.filter(claim=>claim.expiresAt>now).map(claim=>['#'+claim.issue,claim]))
  for (const [issue,owner] of owners) {
    const report=shared.get(issue)
    if (report?.execution===owner.execution) continue
    shared.set(issue,{id:'shared-'+owner.issue, issue, execution:owner.execution, title:report?.title ?? tasks.get(issue)?.title ?? 'Issue '+issue,
      stage:'active',state:'Claimed',validation:'Active claim held by '+owner.developer,
      retries:0,dependencies:[],activity:[],actions:[]})
  }
  for (const [issue,task] of shared) {
    const existing = local.get(issue)
    const owner = owners.get(issue)
    // A local assignment owns its controls, including retries during post-merge cleanup.
    const ownsClaim = owner && owner.installation===localInstallation && owner.execution===existing?.execution
    const superseded = (owner && !ownsClaim) || existing?.stage==='queue' || (task.stage==='complete' && existing?.stage!=='complete' && !ownsClaim)
    if (existing && !superseded) continue
    tasks.set(issue,{...task,id:'shared-'+issue.slice(1),actions:[]})
  }
  return [...tasks.values()]
}

export async function readOverview(profiles:{project:string;consent:string;mode:AutomationMode}[], directory:Directory, read:Readers):Promise<Overview> {
  const overview:Overview = {observedAt:Date.now(),partial:directory.truncated,projects:[]}
  const shared = new Map<string,ReturnType<typeof sharedSources>>()
  const activities = new Map<string,Promise<RepositoryActivity | undefined>>()
  const activityRows: OverviewProject[] = []
  let bytes = 256
  for (const {project,consent,mode} of profiles) {
    if (!project || !consent) continue
    if (project !== display(project,512) || consent !== display(consent,160)) { overview.partial = true; continue }
    const row:OverviewProject = {projectId:project, repository:consent, tasks:[], claims:[], stations:[],
      sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'}}
    bytes += Buffer.byteLength(JSON.stringify(row)) + 32
    if (bytes > 160 * 1024) { overview.partial = true; break }
    overview.projects.push(row)
    const local = directory.projects.find(p => p.id===project && p.kind==='git' && p.hostId==='local' && !p.hidden)
    if (!local || await read.origin(local.path).catch(()=>undefined) !== consent) {
      row.repository = ''
      overview.partial = true
      continue
    }
    if (read.activity) {
      activityRows.push(row)
      if (!activities.has(consent)) activities.set(consent, read.activity(consent).catch(()=>undefined))
    }
    let remote = shared.get(consent)
    if (!remote) { remote = sharedSources(consent,read); shared.set(consent,remote) }
    const [tracked,installation,[[ready,stations],[claims,progress]]] = await Promise.all([
      read.tracked(project,consent).catch(()=>undefined),read.installation(project,consent).catch(()=>undefined),remote
    ])
    if (installation) { row.localInstallation = installation; bytes += 64 }
    const sharedProgress = progress.status==='fulfilled' ? progress.value : undefined
    if (tracked && ready.status==='fulfilled' && sharedProgress && !sharedProgress.partial &&
        claims.status==='fulfilled' && !claims.value.partial) row.sources.tasks = 'current'
    else if (tracked || ready.status==='fulfilled' || sharedProgress || claims.status==='fulfilled') row.sources.tasks = 'partial'
    if (ready.status==='fulfilled') {
      row.policy = {base:display(ready.value.base,120),branchProtection:ready.value.branchProtection,mode}
      bytes += Buffer.byteLength(JSON.stringify(row.policy)) + 16
    }
    const readyIssues = ready.status === 'fulfilled' ? ready.value.tasks : []
    const activeClaims = claims.status==='fulfilled' ? claims.value.claims.filter(c=>c.expiresAt>Date.now()) : []
    const tasks = observedTasks((tracked ?? []).map(task=>({...task,journal:true})),readyIssues,sharedProgress?.tasks ?? [],claims.status==='fulfilled' ? claims.value.claims : [],installation)
    function append<T>(source:keyof OverviewProject['sources'], rows:T[], items:Iterable<T>) {
      for (const item of items) {
        const size = Buffer.byteLength(JSON.stringify(item)) + 2
        if (bytes + size > 152 * 1024 || rows.length >= 100) { row.sources[source] = 'partial'; break }
        rows.push(item)
        bytes += size
      }
    }
    append('tasks',row.tasks,tasks.map(task=>summary(task,consent)))
    if (claims.status==='fulfilled') {
      row.sources.claims = claims.value.partial ? 'partial' : 'current'
      append('claims',row.claims,activeClaims)
    }
    if (stations.status==='fulfilled') {
      row.sources.stations = 'current'
      append('stations',row.stations,stations.value)
    }
    if (Object.values(row.sources).some(source=>source!=='current')) overview.partial = true
  }
  // Allocate the remaining transport budget after every team's claims and tasks.
  bytes = Buffer.byteLength(JSON.stringify(overview))
  for (const row of activityRows) {
    row.repositoryActivityStatus = 'unavailable'
    const activity = await activities.get(row.repository)
    if (!activity || activity.repository.toLowerCase() !== row.repository.toLowerCase()) continue
    const summary:RepositoryActivity = {...activity,issues:[],pulls:[]}
    const header = Buffer.byteLength(JSON.stringify(summary)) + 100
    if (bytes + header > 175 * 1024) { row.repositoryActivityStatus='partial'; continue }
    bytes += header
    for (const key of ['pulls','issues'] as const) {
      for (const item of activity[key].slice(0,12)) {
        const size = Buffer.byteLength(JSON.stringify(item)) + 1
        if (bytes + size > 175 * 1024) break
        if ('assignees' in item) summary.issues.push(item)
        else summary.pulls.push(item)
        bytes += size
      }
      if (summary[key].length < activity[key].length) summary.partial = true
    }
    row.repositoryActivity = summary
    row.repositoryActivityStatus = summary.partial ? 'partial' : 'current'
  }
  // Directory and remote reads can span seconds. Rebind all data, including claims and
  // workstation identities, to the current visible checkout before releasing the snapshot.
  const current = read.currentDirectory ? await read.currentDirectory().catch(()=>undefined) : directory
  for (const [index,row] of overview.projects.entries()) {
    if (!row.repository) continue
    const original = directory.projects.find(p=>p.id===row.projectId)
    const local = current?.projects.find(p=>p.id===row.projectId && !p.hidden && p.hostId==='local' && p.kind==='git')
    if (local && local.path===original?.path && await read.origin(local.path).catch(()=>undefined) === row.repository) continue
    overview.projects[index] = {projectId:row.projectId,repository:'',tasks:[],claims:[],stations:[],
      sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'}}
    overview.partial = true
  }
  return overview
}
