import { Buffer } from 'node:buffer'
import type { AutomationMode, DashboardTask, Overview, OverviewProject, Ownership, Station } from './protocol'
import { display } from './worker-observability'

type Directory = { truncated: boolean; projects: { id:string; kind:string; hostId:string|null; hidden?:boolean; path:string }[] }
type Readers = {
  installation(project:string,repo:string): Promise<string|undefined>
  progress?: (repo:string)=>Promise<{tasks:DashboardTask[];partial:boolean}>
  origin(path:string): Promise<string>
  tracked(project:string,repository:string): Promise<DashboardTask[]>
  ready(repository:string): Promise<{tasks:DashboardTask[]; base:string; branchProtection:'enabled'|'disabled'|'unknown'}>
  claims(repository:string): Promise<{claims:Ownership[]; partial:boolean}>
  stations(repository:string): Promise<Station[]>
}

async function sharedSources(repo:string, read:Readers) {
  return Promise.allSettled([read.ready(repo),read.claims(repo),read.stations(repo),read.progress?.(repo)] as const)
}

function summary(task:DashboardTask): DashboardTask {
  return { id:display(task.id,128), issue:display(task.issue,28), title:display(task.title,140),
    state:display(task.state,72), stage:task.stage, retries:task.retries, validation:display(task.validation,180),
    ...(task.pr && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(task.pr) && task.pr.length<=300 ? {pr:task.pr} : {}),
    ...(task.agent ? {agent:display(task.agent,48)} : {}),
    ...(task.head && /^[a-f0-9]{40}$/.test(task.head) ? {head:task.head} : {}),
    ...(task.role ? {role:task.role} : {}),
    ...(task.workspace && display(task.workspace,256)===task.workspace ? {workspace:task.workspace} : {}),
    dependencies:task.dependencies.slice(0,10).map(d=>display(d,20)), actions:[], activity:task.activity.slice(0,3).map(a=>display(a,96)) }
}

export function observedTasks(tracked:DashboardTask[], ready:DashboardTask[], progress:DashboardTask[], claims:Ownership[], localInstallation?:string) {
  const local = new Map(tracked.map(task=>[task.issue,task]))
  const tasks = new Map(local)
  for (const task of ready) if (!tasks.has(task.issue)) tasks.set(task.issue,task)
  const shared = new Map(progress.map(task=>[task.issue,task]))
  const now = Date.now()
  const owners = new Map(claims.filter(claim=>claim.expiresAt>now).map(claim=>['#'+claim.issue,claim]))
  for (const [issue,owner] of owners) {
    if (shared.has(issue)) continue
    shared.set(issue,{id:'shared-'+owner.issue, issue, title:tasks.get(issue)?.title ?? local.get(issue)?.title ?? 'Issue '+issue,
      stage:'active',state:'Claimed',validation:'Active claim held by '+owner.developer,
      retries:0,dependencies:[],activity:[],actions:[]})
  }
  for (const [issue,task] of shared) {
    const existing = local.get(issue)
    const owner = owners.get(issue)
    const peer = owner && localInstallation && owner.installation!==localInstallation
    // A local assignment owns its controls, including retries during post-merge cleanup.
    const ownsClaim = owner && owner.installation===localInstallation
    const superseded = peer || existing?.stage==='queue' || (task.stage==='complete' && existing?.stage!=='complete' && !ownsClaim)
    if (existing && !superseded) continue
    tasks.set(issue,{...task,id:'shared-'+issue.slice(1),actions:[]})
  }
  return [...tasks.values()]
}

export async function readOverview(profiles:{project:string;consent:string;mode:AutomationMode}[], directory:Directory, read:Readers):Promise<Overview> {
  const overview:Overview = {observedAt:Date.now(),partial:directory.truncated,projects:[]}
  const shared = new Map<string,ReturnType<typeof sharedSources>>()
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
      overview.partial = true
      continue
    }
    let remote = shared.get(consent)
    if (!remote) { remote = sharedSources(consent,read); shared.set(consent,remote) }
    const [tracked,installation,[ready,claims,stations,progress]] = await Promise.all([
      read.tracked(project,consent).catch(()=>undefined),read.installation(project,consent).catch(()=>undefined),remote
    ])
    if (installation) { row.localInstallation = installation; bytes += 64 }
    const sharedProgress = progress.status==='fulfilled' ? progress.value : undefined
    if (tracked && ready.status==='fulfilled' && sharedProgress && !sharedProgress.partial) row.sources.tasks = 'current'
    else if (tracked || ready.status==='fulfilled' || sharedProgress) row.sources.tasks = 'partial'
    if (ready.status==='fulfilled') {
      row.policy = {base:display(ready.value.base,120),branchProtection:ready.value.branchProtection,mode}
      bytes += Buffer.byteLength(JSON.stringify(row.policy)) + 16
    }
    const readyIssues = ready.status === 'fulfilled' ? ready.value.tasks : []
    const activeClaims = claims.status==='fulfilled' ? claims.value.claims.filter(c=>c.expiresAt>Date.now()) : []
    const tasks = observedTasks(tracked ?? [],readyIssues,sharedProgress?.tasks ?? [],activeClaims,installation)
    function append<T>(source:keyof OverviewProject['sources'], rows:T[], items:Iterable<T>) {
      for (const item of items) {
        const size = Buffer.byteLength(JSON.stringify(item)) + 2
        if (bytes + size > 152 * 1024 || rows.length >= 100) { row.sources[source] = 'partial'; break }
        rows.push(item)
        bytes += size
      }
    }
    append('tasks',row.tasks,tasks.map(summary))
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
  return overview
}
