import { addPickerFolders } from './project-folders'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { display, displayBranch } from './worker-observability'
import type { OrcaWorkerApi } from 'orca/worker'
import type { HostResult } from 'orca/host'

import type { NativeSession, ProjectInventory } from './protocol'
import { NativeTurnHistory, nativeObservation, type NativeObservation } from './native-forecast'
import type { LinkedIssueBinder } from './linked-issue-progress'

const sessionLimit = 160
const priority = {working: 0, blocked: 1, waiting: 2, done: 3}

type Directory = HostResult<'project.list'>
type NativeProject = Directory['projects'][number]
type Project = ProjectInventory['projects'][number]
const runtimeCheckouts = new WeakMap<Project,{host:string; path:string}>()
const knownRegistrations = new WeakMap<OrcaWorkerApi,Map<string,string|null>>()

function knownHost(host:string|null) {
  if (host==='local') return host
  if (!host || host==='runtime:unresolved-owner' || !/^(ssh|runtime):[^|\s]+$/.test(host)) return null
  try { decodeURIComponent(host); return host } catch { return null }
}

// The dashboard addresses native actions by raw project ID. Orca can return
// that ID on multiple hosts. A paired picker ID also has its own namespace.
export async function readNativeDirectory(orca:OrcaWorkerApi) {
  const directory=await orca.host.call('project.list')
  let known=knownRegistrations.get(orca)
  if (!known) knownRegistrations.set(orca,known=new Map())
  const distinct=new Map<string,NativeProject>()
  for (const row of directory.projects) {
    const key=JSON.stringify([row.id,row.hostId,row.kind,row.path])
    const previous=known.get(row.id)
    // An old action or selection may still carry this raw ID after a host vanishes.
    known.set(row.id,previous===undefined || previous===key ? key : null)
    if (distinct.has(key) && (!knownHost(row.hostId) || !row.path)) {
      known.set(row.id,null)
      distinct.set(randomUUID(),row)
    } else if (!distinct.has(key) || row.hidden) distinct.set(key,row)
  }
  const projects:NativeProject[]=[]
  const readOnly:{row:NativeProject; id:string}[]=[]
  for (const [key,row] of distinct) {
    if (known.get(row.id)===null || row.id.startsWith('paired:') || row.id.startsWith('native:')) {
      const suffix=knownHost(row.hostId) && row.path ? createHash('sha256').update(key).digest('hex') : randomUUID()
      readOnly.push({row,id:'native:'+suffix})
    } else projects.push(row)
  }
  return {projects,readOnly,truncated:directory.truncated}
}

export function nativeRuntimeCheckout(project:Project) { return runtimeCheckouts.get(project) }

