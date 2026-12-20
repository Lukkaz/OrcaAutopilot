import { ObservationBudget, observationSlot } from './observation-budget'
import { StopInterlock, stopScope } from './interlock'
import { registerTasksNavigation } from './worker-tasks-navigation'
import { registerTimelineNavigation } from './timeline-navigation'
import { readTeamProgress } from './team-progress'
import { observedTasks, projectStations, readOverview, teamSources, type StationRead, type TeamProgress } from './overview'
import { inspectStudio } from './studio'
import type { ProjectInventory } from './protocol'
import { linkedPullRepository, nativeRuntimeCheckout, projectPresenceInventory, readNativeDirectory, readProjectInventory, readWorkspaceProject } from './project-inventory'
import { createSharedProjectReader, readSharedWorkspaces, sharedProjectRoutes } from './shared-project-directory'
import {readLinkedIssueBinder} from './linked-issue-progress'
import {createCollectionScheduler} from './collection-scheduler'
import {readIssued} from './pr-forecast-journal'
import {pendingLimit, readPrePrRecords, type GoalBranch, type PrePrRead} from './pre-pr-estimate'
import {branchFreshFor,freshForecast} from './forecast-display'
import { readRepositoryActivity, readRepositoryIssuePage, readRepositoryMergedPage, type IssuePageRequest,
  type LinkedPullRead, type LinkedPullRequest, type RepositoryActivity } from './repository-activity'
import { checkoutOrigin, githubOrigin, observeOrigin, type ObservedOrigin } from './project-origin'
export { githubOrigin } from './project-origin'
import { currentNames, maxPresenceAgents, presenceChangeInterval, presenceInterval, type PresencePublication, syncPresence, validPresenceBranch } from './presence'
import { isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { AutomationMode, TaskRepository, DashboardAction, DashboardSnapshot, DashboardTask, Station } from './protocol'
import { registerOperatorCommands, sameRepository } from './operator-commands'
import { GitHub } from './github'
import { availableAgents, boundDashboard, workstationNames, memory, readLedger, workstationName } from './worker-observability'
import { metadata, requireClaimPaths, type RoleAgents } from './metadata'
import type { IssueOwnership } from './issue-ownership'
import type { PipelineRun } from './pipeline'
import { engineFor } from './engine'
import { prepareDesignation, designate } from './designate'
import { readConfig } from './config'
import { activityQuery, command, dependencies, githubRead, verifyDesignation } from './policy'
import { FirstPrTracker } from './first-pr-tracker'
import { readFirstPrHeads } from './first-pr-source'

const KEY = 'dashboard.v1'

type Status = 'Idle' | 'Running' | 'Paused' | 'Stopped' | 'Blocked'
type Profile = { project: string; consent: string; status: Status; audit: string[]; mode: AutomationMode }
type State = Profile & { revision: number; others: Profile[] }

function freshProfile(project: string): Profile {
  return { project, consent: '', status: 'Idle', audit: [], mode: 'assisted' }
}

function parseProfile(raw: JsonValue, legacy = false): Profile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.project !== 'string' ||
      typeof raw.consent !== 'string' || !['Idle','Running','Paused','Stopped','Blocked'].includes(String(raw.status)) ||
      !Array.isArray(raw.audit) || !raw.audit.every(entry => typeof entry === 'string')) throw new Error('Stored dashboard state requires recovery.')
  const mode = legacy && raw.mode === undefined ? 'assisted' : raw.mode
  if (!['observe', 'assisted', 'automatic'].includes(String(mode))) throw new Error('Stored scheduler settings require recovery.')
  return { project:raw.project, consent:raw.consent, status:raw.status as Status, audit:raw.audit as string[], mode:mode as AutomationMode }
}

function storedState(s: State) {
  const { revision, others, ...selected } = s
  return { schemaVersion: 3, revision, selected: s.project, profiles: s.project ? [...others, selected] : others }
}

function decode(raw: JsonValue): State {
  if (raw === null) return { ...freshProfile(''), revision: 0, others: [] }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid dashboard storage.')
  if (('schemaVersion' in raw && raw.schemaVersion !== 2 && raw.schemaVersion !== 3) || 'version' in raw) throw new Error('Unsupported dashboard storage version.')
  if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 0) throw new Error('Invalid dashboard revision.')
  if (!('schemaVersion' in raw)) return { ...parseProfile(raw, true), revision: raw.revision, others: [] }
  if (typeof raw.selected !== 'string' || !Array.isArray(raw.profiles)) throw new Error('Invalid dashboard project directory.')
  const profiles = raw.profiles.map(p => parseProfile(p))
  if (profiles.some(p => !p.project) || new Set(profiles.map(p => p.project)).size !== profiles.length) throw new Error('Ambiguous dashboard project directory.')
  const current = raw.selected ? profiles.find(p => p.project === raw.selected) : freshProfile('')
  const others = profiles.filter(p => p.project !== raw.selected)
  if (!current || others.some(p => ['Running','Paused','Blocked'].includes(p.status))) throw new Error('Dashboard scheduler ownership requires recovery.')
  return { ...current, revision: raw.revision, others }
}

function taskKey(project: string, repository: string, id: string) {
  return createHash('sha256').update(JSON.stringify([project,repository,id])).digest('hex')
}

async function projects(orca: OrcaWorkerApi) {
  const result = await readNativeDirectory(orca)
  return result.projects.filter(p => p.kind === 'git' && p.hostId === 'local' && !p.hidden)
}

type SharedDirectory = Parameters<typeof sharedProjectRoutes>[0]

function mergePickerProjects(native:ProjectInventory, shared:SharedDirectory) {
  const rows=[...native.projects,...shared.projects]
  const byId=new Map(rows.map(p=>[p.id,p]))
  const parents=new Map(rows.map(p=>[p.id,p.pickerAliasOf && byId.has(p.pickerAliasOf) ? p.pickerAliasOf : p.id]))
  function primary(id:string) {
    let root=id
    while (parents.get(root)!==root) root=parents.get(root)!
    parents.set(id,root)
    return root
  }
  const checkoutKey=(host:string,kind:string,path:string)=>JSON.stringify([host,kind,path])
  const checkouts=new Map<string,string>()
  for (const project of native.projects) {
    const route=nativeRuntimeCheckout(project)
    if (route) checkouts.set(checkoutKey(route.host,project.kind,route.path),project.id)
  }
  const routes=sharedProjectRoutes(shared)
  for (const project of shared.projects) {
    const route=routes.get(project.id)
    if (!route) continue
    const nativeId=checkouts.get(checkoutKey('runtime:'+encodeURIComponent(route.environmentId),project.kind,route.path))
    if (!nativeId) continue
    // Both directories already have alias groups. Join their roots, preserving exact row IDs.
    const a=byId.get(primary(nativeId))!, b=byId.get(primary(project.id))!
    if (a.id===b.id) continue
    const rankA=2*Number(a.hidden)+Number(!!a.sharedServer)
    const rankB=2*Number(b.hidden)+Number(!!b.sharedServer)
    const preferA=rankA===rankB ? a.id<b.id : rankA<rankB
    parents.set(preferA ? b.id : a.id,preferA ? a.id : b.id)
  }
  return rows.map(row=>{
    const root=primary(row.id)
    if (root!==row.id) return root===row.pickerAliasOf ? row : {...row,pickerAliasOf:root}
    if (!row.pickerAliasOf) return row
    const copy={...row}
    delete copy.pickerAliasOf
    return copy
  })
}

type PresenceIdentity = {nodeId:string; account:string; visibility:string; writable:boolean}
function writablePresence(identity?:PresenceIdentity) {
  return identity?.writable===true && ['PRIVATE','INTERNAL','PUBLIC'].includes(identity.visibility)
}
function decisionKey(repo:string, identity:{nodeId:string;account:string}) {
  return 'presence.choice.'+taskKey(repo,identity.nodeId,identity.account)
}
type PresenceConsent = {repository:string; nodeId:string; account?:string; installation?:string; name?:string; shareBranches?:boolean; automatic?:boolean}
type ObservationIdentity = PresenceIdentity & {
  permission?:string; updated?:string; base?:string; coordination?:string; stations?:string
}
type PresenceEntry = {
  scope?:symbol; stationHead?:string; identity?:PresenceIdentity; readAt:number; publishAt:number; readFailures:number; publishFailures:number; observation?:StationRead; pending?:Promise<void>
  lastPublished?:Station
}

function presenceActivity({assigned,name,branches,branchesPartial,workingAgents}:Station) {
  // Compare changes to the ETA and its evidence without treating each new observation
  // timestamp or percentage tick as a new prediction.
  return JSON.stringify([assigned,name,branchesPartial,workingAgents,branches?.map(
    ({branch,provider,agentKey,state,issue,unavailable,dispatchedTask,forecast})=>
      JSON.stringify([branch,provider,agentKey,state,issue,unavailable,dispatchedTask,forecast?.finishAt,forecast?.samples])
  ).sort()])
}

