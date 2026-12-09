import { latestTime } from './activity-time'
import { currentNames, recentPresence } from './presence'
import { Buffer } from 'node:buffer'
import { reportedProgress } from './effort'
import type { AutomationMode, DashboardTask, Overview, OverviewProject, Ownership, Station } from './protocol'
import { display, projectPull, taskIdentity } from './worker-observability'
import { compactBranchPull, type BranchIssue, type BranchPull, type RepositoryActivity } from './repository-activity'
import type { ObservedOrigin } from './project-origin'

type Directory = { truncated: boolean; projects: { id:string; kind:string; hostId:string|null; hidden?:boolean; path:string }[] }
type Ledger = {claims:Ownership[];partial:boolean}
export type TeamProgress = {tasks:DashboardTask[];partial:boolean;ledger?:Ledger}
export type StationRead = {rows:Station[];observedAt:number}
type Readers = {
  validRepository?:(repo:string)=>Promise<boolean>
  currentDirectory?: ()=>Promise<Directory>
  activity?: (repo:string,projectIds:string[])=>Promise<RepositoryActivity>
  installation(project:string,repo:string): Promise<string|undefined>
  sharesLocalName?(project:string,repo:string,installation:string):Promise<boolean>
  progress?: (repo:string)=>Promise<TeamProgress>
  origin(path:string): Promise<string>
  observationOrigin?: (project:Project)=>Promise<ObservedOrigin>
  tracked(project:string,repository:string): Promise<DashboardTask[]>
  ready(repository:string): Promise<{tasks:DashboardTask[]; base:string; branchProtection:'enabled'|'disabled'|'unknown'}>
  claims(repository:string): Promise<Ledger>
  stations(repository:string): Promise<StationRead>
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
  const activityAt=latestTime(task.activityAt)
  return { ...taskIdentity(task), ...(activityAt===undefined ? {} : {activityAt}), id:display(task.id,128), issue:display(task.issue,28), title:display(task.title,140),
    state:display(task.state,72), stage:task.stage, retries:task.retries, validation:display(task.validation,180),
    ...(pr ? {pr} : {}),
    ...(task.agent ? {agent:display(task.agent,48)} : {}),
    ...(task.head && /^[a-f0-9]{40}$/.test(task.head) ? {head:task.head} : {}),
    ...(task.role ? {role:task.role} : {}),
    ...reportedProgress(task,Date.now()),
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
      shared.set(issue,{...task,stage:'blocked',state:'Lease expired',role:undefined,agent:undefined,effort:undefined,eta:undefined,effortState:undefined})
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
  const issueTimes=new Map(ready.map(task=>[task.issue,task.activityAt]))
  return [...tasks.values()].map(task=>{
    const report=shared.get(task.issue)
    const peerAt=task.execution && task.execution===report?.execution ? report.activityAt : undefined
    return {...task,activityAt:latestTime(task.activityAt,issueTimes.get(task.issue),peerAt)}
  })
}

type Profile = {project:string;consent:string;mode:AutomationMode}
type Project = Directory['projects'][number]
function visible(project:Project) { return project.kind==='git' && project.hostId==='local' && !project.hidden }
function unavailable(projectId:string):OverviewProject {
  return {projectId,repository:'',tasks:[],claims:[],stations:[],repositoryActivityStatus:'unavailable',
    sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'}}
}
function size(value:unknown) { return Buffer.byteLength(JSON.stringify(value))+1 }

// Bound concurrent git processes and GitHub repository scans even when hundreds of projects are visible.
async function each<T>(items:T[],read:(item:T)=>Promise<void>) {
  let next=0
  async function work() {
    while (next<items.length) await read(items[next++])
  }
  await Promise.all(Array.from({length:Math.min(3,items.length)},work))
}

type Binding = {local:Project; row:OverviewProject; profile?:Profile}
type Shared = Awaited<ReturnType<typeof sharedSources>>

function appendClaims(row:OverviewProject,records:Ownership[],budget:number) {
  for (const record of records) {
    budget-=size(record)
    if (budget<0 || row.claims.length>=100) { row.sources.claims='partial'; break }
    row.claims.push(record)
  }
}

export function projectStations(records:Station[],budget:number) {
  const stations:Station[]=[]
  let partial=false
  const pending:{station:Station; branches:NonNullable<Station['branches']>}[]=[]
  for (const {branches,...identity} of records) {
    const bytes=size(identity)
    if (bytes>budget) {partial=true; continue}
    const station:Station=branches?.length===0 ? {...identity,branches:[]} : identity
    stations.push(station)
    budget-=bytes
    if (branches?.length) pending.push({station,branches})
  }
  // Reserve names first. Then let every workstation contribute a branch before
  // adding second branches, so one large report cannot hide the rest of the team.
  for (let index=0;pending.some(item=>index<item.branches.length);index++) {
    for (const {station,branches} of pending) {
      const branch=branches[index]
      if (!branch) continue
      const bytes=size(branch)+(station.branches ? 0 : 14)
      if (bytes>budget) {station.branchesPartial=true; partial=true; continue}
      station.branches ??=[]
      station.branches.push(branch)
      budget-=bytes
    }
  }
  return {stations,partial,membershipComplete:stations.length===records.length}
}

function namedPeers(observation:StationRead) {
  return {...observation,rows:currentNames(observation.rows).filter(s=>s.name && recentPresence(s.at))}
}
async function readPeers(repo:string,read:Readers) {
  const stations=await read.stations(repo).then(namedPeers).catch(()=>undefined)
  const progress=stations?.rows.length ? await read.progress?.(repo).catch(()=>undefined) : undefined
  return {stations,progress}
}

async function passive(binding:Binding, peers:Awaited<ReturnType<typeof readPeers>>, read:Readers, budget:number) {
  const {row}=binding
  if (!peers.stations) return []
  const report=projectStations(peers.stations.rows,budget/2)
  row.stationMembership={observedAt:peers.stations.observedAt,complete:report.membershipComplete}
  row.sources.stations=report.partial ? 'partial' : 'current'
  row.stations=report.stations
  if (!row.stations.length) return []
  const installation=await read.installation(row.projectId,row.repository).catch(()=>undefined)
  if (installation && display(installation,96)===installation) row.localInstallation=installation
  const ledger=peers.progress?.ledger
  if (!ledger || !peers.progress) return []
  const named=new Set(row.stations.map(s=>s.id))
  const owners=ledger.claims.filter(c=>named.has(c.installation) && c.expiresAt>Date.now())
  row.sources.claims=ledger.partial?'partial':'current'
  appendClaims(row,owners,budget/2)
  row.sources.tasks=peers.progress.partial?'partial':'current'
  const issues=new Set(row.claims.map(c=>'#'+c.issue))
  return observedTasks([],[],peers.progress.tasks.filter(t=>issues.has(t.issue)),row.claims).map(t=>summary(t,row.repository))
}

async function managed(binding:Binding,shared:Shared,read:Readers,metadataBudget:number) {
  const {row,profile}=binding
  const repo=row.repository
  const [tracked,installation]=await Promise.all([
    read.tracked(row.projectId,repo).catch(()=>undefined),read.installation(row.projectId,repo).catch(()=>undefined)
  ])
  const [[ready,stations],[claims,progress]]=shared
  if (installation && display(installation,96)===installation) row.localInstallation=installation
  if (ready.status==='fulfilled') row.policy={base:display(ready.value.base,120),branchProtection:ready.value.branchProtection,mode:profile!.mode}
  const report=progress.status==='fulfilled' ? progress.value : undefined
  if (tracked && ready.status==='fulfilled' && report && !report.partial && claims.status==='fulfilled' && !claims.value.partial)
    row.sources.tasks='current'
  else if (tracked || ready.status==='fulfilled' || report || claims.status==='fulfilled') row.sources.tasks='partial'
  const owners=claims.status==='fulfilled' ? claims.value.claims : []
  if (claims.status==='fulfilled') {
    row.sources.claims=claims.value.partial ? 'partial' : 'current'
    appendClaims(row,owners.filter(c=>c.expiresAt>Date.now()),metadataBudget/2)
  }
  if (stations.status==='fulfilled') {
    const report=projectStations(currentNames(stations.value.rows),metadataBudget/2)
    row.stationMembership={observedAt:stations.value.observedAt,complete:report.membershipComplete}
    row.sources.stations=report.partial ? 'partial' : 'current'
    row.stations=report.stations
  }
  const tasks=observedTasks((tracked ?? []).map(t=>({...t,journal:true})),ready.status==='fulfilled' ? ready.value.tasks : [],
    report?.tasks ?? [],owners,installation)
  // Only the journal and verified ready list can introduce waiting work.
  const waiting=tasks.filter(task=>task.stage==='queue').length
  if (row.sources.tasks==='current' || tracked && ready.status==='fulfilled' && waiting===0) row.waitingIssues=waiting
  return tasks.map(task=>summary(task,repo))
}

function fillTimeline(row:OverviewProject, tasks:DashboardTask[], activity:RepositoryActivity|undefined, budget:number) {
  const entries:{at:number; bytes:number; kind:'task'|'github'; add:()=>void; omit:()=>void}[]=[]
  const reserved=new Map<object,number>()
  function offer<T extends object>(at:number|undefined,item:T,target:T[],kind:'task'|'github',omit:()=>void) {
    entries.push({at:at ?? -Infinity,bytes:size(item)-(reserved.get(item) ?? 0),kind,
      add:()=>{target.push(item); reserved.delete(item)},omit})
  }
  const compactPulls=new Map<RepositoryActivity['pulls'][number],BranchPull>()
  const compactIssues=new Map<RepositoryActivity['issues'][number],BranchIssue>()
  row.workTasksComplete=row.observationOnly || row.sources.tasks==='current'
  for (const task of tasks) offer(task.activityAt,task,row.tasks,'task',()=>{
    row.sources.tasks='partial'
    if (task.stage!=='complete') row.workTasksComplete=false
  })
  if (activity && activity.repository.toLowerCase()===row.repository) {
    const result:RepositoryActivity={repository:row.repository,observedAt:activity.observedAt,base:activity.base,
      partial:activity.partial,issues:[],pulls:[],closedIssues:[],closedPulls:[],
      ...(activity.mergedPullTotal!==undefined && {mergedPullTotal:activity.mergedPullTotal}),
      ...(activity.openPullTotal!==undefined && {openPullTotal:activity.openPullTotal}),
      ...(activity.mergeQueueDepth!==undefined && {mergeQueueDepth:activity.mergeQueueDepth}),
      ...(activity.openIssueTotal!==undefined && {openIssueTotal:activity.openIssueTotal})}
    if (size(result)+32<=budget) {
      row.repositoryActivity=result
      budget-=size(result)+32
      let selectionBudget=Math.floor(budget/3)-32
      for (const selection of activity.verifiedLinkedPulls ?? []) {
        const bytes=size(selection)
        if (bytes>selectionBudget) { result.partial=true; break }
        result.verifiedLinkedPulls ??= []
        result.verifiedLinkedPulls.push(selection)
        selectionBudget-=bytes
        budget-=bytes
      }
      for (const forecast of activity.firstPrForecasts ?? []) {
        const bytes=size(forecast)+24
        if (bytes>budget/2) {result.partial=true; break}
        result.firstPrForecasts ??= []
        result.firstPrForecasts.push(forecast)
        budget-=bytes
      }
      for (const prediction of activity.prePrPredictions ?? []) {
        const bytes=size(prediction)+24
        if (bytes>budget/2) {result.partial=true; break}
        result.prePrPredictions ??= []
        result.prePrPredictions.push(prediction)
        budget-=bytes
      }
      // Reserve compact evidence first. A full timeline row replaces its reservation.
      // This keeps an older active branch visible without adding it to recent activity.
      let evidenceBudget=Math.floor(budget/3)-48
      function reserve<T extends object,U extends object>(item:T, compact:U, target:Map<T,U>) {
        // Orca validates these projected rows before serializing them for the panel.
        for (const key of Object.keys(compact) as (keyof U)[]) {
          if (compact[key]===undefined) delete compact[key]
        }
        const bytes=size(compact)
        if (bytes>evidenceBudget) return
        target.set(item,compact)
        reserved.set(item,bytes)
        evidenceBudget-=bytes
        budget-=bytes
      }
      for (const pr of activity.pulls) {
        if (pr.merged || !pr.headRefName || pr.headRepository!==row.repository) continue
        reserve(pr,compactBranchPull(pr),compactPulls)
      }
      for (const issue of activity.issues) {
        if (issue.subIssues || issue.goalEta) reserve(issue,{number:issue.number,subIssues:issue.subIssues,goalEta:issue.goalEta},compactIssues)
      }
      if (reserved.size) budget-=48
      const omit=()=>{result.partial=true}
      for (const key of ['issues','closedIssues'] as const)
        for (const item of activity[key] ?? []) offer(item.updatedAt,item,result[key]!,'github',omit)
      for (const key of ['pulls','closedPulls'] as const)
        for (const item of activity[key] ?? []) offer(item.updatedAt,item,result[key]!,'github',omit)
    } else row.repositoryActivityStatus='partial'
  }
  entries.sort((a,b)=>b.at-a.at)
  const slots={task:100,github:24}
  for (const entry of entries) {
    if (budget<entry.bytes || !slots[entry.kind]) { entry.omit(); continue }
    entry.add()
    budget-=entry.bytes
    slots[entry.kind]--
  }
  if (row.repositoryActivity) {
    if (reserved.size) row.repositoryActivity.branchEvidence={
      pulls:[...compactPulls].filter(([pr])=>reserved.has(pr)).map(([,evidence])=>evidence),
      issues:[...compactIssues].filter(([issue])=>reserved.has(issue)).map(([,evidence])=>evidence)}
    row.repositoryActivityStatus=row.repositoryActivity.partial ? 'partial' : 'current'
  }
}

export async function readOverview(profiles:Profile[],directory:Directory,read:Readers):Promise<Overview> {
  const origin=async (project:Project):Promise<ObservedOrigin>=>read.observationOrigin ? read.observationOrigin(project) :
    {repository:await read.origin(project.path),source:'checkout'}
  const overview:Overview={observedAt:Date.now(),partial:directory.truncated,projects:[]}
  const locals=new Map(directory.projects.filter(visible).map(p=>[p.id,p]))
  const consented=new Map(profiles.filter(p=>p.project && p.consent).map(p=>[p.project,p]))
  const bindings:Binding[]=[]
  const ceiling=175*1024
  for (const id of new Set([...consented.keys(),...locals.keys()])) {
    if (!id || display(id,512)!==id) { overview.partial=true; continue }
    const row=unavailable(id)
    const profile=consented.get(id)
    if (!profile) row.observationOnly=true
    overview.projects.push(row)
    const local=locals.get(id)
    if (local) bindings.push({local,row,profile})
    else overview.partial=true
  }
  await each(bindings,async binding=>{
    const {local,row,profile}=binding
    const observed=await origin(local).catch(()=>undefined)
    const repo=observed?.repository
    if (!repo || repo!==display(repo,160)) { overview.partial=true; return }
    row.repository=repo
    if (observed?.source==='registration') row.registeredOrigin=true
    if (profile && (profile.consent!==repo || row.registeredOrigin)) {
      delete binding.profile
      row.observationOnly=true
    }
  })
  // Use actual UTF-8 header sizes so short names do not crowd later projects out of the reply.
  let headers=128
  overview.projects=overview.projects.filter(row=>{
    const bytes=size(row)
    if (headers+bytes>ceiling) { overview.partial=true; return false }
    headers+=bytes
    return true
  })
  const retained=new Set(overview.projects)
  const groups=new Map<string,Binding[]>()
  for (const binding of bindings) {
    const repo=binding.row.repository
    if (!repo || !retained.has(binding.row)) continue
    if (!groups.has(repo)) groups.set(repo,[])
    groups.get(repo)!.push(binding)
  }
  // Each repository gets its own share. Multiple local journals for one origin split that share.
  const share=Math.floor((ceiling-size(overview)-128)/Math.max(1,groups.size))
  const activityByRepo=new Map<string,Pick<OverviewProject,'repositoryActivity'|'repositoryActivityStatus'>>()
  await each([...groups],async ([repo,group])=>{
    const hasProfile=group.some(binding=>binding.profile)
    const [activity,shared,peers]=await Promise.all([
      read.activity?.(repo,group.map(b=>b.row.projectId)).catch(()=>undefined),
      hasProfile ? sharedSources(repo,read) : undefined,
      hasProfile ? undefined : readPeers(repo,read)
    ])
    // Passive aliases need only a status. Keep the GitHub payload once alongside the first journal.
    const primary=group.find(binding=>binding.profile) ?? group[0]
    const quota=Math.floor(share/group.length)
    for (const binding of group) {
      const {row}=binding
      const initial=size(row)
      const sharedStations=shared?.[0][1], sharedReport=shared?.[1][1]
      const observations=peers ?? {stations:sharedStations?.status==='fulfilled'?namedPeers(sharedStations.value):undefined,
        progress:sharedReport?.status==='fulfilled'?sharedReport.value:undefined}
      const tasks=binding.profile && shared ? await managed(binding,shared,read,quota/4) : await passive(binding,observations,read,quota/3)
      if (row.localInstallation && row.stations.some(s=>s.id===row.localInstallation && s.name && recentPresence(s.at)) &&
          await read.sharesLocalName?.(row.projectId,repo,row.localInstallation).catch(()=>false)) row.localNameShared=true
      // Policy and installation metadata are optional and must also fit tiny shares.
      if (size(row)-initial>quota) {
        delete row.policy
        delete row.localNameShared
        if (row.localInstallation && size(row)-initial>quota) {
          row.stations=row.stations.filter(station=>station.id!==row.localInstallation)
          if (row.stationMembership) row.stationMembership.complete=false
          delete row.localInstallation
        }
        if (row.stationMembership && size(row)-initial>quota) {
          delete row.stationMembership
          row.sources.stations='partial'
        }
        overview.partial=true
      }
      fillTimeline(row,tasks,binding===primary ? activity : undefined,quota-(size(row)-initial)-12)
      if (binding===primary) {
        activityByRepo.set(repo,{repositoryActivity:row.repositoryActivity,repositoryActivityStatus:row.repositoryActivityStatus})
        if (read.activity && row.repositoryActivityStatus!=='current') overview.partial=true
        delete row.repositoryActivity
      }
      if (Object.values(row.sources).includes('partial') || binding.profile && Object.values(row.sources).some(s=>s!=='current')) overview.partial=true
    }
  })
  // Rebind every projection after remote work, including the local path when an ID is reused.
  const accessible=new Set<string>()
  if (read.validRepository) await each([...groups.keys()],async repo=>{
    if (await read.validRepository!(repo).catch(()=>false)) accessible.add(repo)
  })
  const current=read.currentDirectory ? await read.currentDirectory().catch(()=>undefined) : directory
  if (current?.truncated) overview.partial=true
  const visibleNow=new Map(current?.projects.filter(visible).map(p=>[p.id,p]))
  await each(bindings,async ({local,row})=>{
    if (!row.repository || !retained.has(row)) return
    const project=visibleNow.get(local.id)
    const observed=project?.path===local.path ? await origin(project).catch(()=>undefined) : undefined
    if ((!read.validRepository || accessible.has(row.repository)) && observed && observed.repository===row.repository && (observed.source==='registration')===!!row.registeredOrigin) return
    delete row.registeredOrigin
    delete row.localInstallation
    delete row.localNameShared
    delete row.stationMembership
    delete row.policy
    delete row.workTasksComplete
    delete row.waitingIssues
    delete row.repositoryActivity
    Object.assign(row,unavailable(local.id))
    overview.partial=true
  })
  // A surviving clone can still expose GitHub data even if the original checkout disappeared.
  for (const [repo,group] of groups) {
    const github=activityByRepo.get(repo)
    if (!github) continue
    const valid=group.filter(binding=>binding.row.repository===repo)
    for (const {row} of valid) row.repositoryActivityStatus=github.repositoryActivityStatus
    if (valid.length && github.repositoryActivity) {
      const activity=github.repositoryActivity
      const checkouts=new Set(valid.filter(({row})=>!row.registeredOrigin).map(({row})=>row.projectId))
      if (activity.verifiedLinkedPulls) {
        activity.verifiedLinkedPulls=activity.verifiedLinkedPulls.filter(selection=>checkouts.has(selection.projectId))
        if (!activity.verifiedLinkedPulls.length) delete activity.verifiedLinkedPulls
      }
      if (activity.firstPrForecasts) {
        const forecasts=activity.firstPrForecasts.filter(row=>checkouts.has(row.projectId))
        if (forecasts.length) activity.firstPrForecasts=forecasts
        else delete activity.firstPrForecasts
      }
      valid[0].row.repositoryActivity=activity
    }
  }
  return overview
}