function label(value: string | null | undefined, width: number) {
  // Drop path-bearing labels in full: native paths may contain spaces.
  const clean = display(value || '', 4096).trim()
  return /(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'=(])(?:~?\/|\\))/i.test(clean) ? '' : clean.slice(0, width)
}

function workspaceOwners(rows: {id:string; projectId?:string|null}[]) {
  const owners=new Map<string,string|null>()
  for (const row of rows) {
    const owner=row.projectId ?? null
    if (!owners.has(row.id)) owners.set(row.id,owner)
    else if (owners.get(row.id)!==owner) owners.set(row.id,null)
  }
  return owners
}

// Only the worker can list workspaces. Some panel events omit a path-based
// workspace ID, so resolve those using the worker's current context.
export async function readWorkspaceProject(orca:OrcaWorkerApi, workspaceId?:string):Promise<string|null> {
  const id=workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
  if (!id) return null
  const {workspaces,truncated}=await orca.host.call('workspace.list')
  const owners=workspaceOwners(workspaces)
  if (!owners.has(id) && truncated) throw new Error('Active workspace lookup is incomplete.')
  const owner=owners.get(id)
  if (!owner) return null
  const directory=await readNativeDirectory(orca)
  if (directory.projects.some(p=>p.id===owner)) return owner
  const matches=directory.readOnly.filter(({row})=>row.id===owner)
  if (matches.length) {
    const match=matches[0]
    return matches.length===1 && !directory.truncated && knownHost(match.row.hostId) && match.row.path ? match.id : null
  }
  if (directory.truncated) throw new Error('Active project lookup is incomplete.')
  return null
}

const histories = new WeakMap<OrcaWorkerApi, NativeTurnHistory>()
const activeReads = new WeakMap<OrcaWorkerApi, {full?:Promise<ProjectInventory>; local?:Promise<ProjectInventory>}>()
const localCoverage = new WeakMap<ProjectInventory, Set<string>>()
const firstPrCheckouts = new WeakMap<ProjectInventory, FirstPrCheckouts>()
type FirstPrCheckouts = {projects: {id:string; path:string}[]; working: {projectId:string; path:string; branch:string; at:number}[]}
export function firstPrInventory(inventory:ProjectInventory) { return firstPrCheckouts.get(inventory) }

const pullRepositories = new WeakMap<NativeSession,string>()

export function linkedPullRepository(session:NativeSession) { return pullRepositories.get(session) }

export function projectPresenceInventory(inventory: ProjectInventory, projectId: string) {
  let complete = localCoverage.get(inventory)?.has(projectId) === true
  const agents = new Map<string, NativeSession>()
  for (const row of inventory.nativeSessions ?? []) {
    if (row.projectId !== projectId || row.local !== true || row.state === 'done') continue
    const identity = row.agentKey
    if (!identity) { complete = false; continue }
    const prior = agents.get(identity)
    if (!prior) agents.set(identity, row)
    else if (prior.branch !== row.branch || prior.state !== row.state) complete = false
  }
  return {complete, sessions: [...agents.values()]}
}

export function readProjectInventory(orca: OrcaWorkerApi, readHosts?:()=>Promise<ReadonlyMap<string,string>|undefined>,
  readLinks?:()=>Promise<LinkedIssueBinder>, localOnly=false): Promise<ProjectInventory> {
  const pending = activeReads.get(orca) ?? {}
  if (pending.full) return pending.full
  if (localOnly && pending.local) return pending.local
  let history = histories.get(orca)
  if (!history && orca.storage) {
    history = new NativeTurnHistory(orca.storage)
    histories.set(orca, history)
  }
  const slot=localOnly ? 'local' : 'full'
  const scan=(pending.local ?? Promise.resolve()).catch(()=>undefined)
    .then(()=>scanInventory(orca, history, readHosts, readLinks, localOnly)).finally(()=>{
      delete pending[slot]
      if (!pending.full && !pending.local) activeReads.delete(orca)
    })
  pending[slot]=scan
  activeReads.set(orca,pending)
  return scan
}

async function scanInventory(orca: OrcaWorkerApi, history?: NativeTurnHistory, readHosts?:()=>Promise<ReadonlyMap<string,string>|undefined>,
  readLinks?:()=>Promise<LinkedIssueBinder>, localOnly=false): Promise<ProjectInventory> {
  const [directory, listing, hostNames, bindIssue] = await Promise.all([
    readNativeDirectory(orca).catch(() => null),
    orca.host.call('workspace.list').catch(() => null),
    readHosts?.().catch(()=>undefined),
    readLinks?.().catch(()=>undefined)
  ])
  const localName=hostNames?.get('local')
  const localStation=localName ? {name:localName,at:Date.now()} : undefined
  const nativeSessions: NativeSession[] = []
  if (!directory || !listing) await history?.observe([])
  if (!directory) return {projects: [], partial: true, directoryPartial: true, nativeSessions, nativeSessionsPartial: true}

  const incomplete = !listing || listing.truncated
  const entries=[...directory.projects.map(row=>({row,id:row.id})),...directory.readOnly]
  const projects:Project[]=[]
  const hosts=new Map<Project,string|null>()
  const byId=new Map<string,Project|null>()
  for (const {row,id} of entries) {
    const {name,kind,hostId,hidden,path}=row
    const project:Project={id,name,kind,local:hostId==='local',hidden:hidden===true,
      workspaces:incomplete ? null : 0,working:incomplete ? null : 0,waiting:incomplete ? null : 0,partial:incomplete}
    const server=hostId && !project.local && knownHost(hostId) && hostNames?.get(hostId)
    if (server) project.pickerServer=server
    if (id!==row.id) project.readOnly=true
    projects.push(project)
    hosts.set(project,knownHost(hostId))
    byId.set(row.id,byId.has(row.id) ? null : project)
    if (hostId?.startsWith('runtime:') && hostId!=='runtime:unresolved-owner') {
      runtimeCheckouts.set(project,{host:hostId,path})
    }
  }
  await addPickerFolders(entries.map(({row:{path,hostId}},i)=>({project:projects[i],path,host:knownHost(hostId),onThisMachine:hostId==='local'})))
  const directoryPartial = directory.truncated || !!listing?.workspaces.some(
    workspace => !!workspace.projectId && !byId.get(workspace.projectId)
  )
  if (!listing) return {projects, ...(localStation ? {localStation} : {}), partial: true, directoryPartial, nativeSessions, nativeSessionsPartial: true}

  let partial = directory.truncated || incomplete
  for (const [i,{row}] of entries.entries()) {
    if (byId.get(row.id)===null) {
      const project=projects[i]
      project.working=project.waiting=project.workspaces=null
      project.partial=partial=true
    }
  }
  const jobs: {project: ProjectInventory['projects'][number]; workspaceId: string; workspaceName: string;
    branch?: string; local: boolean | null; forecastEligible: boolean; checkoutPath?:string; linkedIssue?: NativeSession['linkedIssue'];
    readPull?:()=>Promise<NativeSession['linkedIssue']>}[] = []
  const owners = workspaceOwners(listing.workspaces)
  const workspaceIds = new Set<string>()
  const labels=new Map<Project,string[]>()
  const duplicateWorkspaces = new Set<string>()
  const uncertain=new Set<string>()
  let nativeSessionsPartial = false
  const observations = new WeakMap<NativeSession, NativeObservation>()
  const workingCheckouts=new Map<string,FirstPrCheckouts['working'][number]>()
  for (const workspace of listing.workspaces) {
    // Orca emits standalone folderWorkspace.list rows as folder:<id>, with both project fields null.
    // Folder projects use worktree workspace IDs and have a projectId like Git projects.
    if (workspace.kind === 'folder' && workspace.id.startsWith('folder:') &&
        workspace.projectId === null && workspace.project === null) continue
    const project = workspace.projectId && byId.get(workspace.projectId)
    if (!project) {
      partial = true
      continue
    }
    if (owners.get(workspace.id)!==workspace.projectId) {
      // agents.list takes only the workspace ID, so its reply cannot identify the owning project.
      project.workspaces = project.working = project.waiting = null
      project.partial = partial = true
      uncertain.add(project.id)
      continue
    }
    if (workspaceIds.has(workspace.id)) {
      duplicateWorkspaces.add(workspace.id)
      continue
    }
    workspaceIds.add(workspace.id)
    if (project.workspaces !== null) project.workspaces++
    const forecastEligible=project.local && !project.readOnly && project.kind==='git' && !project.hidden &&
      workspace.hostId==='local' && workspace.kind==='worktree'
    if (localOnly && !forecastEligible) {
      if (project.local && project.kind==='git' && !project.hidden &&
          (!workspace.hostId || workspace.hostId==='local')) uncertain.add(project.id)
      continue
    }
    const {branch}=workspace.kind==='worktree' ? displayBranch(workspace.branch) : {}
    // A terminal can close between workspace.list and agents.list. Keep the
    // independently observed checkout even when agent counts become unknown.
    if (!localOnly && !project.hidden && !project.readOnly && workspace.hostId && hosts.get(project)===workspace.hostId) {
      const text=branch || label(workspace.name,120)
      const names=labels.get(project) ?? []
      if (text && names.length<4 && !names.includes(text)) {
        names.push(text)
        labels.set(project,names)
      }
    }
    jobs.push({project, workspaceId: workspace.id, workspaceName: label(workspace.name, 120) || 'Workspace', branch,
      forecastEligible, ...(forecastEligible && branch && (workspace.branch===branch || workspace.branch==='refs/heads/'+branch) ? {checkoutPath:workspace.path} : {}),
      readPull: forecastEligible && branch && !listing.truncated && !directory.truncated && bindIssue?.pull
        ? ()=>bindIssue.pull!(workspace,branch) : undefined,
      linkedIssue: listing.truncated ? undefined : bindIssue?.(workspace), local: workspace.hostId ? workspace.hostId === 'local' : null})
  }

  // Keep the local count before the bounded native-session projection. A paired host
  // may report the same agents through repository presence.
  const localCounts=new Map<string,Set<string>>()
  const omitted=new Set<string>()
  function trimSessions(length: number) {
    for (const row of nativeSessions.slice(length)) {
      if (row.local === true && row.state !== 'done') omitted.add(row.projectId)
    }
    nativeSessions.length = length
    nativeSessionsPartial = true
  }
  // Keep at most eight host requests in flight, including when one workspace is slow.
  let next = 0
  async function countAgents() {
    while (next < jobs.length) {
      const {project, workspaceId, workspaceName, branch, local, forecastEligible, checkoutPath, linkedIssue, readPull} = jobs[next++]
      if (local===null) uncertain.add(project.id)
      try {
        const result = await orca.host.call('agents.list', {workspaceId})
        const observedAt = Date.now()
        const truncated = 'truncated' in result && result.truncated === true
        const identifiedTerminals = new Set(result.agents.flatMap(agent =>
          agent.sessionId && agent.terminalId ? [agent.terminalId] : []))
        const terminals = new Set<string>()
        const sessions = new Set<string>()
        const candidates: {sessionId: string; observation: NativeObservation}[] = []
        const repeatedSessions = new Set<string>()
        const repeatedTerminals = new Set<string>()
        const identities = new Map<string, NativeSession['state']>()
        const anonymous = new Map<string|null, number>()
        let working = 0
        let waiting = 0
        let active: NativeSession | undefined
        const activeRows:NativeSession[]=[]
        for (const agent of result.agents) {
          const duplicateTerminal = agent.terminalId && terminals.has(agent.terminalId) ? agent.terminalId : null
          const duplicateSession = agent.sessionId && sessions.has(agent.sessionId) ? agent.sessionId : null
          if (duplicateTerminal) repeatedTerminals.add(duplicateTerminal)
          if (duplicateSession) repeatedSessions.add(duplicateSession)
          if (agent.terminalId) terminals.add(agent.terminalId)
          if (agent.sessionId) sessions.add(agent.sessionId)
          let identity: string
          if (agent.sessionId) identity = JSON.stringify(['session', agent.sessionId])
          else if (agent.terminalId) {
            if (identifiedTerminals.has(agent.terminalId)) continue
            identity = JSON.stringify(['terminal', agent.terminalId])
          } else {
            // Orca supplies no durable handle for these rows. Keep separate slots per provider
            // while excluding titles, prompts and turn timestamps from the key.
            const slot = anonymous.get(agent.agent) ?? 0
            anonymous.set(agent.agent, slot + 1)
            identity = JSON.stringify(['anonymous', workspaceId, agent.agent, slot])
          }
          const prior=identities.get(identity)
          if (prior) {
            if (local && prior!==agent.state) uncertain.add(project.id)
            continue
          }
          identities.set(identity,agent.state)
          if (agent.state === 'working') {
            working++
            if (local) {
              const count=localCounts.get(project.id) ?? new Set<string>()
              count.add(identity)
              localCounts.set(project.id,count)
            }
          }
          else if (agent.state === 'waiting' || agent.state === 'blocked') waiting++
          else if (agent.state !== 'done') throw new Error('Unknown agent state')
          const row: NativeSession = {
            projectId: project.id, workspaceId, workspaceName, local, ...(branch ? {branch} : {}),
            agentKey: createHash('sha256').update(JSON.stringify([project.id, identity])).digest('hex').slice(0,32),
            title: label(agent.task?.title, 120) || label(agent.title, 120) || null,
            ...(agent.task && {dispatchedTask:true as const}),
            provider: label(agent.agent, 80) || 'Unknown', state: agent.state, terminalId: agent.terminalId || null
          }
          nativeSessions.push(row)
          if (row.state !== 'done') {
            active = row
            if (readPull) activeRows.push(row)
          }
          if (history && forecastEligible && agent.sessionId && !truncated && !duplicateWorkspaces.has(workspaceId)) {
            const observation = nativeObservation(row, agent.sessionId, agent.agent, agent.stateStartedAt, observedAt)
            if (observation) candidates.push({sessionId: agent.sessionId, observation})
          }
        }
        if (truncated) throw new Error('Incomplete agent list')
        if (working && checkoutPath && branch)
          workingCheckouts.set(workspaceId,{projectId:project.id,path:checkoutPath,branch,at:observedAt})
        if (linkedIssue && active && working + waiting === 1 && !duplicateWorkspaces.has(workspaceId) &&
            !repeatedSessions.size && !repeatedTerminals.size) active.linkedIssue = linkedIssue
        if (readPull && activeRows.length && !duplicateWorkspaces.has(workspaceId) && !repeatedSessions.size && !repeatedTerminals.size) {
          const selection=await readPull().catch(()=>undefined)
          if (selection) for (const row of activeRows) {
            row.linkedPR=selection.number
            pullRepositories.set(row,selection.repository)
          }
        }
        for (const {sessionId, observation} of candidates) {
          const {row} = observation
          if (!repeatedSessions.has(sessionId) && !(row.terminalId && repeatedTerminals.has(row.terminalId))) {
            observations.set(row, observation)
          }
        }
        if (project.working !== null && project.waiting !== null) {
          project.working += working
          project.waiting += waiting
        }
      } catch {
        if (local!==false) uncertain.add(project.id)
        project.working = project.waiting = null
        project.partial = partial = true
      } finally {
        nativeSessions.sort((a, b) => priority[a.state] - priority[b.state] ||
          a.workspaceId.localeCompare(b.workspaceId) || (a.terminalId || '').localeCompare(b.terminalId || '') ||
          (a.agentKey ?? '').localeCompare(b.agentKey ?? ''))
        if (nativeSessions.length > sessionLimit) trimSessions(sessionLimit)
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(8, jobs.length)}, countAgents))
  for (const p of projects) if (p.local && !p.readOnly && !incomplete && !uncertain.has(p.id)) p.localWorking=localCounts.get(p.id)?.size ?? 0
  await history?.observe(nativeSessions.flatMap(row => observations.get(row) ?? []))
  let bytes = Buffer.byteLength(JSON.stringify({projects, partial, directoryPartial})) + 128
  for (const [index, session] of nativeSessions.entries()) {
    bytes += Buffer.byteLength(JSON.stringify(session)) + 1
    if (bytes > 160 * 1024) {
      trimSessions(index)
      break
    }
  }
  // Spend only leftover transport space so workspace previews never displace sessions.
  for (const [project,names] of labels) {
    const cost=Buffer.byteLength(JSON.stringify({workspaceLabels:names}))
    if (bytes+cost>160*1024) continue
    bytes+=cost
    project.workspaceLabels=names
  }
  const result = {projects, ...(localStation ? {localStation} : {}), partial, directoryPartial, nativeSessions, nativeSessionsPartial: partial || nativeSessionsPartial}
  if (!incomplete && !directoryPartial) {
    localCoverage.set(result, new Set(projects.filter(p => p.local && !p.readOnly && !uncertain.has(p.id) && !omitted.has(p.id)).map(p => p.id)))
    firstPrCheckouts.set(result,{
      projects:entries.filter(({row,id})=>row.id===id && row.hostId==='local' && !row.hidden && row.kind==='git')
        .map(({row})=>({id:row.id,path:row.path})),
      working:[...workingCheckouts].filter(([id,row])=>!duplicateWorkspaces.has(id) && !uncertain.has(row.projectId)).map(([,row])=>row)
    })
  }
  return result
}