type Adapters = {
  firstPrHeads?:typeof readFirstPrHeads
  sharedProjectReader?: typeof createSharedProjectReader
  revealOperatorPanel?: (signal:AbortSignal)=>Promise<void>
  hostNames?: ()=>Promise<ReadonlyMap<string,string>>
  readLinks?:typeof readLinkedIssueBinder
  collector?:typeof createCollectionScheduler
  repositoryActivity?: (repo:string,tracking?:PrePrRead,links?:LinkedPullRead)=>Promise<RepositoryActivity>
  mergedPage?: typeof readRepositoryMergedPage
  issuePage?: typeof readRepositoryIssuePage
  sharedProgress?: (repo:string) => Promise<TeamProgress>
  checkPresenceCheckout?: (path:string)=>Promise<string|void>
  observationIdentity?: (repository:string)=>Promise<ObservationIdentity>
  presenceIdentity?: (repository:string)=>Promise<PresenceIdentity>
  presence?: (nodeId: string, own?: Station, expectedViewerId?:string, publication?:PresencePublication) => Promise<Station[]>
  withdrawPresence?: (nodeId:string, installation:string, viewer:string, publication:PresencePublication)=>Promise<void>
  origin(path: string): Promise<string>
  observationOrigin?: (project:{id:string;path:string})=>Promise<ObservedOrigin>
  github(repo: string): Pick<GitHub, 'inspect' | 'readyIssues'>
  policy(repo: string, base: string): Promise<{ readyLabel: string; issueOwnership?: IssueOwnership; requireDisjointPaths?:boolean; guardedQueue: boolean; requiredChecks: string[]; preferredAgent: string; roleAgents?: RoleAgents }>
  ledger: (repo: string) => ReturnType<typeof readLedger>
  cliAgents: typeof availableAgents
  identity(repo: string): Promise<string>
  prepare: typeof prepareDesignation
  designate: typeof designate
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
    { label: 'Branch protection', ready: protection.available && protection.value === true, detail: protection.available ? protection.value ? 'Enabled' : 'Disabled' : 'Unknown' },
    { label: 'Branch rules', ready: rules.available, detail: rules.available ? rules.value.map(r => r.type).join(', ') || 'None reported' : 'Unknown' },
    { label: 'Workflows', ready: workflows.available, detail: workflows.available ? workflows.value.map(w => w.name).join(', ') || 'None reported' : 'Unknown' },
    { label: 'Repository instructions', ready: instructions.available, detail: instructions.available ? instructions.value.join(', ') || 'None detected' : 'Unknown' }
  )
  return write && active && hasLabel
}
export async function readObservationIdentity(repo:string,gh:(args:string[])=>Promise<string>):Promise<ObservationIdentity> {
  const [owner,name]=repo.split('/')
  const query=`query ObservationIdentity($owner:String!,$name:String!) {
    viewer { id }
    repository(owner:$owner,name:$name) {
      id nameWithOwner viewerPermission visibility isArchived updatedAt
      defaultBranchRef { name target { oid } }
      coordination:ref(qualifiedName:"refs/heads/autopilot/coordination") { target { oid } }
      stations:ref(qualifiedName:"refs/heads/autopilot/presence") { target { oid } }
      issues(first:1,orderBy:{field:UPDATED_AT,direction:DESC}) { totalCount nodes { updatedAt } }
      merged:pullRequests(first:1,states:[MERGED],orderBy:{field:UPDATED_AT,direction:DESC}) { totalCount nodes { number mergedAt } }
      open:pullRequests(first:1,states:[OPEN]) { totalCount }
      pullRequests(first:1,orderBy:{field:UPDATED_AT,direction:DESC}) { totalCount nodes { updatedAt } }
    }
  }`
  const {data,errors}=JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name]))
  const r=data?.repository
  const validId=(id:unknown)=>typeof id==='string' && /^[A-Za-z0-9_=-]{1,256}$/.test(id)
  const optionalCountError=(error:{path?:unknown})=>Array.isArray(error.path) && error.path[0]==='repository' &&
    (error.path[1]==='merged' || error.path[1]==='open')
  if (errors?.some((error:{path?:unknown})=>!optionalCountError(error)) || r?.nameWithOwner?.toLowerCase()!==repo || !validId(r.id) || !validId(data.viewer?.id))
    throw new Error('GitHub account or repository access unavailable.')
  function revision(ref:{target:{oid:string}}|null) {
    if (ref===null) return 'absent'
    if (!/^[a-f0-9]{40}$/.test(ref?.target?.oid)) throw new Error('Repository revision unavailable.')
    return ref.target.oid
  }
  const updated=JSON.stringify([r.updatedAt,r.issues.totalCount,r.issues.nodes[0]?.updatedAt,
    r.pullRequests.totalCount,r.pullRequests.nodes[0]?.updatedAt,r.open?.totalCount,r.merged?.totalCount,
    r.merged?.nodes[0]?.number,r.merged?.nodes[0]?.mergedAt])
  return {nodeId:r.id,account:data.viewer.id,permission:r.viewerPermission,updated,visibility:r.visibility,
    writable:r.isArchived===false && !!r.defaultBranchRef?.name && ['ADMIN','MAINTAIN','WRITE'].includes(r.viewerPermission),
    base:JSON.stringify([r.defaultBranchRef?.name,revision(r.defaultBranchRef)]),
    coordination:revision(r.coordination),stations:revision(r.stations)}

}
const defaults: Adapters = {
  firstPrHeads:readFirstPrHeads,
  sharedProjectReader:createSharedProjectReader,
  readLinks:readLinkedIssueBinder, collector:createCollectionScheduler,
  hostNames: workstationNames,
  repositoryActivity: (repo,tracking,links) => readRepositoryActivity(repo,undefined,tracking,links),
  issuePage: readRepositoryIssuePage,
  mergedPage: readRepositoryMergedPage,
  sharedProgress: repo => readTeamProgress(repo,args=>command('gh',args)),
  origin: checkoutOrigin,
  observationOrigin: project=>observeOrigin(project),
  presence: (id,own,viewer,publication) => syncPresence(args=>command('gh',args),id,own,viewer,{publication}),
  async withdrawPresence(id,installation,viewer,publication) {
    await syncPresence(args=>command('gh',args),id,undefined,viewer,{publication,withdrawInstallation:installation})
  },
  async checkPresenceCheckout(path) {
    // Git otherwise walks up from a missing nested checkout to its enclosing repository.
    if (!isAbsolute(path) || await command('git',['-C',path,'rev-parse','--is-inside-work-tree','--show-prefix'])!=='true')
      throw new Error('Presence requires the registered checkout root.')
    return githubOrigin(await command('git',['-C',path,'remote','get-url','--all','origin']))
  },
  observationIdentity: repo=>readObservationIdentity(repo,activityQuery),
  async presenceIdentity(repo) {
    const [owner,name] = repo.split('/')
    const query = 'query($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner visibility viewerPermission isArchived defaultBranchRef{name}}}'
    const {data,errors} = JSON.parse(await command('gh',['api','--hostname','github.com','graphql','-f','query='+query,
      '-f','owner='+owner,'-f','name='+name]))
    if (errors?.length || data?.repository?.nameWithOwner?.toLowerCase()!==repo ||
        typeof data.repository.id!=='string' || !data.repository.id || typeof data.viewer?.id!=='string' || !data.viewer.id)
      throw new Error('Presence account or repository identity unavailable.')
    return {nodeId:data.repository.id,account:data.viewer.id,visibility:data.repository.visibility,
      writable:data.repository.isArchived===false && !!data.repository.defaultBranchRef?.name &&
        ['ADMIN','MAINTAIN','WRITE'].includes(data.repository.viewerPermission)}
  },
  github(repo: string) { return new GitHub(repo, args => command('gh', args)) },
  async policy(repo, base) {
    const head = await githubRead<{ sha: string }>(repo, 'commits/' + encodeURIComponent(base))
    const policy = await readConfig(repo, head.sha)
    return { readyLabel: policy.readyLabel, issueOwnership:policy.issueOwnership, requireDisjointPaths:policy.requireDisjointPaths,
      guardedQueue: Boolean(policy.guardedQueue), requiredChecks: policy.requiredChecks, preferredAgent: policy.agent, roleAgents: policy.roleAgents }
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
  prepare: prepareDesignation, designate,
  verify: verifyDesignation,
  engine: engineFor
}

function message(error: unknown) { return error instanceof Error ? error.message : 'Operation unavailable.' }

export function register(orca: OrcaWorkerApi, adapters = defaults) {
  // The initial promise also fences concurrent first reads against the single atomic migration.
  let initialization: Promise<void> | undefined
  async function load() {
    initialization ??= (async () => {
      const raw = await orca.storage.get(KEY)
      const state = decode(raw)
      if (raw !== null && typeof raw === 'object' && (!('schemaVersion' in raw) || raw.schemaVersion === 2)) await orca.storage.set(KEY, storedState(state))
    })().catch(error => { initialization = undefined; throw error })
    await initialization
    return decode(await orca.storage.get(KEY))
  }
  const interlock = new StopInterlock(key=>orca.storage.get(key),async (key,value)=>{ await orca.storage.set(key,value) })
  let activeScope: {project:string;consent:string;status:Status} | undefined
  let tail = Promise.resolve()
  const presenceKey = (project:string) => 'presence.v2.' + taskKey(project,'','consent')
  async function hostNames() {
    if (orca.grantedCapabilities.includes('workspace:read')) return adapters.hostNames?.().catch(()=>undefined)
  }
  async function localName() {
    const name=(await hostNames())?.get('local')
    if (workstationName(name)) return name
  }
  function savedConsent(value:JsonValue):PresenceConsent|undefined {
    if (value && typeof value==='object' && !Array.isArray(value) && typeof value.repository==='string' &&
        typeof value.nodeId==='string' && typeof value.account==='string' && typeof value.installation==='string' &&
        (value.name===undefined || workstationName(value.name)))
      return {repository:value.repository,nodeId:value.nodeId,account:value.account,installation:value.installation,
        automatic:value.automatic===true,shareBranches:value.shareBranches===true,...(value.name ? {name:value.name} : {})}
  }
  // Null means explicitly disabled or unreadable. Only an absent preference is eligible for defaults.
  async function presenceConsent(profile:Pick<Profile,'project'>,repo:string):Promise<PresenceConsent|null|undefined> {
    const value=await orca.storage.get(presenceKey(profile.project))
    if (value!==null) return savedConsent(value) ?? null
    const legacy=await orca.storage.get('presence.v1.'+taskKey(profile.project,repo,'consent'))
    if (typeof legacy==='string' && legacy) return {repository:repo,nodeId:legacy}
    if (legacy && typeof legacy==='object' && !Array.isArray(legacy) && typeof legacy.nodeId==='string' &&
        legacy.nodeId && typeof legacy.installation==='string' && workstationName(legacy.name))
      return {repository:repo,nodeId:legacy.nodeId,installation:legacy.installation,name:legacy.name}
    return legacy===null ? undefined : null
  }
  function installationKey(project:string,repo:string) {
    return 'engine.v1.'+project+'.'+repo.replace('/','.')+'.installation'
  }
  async function stationInstallation(project:string,repo:string) {
    const key=installationKey(project,repo)
    const existing=await orca.storage.get(key)
    if (existing===null) {
      const installation=randomUUID()
      await orca.storage.set(key,installation)
      return installation
    }
    if (typeof existing!=='string' || !/^[a-f0-9-]{36}$/i.test(existing)) throw new Error('Workstation identity unavailable')
    return existing
  }
  async function publicChoice(repo:string,identity:Pick<PresenceIdentity,'account'|'nodeId'>) {
    return orca.storage.get(decisionKey(repo,identity))
  }
  function publicApproval(choice:JsonValue|undefined,project:string,repo:string,identity:Pick<PresenceIdentity,'account'|'nodeId'>) {
    if (!choice || typeof choice!=='object' || Array.isArray(choice) || choice.project!==project) return
    const grant=savedConsent(choice)
    if (grant?.repository===repo && grant.account===identity.account && grant.nodeId===identity.nodeId) return grant
  }
  function effectivePresence(saved:PresenceConsent|null|undefined, project:string, repo:string, nodeId:string,
      identity:PresenceIdentity|undefined, choice:JsonValue|undefined) {
    if (saved===null || choice===false) return
    const grant=identity?.visibility==='PUBLIC' ? publicApproval(choice,project,repo,identity) : saved
    return grant?.repository===repo && grant.nodeId===nodeId ? grant : undefined
  }
  async function localInstallationIds(repo:string,storageKeys?:string[]) {
    // Sibling checkouts publish separate installation IDs to the same GitHub branch.
    const suffix='.'+repo.replace('/','.')+'.installation'
    const keys=(storageKeys ?? await orca.storage.keys()).filter(key=>key.startsWith('engine.v1.') && key.endsWith(suffix))
    const ids=await Promise.all(keys.map(key=>orca.storage.get(key)))
    return new Set(ids.filter((id):id is string=>typeof id==='string'))
  }
  function visibleStationReports(stations:Station[],installation:string|undefined,localIds:Set<string>) {
    return stations.filter(station=>station.id===installation || !localIds.has(station.id))
  }
  const reports=new Map<string,PresenceEntry>()
  function presenceEntry(project:string,repo:string) {
    const key=taskKey(project,repo,'presence')
    let entry=reports.get(key)
    if (!entry) {
      entry={readAt:0,publishAt:0,readFailures:0,publishFailures:0}
      reports.set(key,entry)
    }
    return entry
  }
  let pendingPoll = false
  let closed = false
  let cleanupEpoch=0
  let retryCleanupAfter=0
  let lastRevision = 0
  function serial<T>(work: () => Promise<T>) {
    const next = tail.then(work)
    tail = next.then(() => {}, () => {})
    return next
  }
  async function save(s: State, note?: string) {
    s.revision = Math.max(Date.now(), lastRevision + 1, s.revision + 1)
    if (note) s.audit = [new Date().toISOString() + ' · ' + note, ...s.audit].slice(0, 50)
    await orca.storage.set(KEY, storedState(s))
    activeScope = ['Running','Paused','Blocked'].includes(s.status) ? {project:s.project,consent:s.consent,status:s.status} : undefined
  }
  async function selected(s: Pick<Profile,'project'>, presence=false) {
    const matches = (await projects(orca)).filter(p => p.id === s.project)
    const project = matches[0]
    if (!project || matches.length!==1) throw new Error('Selected repository is unavailable on the local host.')
    if (presence) {
      const verified=await adapters.checkPresenceCheckout?.(project.path)
      if (verified) return verified
    }
    return adapters.origin(project.path)
  }
  async function bound(s: State) {
    const repo = await selected(s)
    if (!s.consent || repo !== s.consent) throw new Error('Repository identity changed. Complete setup for the selected origin.')
    return adapters.engine(orca, s.project, repo, () => interlock.check(stopScope(s.project,repo)))
  }

  const jitter = (ms: number) => Math.round(ms * (0.85 + Math.random() * 0.3))
  async function readyTasks(repo: string, policy:{readyLabel:string;issueOwnership?:IssueOwnership;requireDisjointPaths?:boolean}, viewer:string) {
    const gh = adapters.github(repo)
    const tasks: DashboardTask[] = []
    for (const issue of await gh.readyIssues(policy.readyLabel)) {
      const task: DashboardTask = { id: String(issue.number), issue: '#' + issue.number, title: issue.title,
        activityAt:issue.updatedAt, stage: 'queue', state: 'Ready', validation: 'Maintainer designation verified', retries: 0,
        dependencies: [], activity: [], actions: [] }
      try {
        await adapters.verify(repo, issue.number, { title: issue.title, body: issue.body ?? '' }, {policy,viewer})
        if (policy.requireDisjointPaths) requireClaimPaths(metadata(issue.body ?? '').allowedPaths)
        task.dependencies = dependencies(issue.body ?? '').map(n => '#' + n)
      } catch (error) {
        task.stage = 'blocked'
        task.state = 'Designation or dependencies require review'
        task.validation = message(error)
      }
      tasks.push(task)
    }
    return tasks
  }
  const minute=60_000
  const budget=new ObservationBudget()
  const firstPrRead=adapters.firstPrHeads
  const firstPr=firstPrRead && new FirstPrTracker({
    get:key=>orca.storage.get(key),
    save:async (key,value)=>{await orca.storage.set(key,value)}
  },(repo,branches)=>budget.run(()=>firstPrRead(repo,branches)))
  const forecastWrites=new Map<string,Promise<unknown>>()
  function sources(repo:string,identity:PresenceIdentity) {
    const slot=<T>(read:()=>Promise<T>,ttl:(value:T)=>number)=>{
      const cached=observationSlot(ttl)
      return (revision:string,fresh:boolean)=>cached(revision,fresh,()=>budget.run(read))
    }
    const inspection=slot(async ()=>{
      const info=await adapters.github(repo).inspect()
      if (info.repo.nameWithOwner.toLowerCase()!==repo || !info.viewer) throw new Error('GitHub identity could not be verified against origin.')
      const policy=await adapters.policy(repo,info.repo.defaultBranchRef?.name || 'HEAD')
      return {info,policy}
    },()=>5*minute)
    const ready=observationSlot<DashboardTask[]>(tasks=>tasks.length ? minute : 5*minute)
    const progress=slot(async ()=>{
      if (!adapters.sharedProgress) throw new Error('Shared progress unavailable.')
      return adapters.sharedProgress(repo)
    },value=>value.partial || value.tasks.length ? minute : 5*minute)
    const claims=slot(()=>adapters.ledger(repo),value=>value.partial || value.claims.length ? minute : 5*minute)
    const stations=slot(async ()=>{
      if (!adapters.presence) throw new Error('Presence unavailable.')
      const observedAt=Date.now()
      return {rows:await adapters.presence(identity.nodeId,undefined,identity.account),observedAt}
    },()=>minute)
    const archive:NonNullable<PrePrRead['archive']>={}
    const cacheActivity=observationSlot<RepositoryActivity>(value=>value.partial || value.issues.length ||
      value.prePrPredictions?.length || value.pulls.some(p=>!p.merged) ? minute : 5*minute)
    async function readActivity(branches:GoalBranch[],branchNames:string[],selections:LinkedPullRequest[]) {
      if (!adapters.repositoryActivity) throw new Error('Repository activity is unavailable.')
      const key='branch.predictions.v1.'+createHash('sha256').update(JSON.stringify([identity.nodeId,identity.account])).digest('hex')
      const read=adapters.repositoryActivity
      const linked=selections.length ? {selections,repositoryId:identity.nodeId,viewerId:identity.account} : undefined
      const run=async ()=>{
        let records
        try { records=readPrePrRecords(await orca.storage.get(key)) }
        catch { return {...await read(repo,undefined,linked),prePrTrackingUnavailable:true as const} }
        let issued
        try { issued=readIssued(await orca.storage.get(key+'.pr')) }
        catch { return {...await read(repo,undefined,linked),prePrTrackingUnavailable:true as const} }
        return read(repo,{branches,branchNames,records,archive,repositoryId:identity.nodeId,viewerId:identity.account,
          journal:{records:issued,save:async rows=>{await orca.storage.set(key+'.pr',rows)}},
          save:async rows=>{await orca.storage.set(key,rows)}},linked)
      }
      const pending=(forecastWrites.get(key) ?? Promise.resolve()).then(run)
      const tail=pending.catch(()=>{})
      forecastWrites.set(key,tail)
      const value=await pending.finally(()=>{if (forecastWrites.get(key)===tail) forecastWrites.delete(key)})
      if (value.repository.toLowerCase()!==repo || [value.issuePage,value.mergedPage].some(page=>page && (page.repositoryId!==identity.nodeId ||
          page.viewerId!==identity.account))) throw new Error('GitHub account or repository changed.')
      return value
    }
    let activityVersion=0
    let stationVersion=0
    return {invalidateActivity:()=>{ activityVersion++ },invalidateStations:()=>{ stationVersion++ },read(version:ObservationIdentity,fresh:boolean) {
      const identityAt=Date.now()
      let stationRead:Promise<StationRead>|undefined
      const readStations=()=>stationRead ??= version.stations==='absent' ? Promise.resolve({rows:[],observedAt:identityAt}) :
        stations(JSON.stringify([version.stations,stationVersion]),fresh)
      const base=version.base ?? ''
      let inspectionRead:ReturnType<typeof inspection>|undefined
      const inspect=()=>inspectionRead ??= inspection(base,fresh)
      const updated=JSON.stringify([base,version.updated])
      const coordination=version.coordination ?? ''
      return {inspection:inspect,ready:()=>ready(updated,fresh,async ()=>{
        const {info,policy}=await inspect()
        return budget.run(()=>readyTasks(repo,policy,info.viewer))
      }),progress:()=>coordination==='absent' ? Promise.resolve<TeamProgress>({tasks:[],partial:false,ledger:{claims:[],partial:false}}) : progress(coordination,fresh),
      claims:()=>coordination==='absent' ? Promise.resolve({claims:[],partial:false}) : claims(coordination,fresh),
      stations:readStations,activity:async (projectIds:readonly string[]):Promise<RepositoryActivity>=>{
        const refreshInventory=(adapters.readLinks || firstPr && canShareAgentInventory()) &&
          (readingInventory || inventoryDirty || !lastInventory || Date.now()-lastInventoryAt>=minute)
        const [inventory,peers]=await Promise.all([
          refreshInventory ? (readingInventory ?? localInventory()).catch(()=>undefined) : lastInventory,
          version.stations && version.stations!=='absent' ? readStations().then(value=>value.rows).catch(()=>[]) : []
        ])
        const candidates=new Map<string,Set<number>>()
        const names=new Set<string>()
        const linked=new Map<string,LinkedPullRequest>()
        function add(branch:string|undefined, issue:number|undefined) {
          if (!branch || branch.length>255) return
          names.add(branch)
          if (!issue || !Number.isSafeInteger(issue) || issue<1) return
          const issues=candidates.get(branch) ?? new Set<number>()
          issues.add(issue)
          candidates.set(branch,issues)
        }
        for (const s of inventory?.nativeSessions ?? []) {
          if (projectIds.includes(s.projectId) && s.local===true && s.state!=='done' && s.branch && s.linkedPR &&
              linkedPullRepository(s)===repo)
            linked.set(JSON.stringify([s.projectId,s.workspaceId]),{projectId:s.projectId,workspaceId:s.workspaceId,branch:s.branch,number:s.linkedPR})
          if (projectIds.includes(s.projectId) && s.local && s.state==='working' && (!s.linkedIssue || s.linkedIssue.repository.toLowerCase()===repo))
            add(s.branch,s.linkedIssue?.number)
        }
        const now=Date.now()
        for (const peer of peers) if (peer.name && peer.at<=now && now-peer.at<branchFreshFor)
          for (const b of peer.branches ?? []) if (!b.state) add(b.branch,b.issue)
        const branches:GoalBranch[]=[]
        for (const branch of [...candidates.keys()].sort()) {
          const issues=candidates.get(branch)!
          if (issues.size===1 && branches.length<pendingLimit) branches.push({issue:[...issues][0],branch})
        }
        const branchNames=[...names].sort()
        const selections=[...linked.values()]
        const activity=await cacheActivity(JSON.stringify([updated,activityVersion,branches,branchNames,selections]),fresh,
          ()=>budget.run(()=>readActivity(branches,branchNames,selections)))
        await firstPr?.localProjectionReady()
        const firstPrForecasts=firstPr?.forecasts(repo,identity.nodeId,identity.account,projectIds)
        const result=firstPrForecasts?.length ? {...activity,firstPrForecasts} : activity
        if (!result.verifiedLinkedPulls || lastInventory===inventory && !inventoryDirty) return result
        // Do not publish a selection removed by a newer inventory while this read was in flight.
        const {verifiedLinkedPulls,...rest}=result
        const current=inventoryDirty ? [] : verifiedLinkedPulls.filter(({projectId,workspaceId,branch,pull})=>
          lastInventory?.nativeSessions?.some(s=>s.projectId===projectId && s.workspaceId===workspaceId &&
            s.branch===branch && s.linkedPR===pull.number && linkedPullRepository(s)===repo))
        return current.length ? {...rest,verifiedLinkedPulls:current} : rest
      }}
    }}
  }
  type Sources=ReturnType<typeof sources>
  const scopes=new Map<string,{key:string;id:symbol;sources?:Sources;usedAt:number}>()
  function invalidateSources(repo:string) {
    const scope=scopes.get(repo)
    if (scope) delete scope.sources
  }
  const probes=new Map<string,Promise<ObservationIdentity>>()
  const probeRetry=new Map<string,number>()
  async function bindObservation(repo:string,fresh=false) {
    budget.check()
    let probe=probes.get(repo)
    if (!probe) {
      if (!fresh && (probeRetry.get(repo) ?? 0)>Date.now()) throw new Error('GitHub account or repository access unavailable.')
      const identify=adapters.observationIdentity ?? adapters.presenceIdentity
      if (!identify) throw new Error('GitHub observation identity unavailable.')
      probe=budget.run(()=>identify(repo)).catch(error=>{
        scopes.delete(repo)
        probeRetry.set(repo,Date.now()+15_000)
        throw error
      }).finally(()=>probes.delete(repo))
      probes.set(repo,probe)
    }
    const identity=await probe
    probeRetry.delete(repo)
    const key=JSON.stringify([identity.nodeId,identity.account,identity.permission,identity.visibility,identity.writable])
    let scope=scopes.get(repo)
    if (scope?.key!==key) {
      for (const [name,prior] of scopes) if (prior.usedAt+10*minute<Date.now()) scopes.delete(name)
      for (const [name,retryAt] of probeRetry) if (retryAt<=Date.now()) probeRetry.delete(name)
      scope={key,id:Symbol(),usedAt:Date.now()}
      scopes.set(repo,scope)
    }
    scope.usedAt=Date.now()
    scope.sources ??= sources(repo,identity)
    return {scope,identity,remote:scope.sources.read(identity,fresh)}
  }
  type Binding=Awaited<ReturnType<typeof bindObservation>>
  async function stillCurrent(repo:string,binding:Binding,resource:'dashboard'|'overview'|'activity'|'stations') {
    const current=await bindObservation(repo)
    if (current.scope!==binding.scope) return false
    // The activity rows describe the time of their read. New commits, issues and PRs
    // select a fresh cache entry on the next read, even if they arrive mid-request.
    if (resource==='activity') return true
    if (current.identity.stations!==binding.identity.stations) return false
    if (resource==='stations') return true
    if (current.identity.coordination!==binding.identity.coordination) return false
    // The dashboard also publishes readiness and operator controls tied to these revisions.
    return resource==='overview' || current.identity.base===binding.identity.base && current.identity.updated===binding.identity.updated
  }
  async function discover(repo: string, onboarded: boolean,binding:Binding) {
    const observedAt = Date.now()
    const {remote,identity}=binding
    const [{info,policy},tasks,team,cliAgents]=await Promise.all([
      remote.inspection(),onboarded ? remote.ready().catch(()=>undefined) : [],
      onboarded ? teamSources(repo,{claims:remote.claims,progress:adapters.sharedProgress && remote.progress}) : undefined,
      adapters.cliAgents().catch(()=>undefined)
    ])
    const {readyLabel,guardedQueue,requiredChecks,preferredAgent,roleAgents}=policy
    const ledger = team?.[0].status==='fulfilled' ? team[0].value : undefined
    const progress = team?.[1].status==='fulfilled' ? team[1].value : undefined
    return { observedAt, info, readyLabel, guardedQueue, requiredChecks, preferredAgent, roleAgents, tasks, nodeId:identity.nodeId, ledger, cliAgents, progress }
  }
  type Discovery = {
    key: string; revision:string; scope:Binding['scope']; retryAt: number; failures: number; checkedAt?: number; error?: string
    pending?: Promise<void>; result?: Awaited<ReturnType<typeof discover>>
  }
  let cache: Discovery | undefined

  async function snapshot(s: State, scan = true, fresh=false): Promise<DashboardSnapshot> {
    lastRevision = Math.max(Date.now(), s.revision, lastRevision + 1)
    const view: DashboardSnapshot = {
      revision: lastRevision, repositories: [], repositoryId: s.project || null, onboarded: false,
      mode: s.mode, settingsEditable: false, status: s.status, readiness: [], permissions: [], controls: [], modes: [],
      tasks: [], activity: [], audit: []
    }
    view.canOpenWorkspace = orca.grantedCapabilities.includes('workspace:write')
    const check = (label: string, ready: boolean, detail: string) => view.readiness.push({ label, ready, detail })
    let bindingAtStart:Binding|undefined
    let originAtStart: string | undefined
    async function finish(complete=false, repository?:string): Promise<DashboardSnapshot> {
      const accessible=!bindingAtStart || !originAtStart || await stillCurrent(originAtStart,bindingAtStart,'dashboard').catch(()=>false)
      const latest=await load()
      if (!accessible || latest.project!==s.project || latest.consent!==s.consent ||
          originAtStart && await selected(s).catch(()=>undefined)!==originAtStart) {
        return {revision:view.revision,repositoryId:view.repositoryId,repositories:view.repositories,
          status:view.status,mode:view.mode,onboarded:false,settingsEditable:false,modes:[],controls:[],
          tasks:[],activity:[],audit:[],permissions:[],readiness:[{label:'Discovery',ready:false,detail:'Project origin or GitHub access changed. Refresh to reconnect.'}]}
      }
      return boundDashboard(view,complete,repository)
    }
    let completeTaskSources = false
    try {
      const available = await projects(orca)
      view.repositories = available.map(({ id, name }) => ({ id, name }))
      const project = available.find(p => p.id === s.project)
      if (!project) {
        check('Orca repository', false, s.project ? 'Selected project is unavailable.' : 'Select a local Git repository.')
        return boundDashboard(view)
      }
      const repo = await adapters.origin(project.path)
      originAtStart = repo
      check('GitHub origin', true, repo)
      const binding=await bindObservation(repo,fresh).catch(error=>{
        const entry=presenceEntry(s.project,repo)
        entry.observation=undefined
        entry.identity=undefined
        entry.scope=undefined
        cache=undefined
        check('Discovery',false,message(error))
        return undefined
      })
      bindingAtStart=binding
      if (adapters.presence && adapters.presenceIdentity && s.project.length<=512 && repo.length<=160) {
        const entry=presenceEntry(s.project,repo)
        const localConsent=await presenceConsent(s,repo)
        if (binding && (entry.stationHead!==binding.identity.stations || entry.scope!==binding.scope.id || fresh)) {
          if (entry.scope!==binding.scope.id) entry.observation=undefined
          entry.readAt=0
        }
        if (binding && scan && !entry.pending && Date.now()>=entry.readAt) {
          void refreshPresence(s,repo,entry,undefined,undefined,inventory,binding).then(()=>serial(async ()=>{
            const latest=await load()
            if (!closed && latest.project===s.project) orca.panels.post('dashboard.changed',await snapshot(latest,false))
          })).catch(error=>orca.log(message(error)))
        }
        if (fresh) await entry.pending
        const identity=binding?.identity
        // Saved consent remains revocable locally when GitHub is offline.
        const nodeId=identity?.nodeId ?? (localConsent?.repository===repo ? localConsent.nodeId : undefined)
        if (nodeId) {
          const installation=await orca.storage.get(installationKey(s.project,repo))
          if (typeof installation==='string' && /^[a-f0-9-]{36}$/i.test(installation)) view.localInstallation=installation
          const isPublic=identity?.visibility==='PUBLIC'
          const choice=identity && await publicChoice(repo,identity)
          const disabled=localConsent===null
          const consent=effectivePresence(localConsent,s.project,repo,nodeId,identity,choice)
          const enabled=!!consent
          const accountChanged=enabled && consent.account && consent.account!==identity?.account
          const observed=entry.observation
          const rows=observed?.rows ?? []
          const localIds=rows.length ? await localInstallationIds(repo) : new Set<string>()
          const projected=projectStations(currentNames(visibleStationReports(rows,view.localInstallation,localIds)),48*1024)
          view.presence={target:{projectId:s.project,fullName:repo,nodeId},enabled,
            ...(isPublic && identity && writablePresence(identity) ? {publicDecision:{account:identity.account,pending:(choice===null || choice===true) && !disabled}} : {}),
            shareName:enabled && consent.installation===installation && (!!consent.name || consent.automatic===true),
            shareBranches:enabled && consent.installation===installation && consent.shareBranches===true,
            status:!identity || (enabled && !writablePresence(identity)) || accountChanged || entry.readFailures || (enabled && entry.publishFailures) ? 'unavailable' : rows.length ? 'reported' : 'waiting',
            rows:projected.stations,...(observed && {membership:{observedAt:observed.observedAt,complete:projected.membershipComplete}})}
        }
      }
      view.onboarded = s.consent === repo
      if (view.onboarded && repo.length<=160) view.observedRepository = repo
      if (view.onboarded && ['Running','Paused','Blocked'].includes(s.status)) view.controls.push('emergencyStop')
      if (view.onboarded && s.status === 'Running') view.controls.push('pause')
      if (!binding) return finish(false,s.consent)
      if (view.onboarded) view.audit = s.audit
      const journal = view.onboarded ? await adapters.engine(orca, s.project, repo).tasks({readOnly:true}).catch(error=>{
        check('Local tasks',false,message(error))
        return undefined
      }) : []
      const tracked = (journal ?? []).map(task=>({...task,journal:true as const}))
      let settingsUnlocked = s.status === 'Idle'
      if (view.onboarded) {
        view.ledger = { status: 'unknown', claims: [] }
        const prefix = 'engine.v1.' + s.project + '.' + repo.replace('/','.')
        const [savedRun, installation] = await Promise.all([orca.storage.get(prefix + '.run'), orca.storage.get(prefix + '.installation')])
        const run = savedRun as unknown as PipelineRun | null
        if (s.status === 'Stopped') settingsUnlocked = !run || (run.status === 'complete' &&
          run.config.repository === repo && run.config.projectId === s.project && run.tasks.every(t => !t.pending && ['complete','cancelled'].includes(t.phase)))
        if (typeof installation === 'string' && /^[a-f0-9-]{36}$/i.test(installation)) view.localInstallation = installation
        const assignments = new Map((run?.config?.repository === repo && run.config.projectId === s.project ? run.tasks : [])
          .filter(t => t.phase === 'working' || t.phase === 'reviewing').map(t => [String(t.number), t.assignment?.role]))
        for (const task of tracked) {
          const role = assignments.get(task.id)
          if (role === 'reviewer' || role === 'author') task.role = role
        }
        if (journal) view.resources = { memoryPercent: memory(), assigned: tracked.filter(t => t.role).length }
      }
      view.tasks.push(...tracked.map(t => ({...t, id:taskKey(s.project,repo,t.id)})))
      view.activity = tracked.flatMap(t => t.activity.slice(0,3).map(entry => t.issue + ' · ' + entry)).slice(0, 50)
      const key = JSON.stringify([s.project,repo,view.onboarded])
      const revision=JSON.stringify([binding.identity.base,binding.identity.updated,binding.identity.coordination])
      const revisionChanged=cache?.key===key && cache.scope===binding.scope && cache.revision!==revision
      if (cache?.key!==key || cache.scope!==binding.scope || revisionChanged) {
        cache={key,revision,scope:binding.scope,retryAt:0,failures:0,result:revisionChanged ? cache?.result : undefined}
      }
      const entry = cache
      if ((scan || revisionChanged && entry.result) && !entry.pending && (fresh || Date.now() >= entry.retryAt)) {
        entry.pending = discover(repo, view.onboarded,binding).then(result => {
          entry.checkedAt = Date.now()
          entry.result = result
          entry.error = undefined
          entry.failures = 0
          entry.retryAt = Date.now() + (result.tasks?.length || result.progress?.tasks.length || s.status==='Running' ? minute : 5*minute)
        }, error => {
          entry.result = undefined
          entry.error = message(error)
          entry.failures++
          entry.retryAt = Date.now() + jitter(Math.min(600_000, 15_000 * 2 ** Math.min(6, entry.failures - 1)))
        }).finally(() => {
          entry.pending = undefined
          if (!closed && cache === entry) {
            void serial(async () => orca.panels.post('dashboard.changed', await snapshot(await load(), false)))
              .catch(error => orca.log(message(error)))
          }
        })
      }
      // Once the panel has data, publish the replacement after discovery settles.
      if (entry.pending && (fresh || entry.result)) await entry.pending
      const result = entry.result
      view.discoveryAt = result?.observedAt
      if (entry.error) check('Discovery', false, entry.error + ' · Next retry after ' + new Date(entry.retryAt).toLocaleTimeString())
      if (entry.pending) check('GitHub discovery', true, 'Checking repository in the background.')
      if (entry.checkedAt) check('Last GitHub scan', true, new Date(entry.checkedAt).toLocaleString())
      if (!result) return finish(false,s.consent)
      if (view.resources) {
        view.resources.cliAgents = result.cliAgents
        view.resources.preferredAgent = result.preferredAgent
        view.resources.roleAgents = result.roleAgents
      }
      if (view.onboarded && result.ledger && entry.checkedAt) {
        const status = entry.error || Date.now()-result.observedAt > 60_000 ? 'stale' : result.ledger.partial ? 'partial' : 'current'
        view.ledger = { claims: result.ledger.claims, status, observedAt: result.observedAt }
        const events = [...result.ledger.claims].sort((a,b)=>b.heartbeatAt-a.heartbeatAt).slice(0,10)
        view.activity.unshift(...events.map(c => '#' + c.issue + ' · ' + c.developer + ' · heartbeat ' + new Date(c.heartbeatAt).toISOString()))
      }
      const writable = reportInspection(view, result.info, result.readyLabel)
      const roles = ['implementation','review','remediation'] as const
      const providers = new Set(roles.map(role => result.roleAgents?.[role] ?? result.preferredAgent))
      const missing = [...providers].filter(id => !result.cliAgents?.includes(id))
      check('Configured agents', !missing.length, !result.cliAgents ? 'Orca agent inventory unavailable.' :
        missing.length ? 'Enable in Orca Settings → Agents: ' + missing.join(', ') : 'Configured agents are available on this Orca host.')
      check('Required CI checks', result.requiredChecks.length > 0, result.requiredChecks.join(', ') ||
        'Add the exact CI job names to .autopilot/config.json before starting. Run Workstream for Orca: Inspect studio readiness from the command palette.')
      const required = ['storage:own', 'workspace:read', 'workspace:create', 'agent:read', 'agent:launch', 'terminal:send']
      const consented = required.every(cap => orca.grantedCapabilities.includes(cap))
      for (const cap of required) {
        const granted = orca.grantedCapabilities.includes(cap)
        view.permissions.push({ label: cap, granted, detail: granted ? 'Orca permission granted' : 'Grant this permission in Orca.' })
      }
      const eligible = result.guardedQueue && result.info.rules.available && result.info.rules.value.some(rule => rule.type === 'merge_queue') && writable && consented
      view.guardedQueueEligible = eligible
      if (!entry.error && !entry.pending && s.project.length<=512 && repo.length<=160 && result.nodeId && result.nodeId.length<=256)
        view.operatorRepository = {projectId:s.project,fullName:repo,nodeId:result.nodeId}
      if (view.onboarded && !entry.error && !entry.pending && !result.info.repo.isArchived && result.info.repo.hasIssuesEnabled) {
        view.issueRepository = { projectId: s.project, fullName: repo, nodeId: result.nodeId }
      }
      view.settingsEditable = view.onboarded && !!journal && settingsUnlocked && !entry.error && !entry.pending
      if (view.settingsEditable) view.modes = eligible ? ['observe', 'assisted', 'automatic'] : ['observe', 'assisted']
      const detail = s.mode === 'observe' ? 'Start prepares implementation branches and draft pull requests. A person reviews and merges on GitHub.'
        : s.mode === 'automatic' ? 'Start may publish branches and pull requests and request guarded merge queue admission.'
        : eligible ? 'Start prepares changes. Use Approve when the task offers guarded queue submission, or merge on GitHub.'
        : 'Start creates a shared coordination branch and may publish implementation branches and draft pull requests. Merge manually.'
      check('Automation', s.mode !== 'automatic' || eligible, 'Start shares task stages and assigned agent roles in this repository. ' + detail)
      if (!view.onboarded) {
        check('Read-only onboarding', true, 'Finish setup authorizes discovery of ready issues for this repository.')
        if (!entry.error && !entry.pending && !['Running','Paused','Blocked'].includes(s.status)) view.controls.push('finishOnboarding')
        return finish()
      }
      view.tasks = observedTasks(tracked,result.tasks ?? [],result.progress?.tasks ?? [],result.ledger?.claims ?? [],view.localInstallation)
        .map(t => ({...t,id:taskKey(s.project,repo,t.id)}))
      if (adapters.sharedProgress && (!result.progress || result.progress.partial)) {
        check('Team task progress',false,'Shared GitHub progress is incomplete.')
      }
      if (!result.tasks) check('Ready issues',false,'GitHub ready issues are unavailable.')
      completeTaskSources = !!journal && !!result.tasks && view.ledger?.status==='current' && !!result.progress && !result.progress.partial
      const waiting=view.tasks.filter(task=>task.stage==='queue').length
      if (!entry.pending && !entry.error && (completeTaskSources || journal && result.tasks && waiting===0)) view.waitingIssues=waiting
      const launchReady = !settingsUnlocked || (!missing.length && result.requiredChecks.length > 0)
      if (journal && result.tasks && launchReady && (s.mode !== 'automatic' || eligible) && !entry.error && !entry.pending && writable && consented && !['Running','Blocked'].includes(s.status)) view.controls.push('start')

    } catch (error) { check('Discovery', false, message(error)) }
    return finish(completeTaskSources,s.consent)
  }

  async function action(input: DashboardAction, requestedScope?:string, guard?:()=>Promise<void>) {
    const s = await load()
    let note: string = input.type
    if (input.type === 'selectRepository') {
      if (['Running','Paused','Blocked'].includes(s.status)) throw new Error('Stop the current run before switching repositories.')
      if (!(await projects(orca)).some(p => p.id === input.repositoryId)) throw new Error('Unknown local Git repository.')
      if (input.repositoryId !== s.project) {
        // A deliberate coordinator switch rechecks setup and issue eligibility for its new checkout.
        if (s.project) {
          const nextRepo=await selected({project:input.repositoryId}).catch(()=>undefined)
          if (nextRepo) invalidateSources(nextRepo)
        }
        operator.clearSelections()
        const { revision, others, ...previous } = s
        const next = others.find(p => p.project === input.repositoryId) ?? freshProfile(input.repositoryId)
        const remaining = others.filter(p => p.project !== next.project)
        if (previous.project) remaining.push(previous)
        Object.assign(s, next, { revision, others: remaining })
      }
    } else if (input.type === 'setPresence') {
      const target = input.repository
      if (!target || typeof input.enabled!=='boolean' || target.projectId!==s.project ||
          (input.shareBranches!==undefined && typeof input.shareBranches!=='boolean')) throw new Error('Presence repository changed.')
      const repo=target.fullName
      const entry=presenceEntry(s.project,repo)
      const prior=await presenceConsent(s,repo)
      if (input.enabled) {
        if (!adapters.presence || !adapters.presenceIdentity || await selected(s,true)!==repo)
          throw new Error('Presence repository changed.')
        const identity=await adapters.presenceIdentity!(repo)
        if (!entry.identity || entry.identity.account!==identity.account || entry.identity.nodeId!==identity.nodeId) {
          scopes.delete(repo)
          entry.readAt=0
          entry.identity=undefined
          entry.observation=undefined
          throw new Error('Presence account or repository changed. Refresh the selected project.')
        }
        if (!writablePresence(identity) || (identity.visibility==='PUBLIC' || input.publicAccount!==undefined) &&
            (identity.visibility!=='PUBLIC' || input.publicAccount!==identity.account || entry.identity.visibility!=='PUBLIC'))
          throw new Error('Confirm sharing for the current repository visibility and account.')
        if (identity.nodeId!==target.nodeId) throw new Error('Presence repository changed.')
        if ((input.shareBranches && !input.shareName) || (input.shareName!==undefined &&
            (!workstationName(input.shareName) || input.shareName!==await localName())))
          throw new Error('Local workstation name changed or is unavailable.')
        await guard?.()
        const installation=await stationInstallation(s.project,repo)
        const consent={repository:repo,account:identity.account,nodeId:identity.nodeId,installation,...(input.shareName ?
          {name:input.shareName,shareBranches:input.shareBranches===true} : {})}
        await guard?.()
        if (await selected(s,true)!==repo) throw new Error('Presence repository changed.')
        const newPublicGrant=identity.visibility==='PUBLIC' && !publicApproval(await publicChoice(repo,identity),s.project,repo,identity)
        await orca.storage.set(presenceKey(s.project),consent)
        await orca.storage.set(decisionKey(repo,identity)+'.owner',s.project)
        await orca.storage.set(decisionKey(repo,identity),identity.visibility==='PUBLIC' ? {project:s.project,...consent} : true)
        if (newPublicGrant || !prior || prior.repository!==repo || prior.nodeId!==consent.nodeId || prior.account!==consent.account ||
            prior.name!==input.shareName || !!prior.shareBranches!==!!input.shareBranches || prior.installation!==installation)
          entry.publishAt=0
        await refreshPresence(s,repo,entry,consent,identity)
      } else {
        if (input.publicAccount!==undefined) {
          if (await selected(s,true)!==repo) throw new Error('Presence checkout changed')
          const identity=adapters.presenceIdentity && await adapters.presenceIdentity!(repo)
          if (!identity || identity.visibility!=='PUBLIC' || identity.account!==input.publicAccount || identity.nodeId!==target.nodeId)
            throw new Error('Public presence account or repository changed')
          await guard?.()
          await orca.storage.set(decisionKey(repo,identity),false)
        } else {
          if (prior?.repository!==repo || prior.nodeId!==target.nodeId) throw new Error('Presence repository changed.')
          await guard?.()
          await orca.storage.set(presenceKey(s.project),false)
          if (prior.account) {
            const identity={nodeId:prior.nodeId,account:prior.account}
            const choice=await publicChoice(repo,identity)
            await orca.storage.set(decisionKey(repo,identity),false)
            const installation=prior.installation
            if (adapters.withdrawPresence && installation && installation===await orca.storage.get(installationKey(s.project,repo))) {
              const allowPublic=publicApproval(choice,s.project,repo,identity)?.installation===installation
              try {
                await adapters.withdrawPresence(identity.nodeId,installation,identity.account,{repository:repo,allowPublic,
                  async checkCheckout() {
                    if (closed || await selected(s,true)!==repo) throw new Error('Presence checkout changed')
                  }})
              } catch {
                orca.log('Sharing stopped locally. The last workstation report will expire if it is still on GitHub.')
              }
            }
          }
        }
        scopes.get(repo)?.sources?.invalidateStations()
        entry.readAt=entry.publishAt=entry.publishFailures=0
        entry.observation=undefined
      }
      candidates.delete(s.project)
      note = input.enabled ? 'Enabled repository presence sharing' : 'Stopped repository presence sharing'
    } else if (input.type === 'setMode') {
      const view = await snapshot(s)
      if (!view.settingsEditable) throw new Error('Finish setup and stop the coordinator with all tasks settled before changing settings.')
      if (!view.modes.includes(input.mode)) throw new Error('Mode unavailable under the current repository policy.')
      await guard?.()
      s.mode = input.mode
    } else if (input.type === 'task') {
      const engine = await bound(s)
      const task = (await engine.tasks()).find(t => taskKey(s.project,s.consent,t.id) === input.taskId)
      const number = Number(task?.id)
      if (!task?.actions.includes(input.action) || !Number.isSafeInteger(number) || number < 1) {
        throw new Error('Task control unavailable.')
      }
      note = input.action + ' #' + number
      if (input.action === 'approve') {
        await assertTarget(s, input.repository)
        if (s.mode !== 'assisted' || !/^[0-9a-f]{40}$/.test(input.expectedHead) || task.head !== input.expectedHead) {
          throw new Error('Review the current pull request commit before approving.')
        }
        await engine.action(number, input.action, input.expectedHead)
      } else await engine.action(number, input.action)
    } else if (input.type === 'pause' || input.type === 'emergencyStop') {
      if (requestedScope && requestedScope !== stopScope(s.project,s.consent)) throw new Error('Selected coordinator changed before stop.')
      if (requestedScope && s.status === 'Stopped') {
        await interlock.finish(requestedScope)
        return snapshot(s,false)
      }
      if (!s.consent || !['Running','Paused','Blocked'].includes(s.status) || (input.type === 'pause' && s.status !== 'Running')) throw new Error('Control unavailable.')
      const engine = input.type === 'emergencyStop' ? adapters.engine(orca,s.project,s.consent) : await bound(s)
      await guard?.()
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
        await guard?.()
        if (s.consent && s.consent !== inspected) s.mode = 'assisted'
        s.consent = inspected
      } else {
        const scope = stopScope(s.project,s.consent)
        if (await interlock.restore(scope)) throw new Error('Complete the pending emergency stop before starting.')
        const engine = await bound(s)
        await guard?.()
        activeScope = {project:s.project,consent:s.consent,status:'Blocked'}
        s.status = 'Blocked'
        await save(s, 'Starting scheduler')
        const options = { autonomous: s.mode === 'automatic', supervised: s.mode === 'assisted' && view.guardedQueueEligible === true }
        try { await engine.start(options) }
        catch (error) {
          await save(s, 'Start requires recovery · ' + message(error))
          throw error
        }
        s.status = 'Running'
      }
    }
    await save(s, input.type === 'selectRepository' ? undefined : note)
    if (requestedScope && s.status === 'Stopped') {
      await interlock.finish(requestedScope)
      activeScope = undefined
    }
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

  const operator = registerOperatorCommands(orca,{
    async check(kind,target) {
      const state = await load()
      const view = await snapshot(state,false)
      const operationTarget=kind==='presence' ? view.presence?.target : view.operatorRepository
      if (!operationTarget || !sameRepository(operationTarget,target) ||
          (kind!=='finishOnboarding' && kind!=='presence' && !view.onboarded) ||
          await adapters.identity(target.fullName)!==target.nodeId || await selected(state)!==target.fullName)
        throw new Error('The selected repository changed or discovery is incomplete. Refresh Workstream for Orca and select the project again.')
      const available = kind==='createIssue' || kind==='designate' ? !!view.issueRepository :
        kind==='presence' ? !!view.presence : kind==='mode' ? view.settingsEditable :
        kind==='sync' ? view.status==='Running' : kind==='readiness' || view.controls.includes(kind)
      if (!available) throw new Error('This operation is unavailable for the selected project in its current state.')
    },
    confirm(input,guard) {
      return serial(async ()=>{
        const {kind,repository} = input.intent
        if (kind==='sync') {
          const state = await load()
          if (state.status!=='Running') throw new Error('Sync requires a running scheduler.')
          return reconcile(state,guard)
        }
        if (kind==='mode' && input.mode) return action({type:'setMode',mode:input.mode},undefined,guard)
        if (kind==='presence' && typeof input.enabled==='boolean')
          return action({type:'setPresence',repository,enabled:input.enabled,shareName:input.shareName,shareBranches:input.shareBranches,publicAccount:input.publicAccount},undefined,guard)
        if (kind==='finishOnboarding' || kind==='start' || kind==='pause') return action({type:kind},undefined,guard)
        throw new Error('Use the confirmation for the requested operation.')
      })
    }
  },adapters.revealOperatorPanel)

  orca.panels.handle('dashboard.studioReadiness', async target => {
    await assertTarget(await load(), target)
    const report = await inspectStudio(target.fullName, target.nodeId)
    await assertTarget(await load(), target)
    return report
  })

  const previews = new Map<string, { token:string; target: string; digest: string; label: string; maintainer: string; expires: number }>()
  async function designationScope(repository: TaskRepository, issueNumber: number) {
    if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) throw new Error('Enter a positive issue number.')
    await assertTarget(await load(),repository)
    const {repo} = await adapters.github(repository.fullName).inspect()
    if (repo.nameWithOwner.toLowerCase() !== repository.fullName || !repo.defaultBranchRef?.name ||
        repo.isArchived || !repo.hasIssuesEnabled) throw new Error('Repository unavailable for designation.')
    return (await adapters.policy(repository.fullName,repo.defaultBranchRef.name)).readyLabel
  }
  const selectionKey = (target: TaskRepository, issue: number) => JSON.stringify([target.projectId,target.nodeId,target.fullName,issue])
  orca.panels.handle('dashboard.previewIssue', (input,ctx) => serial(async () => {
    previews.delete(ctx.panel.id)
    const {repository,issueNumber} = input
    const token = operator.designationToken(ctx,repository)
    const label = await designationScope(repository,issueNumber)
    const preview = await adapters.prepare(repository.fullName,issueNumber,label).catch(error => {
      if (error instanceof Error && /safe full-preview limits/.test(error.message)) {
        throw new Error('This panel cannot display the complete issue safely. Use the task CLI inspect command to review it.')
      }
      throw error
    })
    if (preview.repository.toLowerCase() !== repository.fullName || preview.issueNumber !== issueNumber || preview.readyLabel !== label ||
        !/^[a-f0-9]{64}$/.test(preview.digest)) throw new Error('Issue preview identity changed.')
    if (preview.title.length > 256 || preview.body.length > 4000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(preview.title + preview.body)) {
      throw new Error('This panel cannot display the complete issue safely. Review it with the task CLI inspect command.')
    }
    if (token && !preview.alreadyDesignated) {
      for (const [id,entry] of previews) if (entry.expires < Date.now()) previews.delete(id)
      if (previews.size >= 64) throw new Error('Too many open previews. Retry after an existing preview expires.')
      previews.set(ctx.panel.id,{token,target:selectionKey(repository,issueNumber),digest:preview.digest,label,maintainer:preview.maintainer,expires:Date.now()+600_000})
    }
    return preview
  }))
  orca.panels.handle('dashboard.confirmReady', (input,ctx) => serial(async () => {
    const {repository,issueNumber,digest} = input
    const guard = operator.consume('designate',repository,input.intent,ctx)
    const reviewed = previews.get(ctx.panel.id)
    previews.delete(ctx.panel.id)
    if (!reviewed || reviewed.token!==input.intent?.token || reviewed.expires < Date.now() || reviewed.target !== selectionKey(repository,issueNumber) ||
        reviewed.digest !== digest) throw new Error('Preview the current issue in this panel before confirming.')
    const label = await designationScope(repository,issueNumber)
    if (label !== reviewed.label) throw new Error('Ready label changed. Preview again.')
    const current = await adapters.prepare(repository.fullName,issueNumber,label)
    if (current.digest !== digest || current.maintainer !== reviewed.maintainer || current.alreadyDesignated) throw new Error('Issue or maintainer changed. Preview again.')
    await assertTarget(await load(),repository)
    await guard()
    await adapters.designate(repository.fullName,issueNumber,label,digest)
    invalidateSources(repository.fullName)
    cache = undefined
    return {issueNumber}
  }))
  orca.panels.handle('dashboard.createIssue', (input,ctx) => serial(async () => {
    const guard = operator.consume('createIssue',input.repository,input.intent,ctx)
    const state = await load()
    await assertTarget(state, input.repository)
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 256 ||
        typeof input.body !== 'string' || input.body.length > 8000) throw new Error('Enter a title up to 256 characters and a description up to 8000 characters.')
    let number: number
    await guard()
    try { number = await adapters.createIssue(input.repository.nodeId, input.title.trim(), input.body) }
    catch { throw new Error('GitHub did not confirm issue creation. Check the repository before submitting again.') }
    scopes.get(input.repository.fullName)?.sources?.invalidateActivity()
    try { await save(state, 'Created issue #' + number) }
    catch { orca.log('Created issue #' + number + ' but could not save its audit entry.') }
    return { number }
  }))
  orca.panels.handle('dashboard.openWorkspace', input => serial(async () => {
    const state = await load()
    await assertTarget(state, input.repository)
    const task = (await adapters.engine(orca, state.project, state.consent).tasks()).find(t => taskKey(state.project,state.consent,t.id) === input.taskId)
    if (!task?.workspace) throw new Error('Task workspace unavailable.')
    const { workspaces } = await orca.host.call('workspace.list')
    const matches=workspaces.filter(w=>w.id===task.workspace)
    if (!matches.length || matches.some(w=>w.projectId!==state.project || w.hostId!=='local' || w.kind!=='worktree')) {
      throw new Error('Task workspace no longer belongs unambiguously to this local project.')
    }
    return orca.host.call('workspace.open', { workspaceId: task.workspace })
  }))
  async function observation(project:{id:string;path:string}):Promise<ObservedOrigin> {
    return adapters.observationOrigin ? adapters.observationOrigin(project) : {repository:await adapters.origin(project.path),source:'checkout'}
  }
  async function withObservation<T>(projectId:string, expectedRepository:string|undefined, read:(repo:string)=>Promise<T>) {
    const lookup = async () => {
      const project = (await projects(orca)).find(item=>item.id===projectId)
      if (!project) throw new Error('Repository activity requires a visible local Git project.')
      return {project,origin:await observation(project)}
    }
    const initial = await lookup()
    const repo = initial.origin.repository
    if (expectedRepository && expectedRepository!==repo) throw new Error('Project origin changed.')
    const result = await read(repo)
    const current=await lookup()
    if (current.origin.repository!==repo || current.project.path!==initial.project.path) throw new Error('Project origin changed. Refresh to read its current activity.')
    return {result,origin:current.origin}
  }
  async function readProjectActivity(projectId:string, expectedRepository?:string, fresh=false) {
    const {result,origin}=await withObservation(projectId,expectedRepository,async repo=>{
      const binding=await bindObservation(repo,!!expectedRepository || fresh)
      // Detach a read captured before the user's refresh. Passive callers
      // still share the new flight and forecast writes remain serialized.
      if (fresh) binding.scope.sources?.invalidateActivity()
      const activity=await binding.remote.activity([projectId])
      if (!await stillCurrent(repo,binding,'activity')) throw new Error('GitHub account or repository changed.')
      return activity
    })
    if (origin.source==='checkout') return result
    const {verifiedLinkedPulls,firstPrForecasts,...registered}=result
    return {...registered,registeredOrigin:true as const}
  }
  async function readIssuePage(input:IssuePageRequest) {
    if (!input || typeof input.repository!=='string' || !input.repository || !adapters.issuePage)
      throw new Error('Project issue page unavailable.')
    const {result}=await withObservation(input.projectId,input.repository,()=>budget.run(()=>adapters.issuePage!(input)))
    if (result.repository!==input.repository || result.issuePage.repositoryId!==input.repositoryId ||
        result.issuePage.viewerId!==input.viewerId) throw new Error('GitHub account or repository changed. Refresh the project.')
    return result
  }
  async function readMergedPage(input:IssuePageRequest) {
    if (!input || typeof input.repository!=='string' || !input.repository || !adapters.mergedPage)
      throw new Error('Project merged PR page unavailable.')
    const {result}=await withObservation(input.projectId,input.repository,async repo=>{
      const page=await budget.run(()=>adapters.mergedPage!(input))
      const {identity}=await bindObservation(repo,true)
      if (identity.nodeId!==input.repositoryId || identity.account!==input.viewerId)
        throw new Error('GitHub account or repository changed. Refresh the project.')
      return page
    })
    if (result.repository!==input.repository || result.mergedPage.repositoryId!==input.repositoryId ||
        result.mergedPage.viewerId!==input.viewerId) throw new Error('GitHub account or repository changed. Refresh the project.')
    return result
  }
  orca.panels.handle('dashboard.mergedPage',readMergedPage)
  orca.panels.handle('dashboard.repositoryActivity',({projectId,refresh})=>readProjectActivity(projectId,undefined,refresh===true))
  orca.panels.handle('dashboard.issuePage',readIssuePage)
  const openTasks=registerTasksNavigation(orca,target=>readProjectActivity(target.projectId,target.repository),readIssuePage,readMergedPage)
  registerTimelineNavigation(orca,{
    async project(item) {
      const project=(await projects(orca)).find(p=>p.id===item.projectId)
      if (!project || await adapters.origin(project.path)!==item.repository.toLowerCase()) throw new Error('Project origin changed.')
      return project
    },
    async journal(item) {
      const state=decode(await orca.storage.get(KEY))
      const profile=[state,...state.others].find(p=>p.project===item.projectId && p.consent===item.repository.toLowerCase())
      if (!profile) return []
      const tasks=await adapters.engine(orca,profile.project,profile.consent).tasks({readOnly:true})
      return tasks.map(t=>({...t,journal:true as const}))
    }
  },openTasks)
  async function overview(input?:{projectId?:string;refresh?:boolean}) {
    const projectId=input?.projectId
    const state = decode(await orca.storage.get(KEY))
    const directory=async ()=>{
      const result=await readNativeDirectory(orca)
      return projectId===undefined ? result : {...result,projects:result.projects.filter(p=>p.id===projectId)}
    }
    const bindings=new Map<string,Promise<Binding>>()
    function bind(repo:string) {
      let pending=bindings.get(repo)
      if (!pending) {
        pending=bindObservation(repo,input?.refresh===true)
        bindings.set(repo,pending)
      }
      return pending
    }
    const profiles=[state,...state.others].filter(p=>projectId===undefined || p.project===projectId)
    const report=await readOverview(profiles, await directory(), {
      async currentDirectory() {
        const latest=decode(await orca.storage.get(KEY))
        const allowed=new Map([latest,...latest.others].map(p=>[p.project,p.consent]))
        const current=await directory()
        const revoked=new Set(profiles.filter(p=>p.consent && allowed.get(p.project)!==p.consent).map(p=>p.project))
        return {...current,projects:current.projects.filter(p=>!revoked.has(p.id))}
      },
      async validRepository(repo) {
        return stillCurrent(repo,await bind(repo),'overview')
      },
      activity: projectId===undefined && adapters.repositoryActivity ? async (repo,ids)=>(await bind(repo)).remote.activity(ids) : undefined,
      origin: adapters.origin,
      observationOrigin: observation,
      progress: adapters.sharedProgress && (async repo=>(await bind(repo)).remote.progress()),
      async installation(project,repo) {
        const id = await orca.storage.get('engine.v1.' + project + '.' + repo.replace('/','.') + '.installation')
        return typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id) ? id : undefined
      },
      async sharesLocalName(project,repo,installation) {
        const {identity}=await bind(repo)
        if (!writablePresence(identity)) return false
        const [saved,choice]=await Promise.all([presenceConsent({project},repo),publicChoice(repo,identity)])
        const grant=effectivePresence(saved,project,repo,identity.nodeId,identity,choice)
        return grant?.installation===installation && (!grant.account || grant.account===identity.account) && !!(grant.name || grant.automatic)
      },
      tracked: async (project,repo) => (await adapters.engine(orca,project,repo).tasks({readOnly:true}))
        .map(task=>({...task,id:taskKey(project,repo,task.id)})),
      async ready(repo) {
        const {remote}=await bind(repo)
        const [{info},tasks]=await Promise.all([remote.inspection(),remote.ready()])
        if (!info.repo.defaultBranchRef) throw new Error('Repository changed')
        return {tasks,base:info.repo.defaultBranchRef.name,
          branchProtection:info.protection.available ? info.protection.value ? 'enabled' : 'disabled' : 'unknown'}
      },
      claims: async repo=>(await bind(repo)).remote.claims(),
      stations: async repo=>(await bind(repo)).remote.stations()
    })
    const repositories=new Set(report.projects.filter(p=>p.stations.length).map(p=>p.repository))
    if (repositories.size) {
      const keys=await orca.storage.keys()
      const own=new Map(await Promise.all([...repositories].map(async repo=>[repo,await localInstallationIds(repo,keys)] as const)))
      for (const row of report.projects) {
        const ids=own.get(row.repository)
        if (ids) row.stations=visibleStationReports(row.stations,row.localInstallation,ids)
      }
    }
    return report
  }
  let lastPanelRead=-Infinity
  function panelWatching() { return Date.now()-lastPanelRead<=6*minute }
  const overviews=new Map<string,ReturnType<typeof overview>>()
  orca.panels.handle('dashboard.overview',input=>{
    lastPanelRead=Date.now()
    const key=JSON.stringify([input?.projectId,input?.refresh===true])
    let flight=overviews.get(key)
    if (!flight) {
      flight=overview(input).finally(()=>overviews.delete(key))
      overviews.set(key,flight)
    }
    return flight
  })
  const collection=adapters.collector?.(orca,{async coordinatorAllows(project,repository) {
    const state=await load()
    const profile=[state,...state.others].find(p=>p.project===project && p.consent===repository)
    return !profile || !['Stopped','Blocked','Paused'].includes(profile.status)
  }})
  let links:ReturnType<typeof readLinkedIssueBinder>|undefined
  let linksExpire=0
  function cachedLinks() {
    if (!links || linksExpire<=Date.now()) {
      links=adapters.readLinks!()
      linksExpire=Date.now()+60_000
    }
    return links
  }
  let lastInventory:ProjectInventory|undefined
  let lastInventoryAt=0
  let inventoryRevision=0
  let inventoryDirty=true
  let readingInventory: Promise<ProjectInventory> | undefined
  function inventory(localOnly=false) {
    const scan=readProjectInventory(orca,hostNames,adapters.readLinks ? cachedLinks : undefined,localOnly)
    if (scan!==readingInventory) {
      inventoryDirty=false
      lastInventoryAt=Date.now()
      readingInventory=scan
      void scan.then(value=>{
        lastInventory=value
        inventoryRevision++
        if (!closed) void firstPr?.observe(value)
      },()=>{inventoryDirty=true})
        .finally(()=>{if (readingInventory===scan) readingInventory=undefined})
    }
    return scan
  }
  const localInventory=()=>inventory(true)
  const canShareAgentInventory=()=>orca.grantedCapabilities.includes('workspace:read') && orca.grantedCapabilities.includes('agent:read')
  orca.panels.handle('dashboard.workspaceProject',({workspaceId})=>readWorkspaceProject(orca,workspaceId))
  const sharedDirectory=adapters.sharedProjectReader?.()
  orca.panels.handle('dashboard.sharedWorkspaces',async ({projectId})=>{
    if (!sharedDirectory || !orca.grantedCapabilities.includes('workspace:read')) return null
    return readSharedWorkspaces(await sharedDirectory(),projectId)
  })
  orca.panels.handle('dashboard.inventory', async input => {
    lastPanelRead=Date.now()
    if (input?.refresh===true) linksExpire=0
    if (!sharedDirectory || !orca.grantedCapabilities.includes('workspace:read')) return inventory()
    const [native,shared]=await Promise.all([inventory(),sharedDirectory(input?.refresh===true)])
    if (!shared.projects.length && !shared.partial) return native
    return {...native,projects:mergePickerProjects(native,shared),
      directoryPartial:!!native.directoryPartial || shared.partial,partial:native.partial || shared.partial}
  })
  orca.panels.handle('dashboard.get', async input => {
    lastPanelRead=Date.now()
    return snapshot(await load(),true,input?.refresh===true)
  })
  orca.panels.handle('dashboard.action', async input => {
    if (input.type !== 'emergencyStop') return serial(() => action(input))
    const selected = activeScope ?? await load()
    if (!selected.project || !selected.consent || (input.projectId && input.projectId !== selected.project) ||
        !['Running','Paused','Blocked'].includes(selected.status)) throw new Error('No matching active coordinator.')
    const scope = stopScope(selected.project,selected.consent)
    cleanupEpoch++
    await interlock.request(scope)
    return serial(() => action(input,scope))
  })
  async function advance(s: State, guard?:()=>Promise<void>) {
    const scope = stopScope(s.project,s.consent)
    // Manual sync checks the panel after resolving the engine, before it can touch this run.
    const manual = guard ? await bound(s) : undefined
    if (guard) {
      if (await interlock.restore(scope)) throw new Error('An emergency stop is pending.')
      await guard()
    }
    activeScope = {project:s.project,consent:s.consent,status:s.status}
    try {
      if (!manual && await interlock.restore(scope)) return action({type:'emergencyStop'},scope)
      const engine = manual ?? await bound(s)
      await engine.tick()
    } catch (error) {
      s.status = 'Blocked'
      await save(s, 'Polling blocked · ' + message(error))
    }
  }
  async function reconcile(s: State, guard?:()=>Promise<void>) {
    const stopped=await advance(s,guard)
    if (stopped) return stopped
    const result = await snapshot(s, false)
    orca.panels.post('dashboard.changed', result)
    return result
  }
  orca.panels.handle('dashboard.tick', () => serial(async () => {
    const state = await load()
    if (state.status !== 'Running') throw new Error('Sync requires a running scheduler.')
    return reconcile(state)
  }))
  async function stationSample(profile:Profile,consent:PresenceConsent,readInventory=localInventory):Promise<Station> {
    const prefix='engine.v1.'+profile.project+'.'+consent.repository.replace('/','.')
    const id=await orca.storage.get(prefix+'.installation')
    if (typeof id!=='string' || (consent.installation && consent.installation!==id)) throw new Error('Presence installation changed')
    const run=profile.consent===consent.repository ? await orca.storage.get(prefix+'.run') as unknown as PipelineRun|null : null
    if (run && (run.config.projectId!==profile.project || run.config.repository!==consent.repository)) throw new Error('Run changed')
    const assigned=run?.tasks.filter(t=>{
      if (!t.assignment) return false
      const terminal=t.assignment.role==='author' ? t.author : t.reviewer
      return t.phase==='working' || t.phase==='reviewing' ||
        (t.phase==='blocked' && !t.completedTerminals?.some(e=>e.id===terminal))
    }).length ?? 0
    const local=consent.shareBranches && canShareAgentInventory() ? await readInventory() : undefined
    const canonical=local ? local.localStation?.name : consent.name || consent.automatic ? await localName() : undefined
    const name=consent.automatic || canonical===consent.name ? canonical : undefined
    const sample:Station={id,at:Date.now(),assigned,...(name ? {name} : {})}
    if (name && consent.shareBranches) {
      // A partial observation can inform the dashboard, but cannot clear a peer's branch for deletion.
      sample.branches=[]
      if (!local) return {...sample,branchesPartial:true}
      const branches:NonNullable<Station['branches']>=[]
      const observed=projectPresenceInventory(local,profile.project)
      let complete=observed.complete
      for (const session of observed.sessions) {
        const linked=session.linkedIssue
        const issue=linked?.repository.toLowerCase()===consent.repository.toLowerCase() ? linked.number : undefined
        const forecast=issue && session.state==='working' ? freshForecast(session.forecast,Date.now()) : undefined
        const row={branch:session.branch,provider:session.provider,agentKey:session.agentKey,...(issue ? {issue} : {}),
          ...(session.state==='working' && session.dispatchedTask && {dispatchedTask:true as const}),
          ...(forecast ? {forecast} : issue && session.state==='working' && session.forecastUnavailable ? {unavailable:session.forecastUnavailable} : {}),
          ...(session.state!=='working' ? {state:session.state} : {})}
        if (!row.agentKey || !validPresenceBranch(row)) {
          complete=false
          continue
        }
        if (branches.length<maxPresenceAgents) branches.push(row)
        else complete=false
      }
      sample.at=Date.now()
      sample.branches=branches
      const project=local.projects.find(p=>p.id===profile.project && p.kind==='git' && p.local && !p.hidden)
      const count=project?.localWorking
      if (count!==undefined && Number.isSafeInteger(count) && count>=branches.filter(b=>!b.state).length)
        sample.workingAgents=count
      if (!complete) sample.branchesPartial=true
    }
    return sample
  }
  function changedPresence(entry:PresenceEntry,sample:Station) {
    const previous=entry.lastPublished
    return !entry.publishFailures && previous && sample.id===previous.id &&
      Date.now()-previous.at>=presenceChangeInterval && presenceActivity(previous)!==presenceActivity(sample)
  }
  async function refreshPresence(profile:Profile,repo:string,entry:PresenceEntry,consent?:PresenceConsent,discovered?:PresenceIdentity,
    readInventory=localInventory,binding?:Binding,prepared?:Station) {
    const {presence}=adapters
    if (!presence || !adapters.presenceIdentity) return
    // A snapshot can race the publisher. Recheck its own deadline after the in-flight read or write.
    while (entry.pending) await entry.pending
    if (closed || Date.now()<(consent ? entry.publishAt : entry.readAt) && !(prepared && changedPresence(entry,prepared))) return false
    entry.pending=(async ()=>{
      let verified=false
      try {
        if (await selected(profile,true)!==repo) throw new Error('Presence checkout changed')
        if (!consent) binding ??= await bindObservation(repo)
        const identity=binding?.identity ?? discovered ?? await adapters.presenceIdentity!(repo)
        if (!identity.nodeId || identity.nodeId.length>256 || !identity.account) throw new Error('Missing presence identity')
        if (entry.identity?.nodeId!==identity.nodeId || entry.identity.account!==identity.account) entry.observation=undefined
        entry.identity=identity
        verified=true
        if (consent && (consent.nodeId!==identity.nodeId || (consent.account && consent.account!==identity.account)))
          throw new Error('Presence repository or account changed')
        const choice=consent && await publicChoice(repo,identity)
        const allowPublic=identity.visibility==='PUBLIC' && !!publicApproval(choice,profile.project,repo,identity) && consent?.account===identity.account
        if (consent && (!writablePresence(identity) || choice===false || identity.visibility==='PUBLIC' && !allowPublic))
          throw new Error('Workstation sharing requires a writable repository and current consent')
        const sample=consent ? prepared ?? await stationSample(profile,consent,readInventory) : undefined
        if (await selected(profile,true)!==repo) throw new Error('Presence checkout changed')
        if (closed) return
        if (binding) {
          entry.stationHead=binding.identity.stations
          const observed=await binding.remote.stations()
          if (!await stillCurrent(repo,binding,'stations')) throw new Error('Presence repository or account changed')
          entry.scope=binding.scope.id
          entry.observation=observed
        } else {
          const observedAt=Date.now()
          const rows=await presence(identity.nodeId,sample,identity.account,consent ? {repository:repo,allowPublic,
            async checkCheckout() {
              if (closed || await selected(profile,true)!==repo) throw new Error('Presence checkout changed')
            }} : undefined)
          entry.observation={observedAt,rows}
          entry.scope=scopes.get(repo)?.id
          scopes.get(repo)?.sources?.invalidateStations()
        }
        entry.readFailures=0
        entry.readAt=Date.now()+(entry.observation.rows.some(s=>s.assigned || s.branches?.length) ? minute : 5*minute)
        if (sample) {
          entry.publishFailures=0
          entry.lastPublished=entry.observation.rows.find(row=>row.id===sample.id) ?? sample
          entry.publishAt=entry.lastPublished.at+presenceInterval
        }
      } catch {
        if (!verified) entry.identity=undefined
        const failures=consent ? ++entry.publishFailures : ++entry.readFailures
        const retryAt=Date.now()+Math.min(30*60_000,60_000*2**Math.min(5,failures-1))
        if (consent) {
          entry.publishAt=retryAt
          entry.readAt=0 // A refused publication can still read the team.
        } else {
          // Keep the last successful membership (including an empty team) only in its verified viewer scope.
          if (!verified || !binding || entry.scope!==binding.scope.id || scopes.get(repo)?.id!==binding.scope.id)
            entry.observation=undefined
          entry.readAt=retryAt
        }
      }
    })().finally(()=>{entry.pending=undefined})
    await entry.pending
    return true
  }
  // At most two new or negatively cached projects spend discovery calls per tick.
  // Established publishers have independent deadlines so large directories cannot starve them.
  const candidates=new Map<string,{next:number;repo?:string;publishing?:boolean;branches?:boolean;observed?:number}>()
  // Status events only invalidate the local snapshot. The scheduled pass checks each
  // repository independently, and can recover when an event has no workspace mapping.
  const agentStatus=orca.events?.on('agent.status.changed',({workspaceListId,workspaceId})=>{
    if (closed) return
    const session=lastInventory?.nativeSessions?.find(row=>row.workspaceId===(workspaceListId ?? workspaceId))
    if (!session || session.local!==false && (firstPr || candidates.get(session.projectId)?.branches!==false)) inventoryDirty=true
  })
  async function heartbeat(state:State) {
    if (!adapters.presence || !adapters.presenceIdentity) return
    const visible=await projects(orca)
    const ids=new Set(visible.map(p=>p.id))
    for (const id of candidates.keys()) if (!ids.has(id)) candidates.delete(id)
    const profiles=new Map([state,...state.others].map(p=>[p.project,p]))
    let selectedUpdated=false
    let discoveryBudget=2
    let sampleInventory:Promise<ProjectInventory>|undefined
    const readInventory=()=>sampleInventory ??= readingInventory ?? localInventory()
    const branchPublishers=visible.filter(project=>candidates.get(project.id)?.branches)
    const workingProjects=new Set(lastInventory?.nativeSessions?.filter(row=>row.local && row.state==='working').map(row=>row.projectId))
    const active=branchPublishers.some(project=>workingProjects.has(project.id))
    const age=Date.now()-lastInventoryAt
    // Working turns need continuous observations for forecast history; an idle station
    // samples only on its heartbeat or after coalescing status hints for a change interval.
    if (canShareAgentInventory() && branchPublishers.length && (active && age>=45_000 || inventoryDirty && age>=presenceChangeInterval))
      await readInventory()
    const observed=lastInventory
    const observedRevision=inventoryRevision
    visible.sort((a,b)=>(candidates.get(a.id)?.next ?? 0)-(candidates.get(b.id)?.next ?? 0))
    for (const project of visible) {
      if (closed || project.id.length>512) continue
      const profile=profiles.get(project.id) ?? freshProfile(project.id)
      const candidate=candidates.get(project.id) ?? {next:0}
      const previous=candidate.repo ? presenceEntry(project.id,candidate.repo) : undefined
      const mayChange=candidate.branches && candidate.publishing && !previous?.publishFailures && previous?.lastPublished &&
        Date.now()-previous.lastPublished.at>=presenceChangeInterval
      if ((!mayChange && Date.now()<candidate.next) || (!candidate.publishing && discoveryBudget<=0)) continue
      if (!candidate.publishing) discoveryBudget--
      candidates.set(project.id,candidate)
      await serial(async ()=>{
        if (closed) return
        let prepared:Station|undefined
        let preparedConsent:PresenceConsent|undefined
        if (Date.now()<candidate.next && previous && candidate.repo) {
          const repo=candidate.repo
          if (!observed || observedRevision===candidate.observed) return
          candidate.observed=observedRevision
          try {
            const saved=await presenceConsent(profile,repo)
            if (!saved?.shareBranches || saved.repository!==repo) return
            prepared=await stationSample(profile,saved,()=>Promise.resolve(observed))
            preparedConsent=saved
          } catch { return }
          if (!changedPresence(previous,prepared)) return
        }
        candidate.next=Date.now()+presenceInterval
        candidate.publishing=false
        candidate.branches=false
        try {
          const repo=await selected(profile,true)
          candidate.repo=repo
          const entry=presenceEntry(project.id,repo)
          const saved=await presenceConsent(profile,repo)
          if (saved===null) return
          if (saved && saved.repository!==repo) return
          if (saved && Date.now()<entry.publishAt && (!prepared || entry!==previous || !changedPresence(entry,prepared))) {
            candidate.publishing=true
            candidate.branches=saved.shareBranches
            candidate.next=entry.publishAt
            return
          }
          if (!entry.identity && entry.readFailures && Date.now()<entry.readAt) return
          const identity=await budget.run(()=>adapters.presenceIdentity!(repo))
          if (!identity.nodeId || !identity.account) return
          if (entry.identity?.account!==identity.account || entry.identity.nodeId!==identity.nodeId) entry.observation=undefined
          entry.identity=identity
          if (project.id===state.project) selectedUpdated=true
          if (!writablePresence(identity)) return
          const key=decisionKey(repo,identity)
          const choice=await orca.storage.get(key)
          const isPublic=identity.visibility==='PUBLIC'
          let consent=isPublic ? publicApproval(choice,project.id,repo,identity) : saved
          if (choice===false || isPublic && !consent) return
          if (consent && (consent.nodeId!==identity.nodeId || consent.account && consent.account!==identity.account)) return
          if (!consent || consent.automatic) {
            const owner=await orca.storage.get(key+'.owner')
            if (typeof owner==='string' && owner!==project.id && ids.has(owner)) return
            if (owner!==project.id) await orca.storage.set(key+'.owner',project.id)
          }
          if (!consent) {
            const installation=await stationInstallation(project.id,repo)
            consent={repository:repo,nodeId:identity.nodeId,account:identity.account,installation,automatic:true,shareBranches:true}
            await orca.storage.set(presenceKey(project.id),consent)
          } else if (!consent.account) {
            const installation=await stationInstallation(project.id,repo)
            if (consent.installation && consent.installation!==installation) return
            consent={...consent,installation,account:identity.account}
            await orca.storage.set(presenceKey(project.id),consent)
          }
          if (prepared && (entry!==previous || consent.installation!==preparedConsent?.installation ||
              consent.name!==preparedConsent?.name || consent.automatic!==preparedConsent?.automatic ||
              consent.shareBranches!==preparedConsent?.shareBranches)) prepared=undefined
          await refreshPresence(profile,repo,entry,consent,identity,readInventory,undefined,prepared)
          candidate.branches=consent.shareBranches
          candidate.publishing=true
          candidate.next=entry.publishAt
        } catch { /* Missing checkouts and inaccessible origins retry after the discovery interval. */ }
      })
    }
    if (closed) return
    if (!panelWatching()) return
    const latest=await load()
    if (latest.project) {
      const repo=candidates.get(latest.project)?.repo
      const entry=repo ? presenceEntry(latest.project,repo) : undefined
      const nextRead=entry?.readAt
      const read=repo && entry && nextRead!==undefined && Date.now()>=nextRead && await refreshPresence(latest,repo,entry)
      if (!closed && (read || (selectedUpdated && latest.project===state.project))) orca.panels.post('dashboard.changed',await snapshot(await load(),false))
    }
  }
  async function poll() {
    if (closed || pendingPoll) return
    pendingPoll = true
    try {
      const state=await serial(async () => {
        const state = await load()
        if (closed) return
        const scope = stopScope(state.project,state.consent)
        if (state.project && state.consent && await interlock.restore(scope)) {
          await action({type:'emergencyStop'},scope)
        } else if (state.status === 'Running') {
          if (panelWatching()) await reconcile(state)
          else await advance(state)
        } else if (state.status==='Idle' && state.consent && Date.now()>=retryCleanupAfter) {
          retryCleanupAfter=Date.now()+5*60_000
          await (await bound(state)).retryMergedCleanup()
        }
        return state
      }).catch(error=>{
        orca.log(message(error))
        return load()
      })
      if (!closed && firstPr && canShareAgentInventory() && !readingInventory &&
          (Date.now()-lastInventoryAt>=minute || inventoryDirty && Date.now()-lastInventoryAt>=30_000))
        await localInventory().catch(()=>undefined)
      if (state && !closed) await heartbeat(state)
    } finally { pendingPoll = false }
  }
  orca.panels.handle('dashboard.cleanupHistory',async()=>collection?.lastResults() ?? [])
  const timer = setInterval(() => {
    const epoch=cleanupEpoch
    void collection?.poll(()=>closed || epoch!==cleanupEpoch)
      .catch(()=>orca.log('Branch cleanup will retry.'))
    void poll().catch(error => orca.log(message(error)))
    // Only a visible panel answers. No workspace enumeration is needed to wake one.
    if (!closed) orca.panels.post('dashboard.inventoryWake',null)
  }, 30_000)
  return { poll, async discoverySettled() { await cache?.pending; await Promise.all([...reports.values()].map(entry=>entry.pending)); await tail; await firstPr?.settled() }, async close() { closed = true; clearInterval(timer); agentStatus?.dispose(); await collection?.close(); await firstPr?.settled(); await Promise.all([...reports.values()].map(entry=>entry.pending)); await tail } }
}

let current: ReturnType<typeof register> | undefined
export default function activate(orca: OrcaWorkerApi) { current = register(orca) }
export async function deactivate() { await current?.close() }
