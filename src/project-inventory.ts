import { Buffer } from 'node:buffer'
import { display, displayBranch } from './worker-observability'
import type { OrcaWorkerApi } from 'orca/worker'

import type { NativeSession, ProjectInventory } from './protocol'
import { NativeTurnHistory, nativeObservation, type NativeObservation } from './native-forecast'
import type { LinkedIssueBinder } from './linked-issue-progress'

const sessionLimit = 160
const priority = {working: 0, blocked: 1, waiting: 2, done: 3}

function label(value: string | null | undefined, width: number) {
  // Drop path-bearing labels in full: native paths may contain spaces.
  const clean = display(value || '', 4096).trim()
  return /(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'=(])(?:~?\/|\\))/i.test(clean) ? '' : clean.slice(0, width)
}

// Only the worker can list workspaces. Some panel events omit a path-based
// workspace ID, so resolve those using the worker's current context.
export async function readWorkspaceProject(orca:OrcaWorkerApi, workspaceId?:string):Promise<string|null> {
  const id=workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
  if (!id) return null
  const {workspaces,truncated}=await orca.host.call('workspace.list')
  const matches=workspaces.filter(workspace=>workspace.id===id)
  if (!matches.length && truncated) throw new Error('Active workspace lookup is incomplete.')
  return matches.length===1 ? matches[0].projectId ?? null : null
}

const histories = new WeakMap<OrcaWorkerApi, NativeTurnHistory>()
const activeReads = new WeakMap<OrcaWorkerApi, Promise<ProjectInventory>>()
export function readProjectInventory(orca: OrcaWorkerApi, readName?:()=>Promise<string|undefined>,
  readLinks?:()=>Promise<LinkedIssueBinder>): Promise<ProjectInventory> {
  const pending = activeReads.get(orca)
  if (pending) return pending
  let history = histories.get(orca)
  if (!history && orca.storage) {
    history = new NativeTurnHistory(orca.storage)
    histories.set(orca, history)
  }
  const scan = scanInventory(orca, history, readName, readLinks).finally(() => activeReads.delete(orca))
  activeReads.set(orca, scan)
  return scan
}

async function scanInventory(orca: OrcaWorkerApi, history?: NativeTurnHistory, readName?:()=>Promise<string|undefined>,
  readLinks?:()=>Promise<LinkedIssueBinder>): Promise<ProjectInventory> {
  const [directory, listing, localStation, bindIssue] = await Promise.all([
    orca.host.call('project.list').catch(() => null),
    orca.host.call('workspace.list').catch(() => null),
    readName?.().then(name=>name ? {name,at:Date.now()} : undefined).catch(()=>undefined),
    readLinks?.().catch(()=>undefined)
  ])
  const nativeSessions: NativeSession[] = []
  if (!directory || !listing) await history?.observe([])
  if (!directory) return {projects: [], partial: true, directoryPartial: true, nativeSessions, nativeSessionsPartial: true}

  const incomplete = !listing || listing.truncated
  const projects: ProjectInventory['projects'] = directory.projects.map(({id, name, kind, hostId, hidden}) => ({
    id, name, kind, local: hostId === 'local', hidden: hidden === true,
    workspaces: incomplete ? null : 0, working: incomplete ? null : 0, waiting: incomplete ? null : 0,
    partial: incomplete
  }))
  const byId = new Map(projects.map(project => [project.id, project]))
  const directoryPartial = directory.truncated || !!listing?.workspaces.some(
    workspace => !!workspace.projectId && !byId.has(workspace.projectId)
  )
  if (!listing) return {projects, ...(localStation ? {localStation} : {}), partial: true, directoryPartial, nativeSessions, nativeSessionsPartial: true}

  let partial = directory.truncated || incomplete
  const jobs: {project: ProjectInventory['projects'][number]; workspaceId: string; workspaceName: string;
    branch?: string; local: boolean | null; forecastEligible: boolean; linkedIssue?: NativeSession['linkedIssue']}[] = []
  const workspaceIds = new Set<string>()
  const duplicateWorkspaces = new Set<string>()
  let nativeSessionsPartial = false
  const observations = new WeakMap<NativeSession, NativeObservation>()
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
    if (workspaceIds.has(workspace.id)) {
      duplicateWorkspaces.add(workspace.id)
      continue
    }
    workspaceIds.add(workspace.id)
    if (project.workspaces !== null) project.workspaces++
    jobs.push({project, workspaceId: workspace.id, workspaceName: label(workspace.name, 120) || 'Workspace',
      ...(workspace.kind==='worktree' ? displayBranch(workspace.branch) : {}),
      forecastEligible: project.local && project.kind === 'git' && !project.hidden &&
        workspace.hostId === 'local' && workspace.kind === 'worktree',
      linkedIssue: listing.truncated ? undefined : bindIssue?.(workspace), local: workspace.hostId ? workspace.hostId === 'local' : null})
  }

  // Keep the local count before the bounded native-session projection. A paired host
  // may report the same agents through repository presence.
  const localCounts=new Map<string,{terminals:Set<string>;sessions:Set<string>;count:number}>()
  const uncertain=new Set<string>()
  // Keep at most eight host requests in flight, including when one workspace is slow.
  let next = 0
  async function countAgents() {
    while (next < jobs.length) {
      const {project, workspaceId, workspaceName, branch, local, forecastEligible, linkedIssue} = jobs[next++]
      if (local===null) uncertain.add(project.id)
      try {
        const result = await orca.host.call('agents.list', {workspaceId})
        const observedAt = Date.now()
        const truncated = 'truncated' in result && result.truncated === true
        const terminals = new Set<string>()
        const sessions = new Set<string>()
        const candidates: {sessionId: string; observation: NativeObservation}[] = []
        const repeatedSessions = new Set<string>()
        const repeatedTerminals = new Set<string>()
        let working = 0
        let waiting = 0
        let active: NativeSession | undefined
        for (const agent of result.agents) {
          const duplicateTerminal = agent.terminalId && terminals.has(agent.terminalId) ? agent.terminalId : null
          const duplicateSession = agent.sessionId && sessions.has(agent.sessionId) ? agent.sessionId : null
          if (duplicateTerminal) repeatedTerminals.add(duplicateTerminal)
          if (duplicateSession) repeatedSessions.add(duplicateSession)
          if (agent.terminalId) terminals.add(agent.terminalId)
          if (agent.sessionId) sessions.add(agent.sessionId)
          if (duplicateTerminal || duplicateSession) continue
          if (agent.state === 'working') {
            working++
            if (local) {
              const count=localCounts.get(project.id) ?? {terminals:new Set<string>(),sessions:new Set<string>(),count:0}
              if (!(agent.terminalId && count.terminals.has(agent.terminalId) || agent.sessionId && count.sessions.has(agent.sessionId))) count.count++
              if (agent.terminalId) count.terminals.add(agent.terminalId)
              if (agent.sessionId) count.sessions.add(agent.sessionId)
              localCounts.set(project.id,count)
            }
          }
          else if (agent.state === 'waiting' || agent.state === 'blocked') waiting++
          else if (agent.state !== 'done') throw new Error('Unknown agent state')
          const row: NativeSession = {
            projectId: project.id, workspaceId, workspaceName, local, ...(branch ? {branch} : {}),
            title: label(agent.task?.title, 120) || label(agent.title, 120) || null,
            ...(agent.task && {dispatchedTask:true as const}),
            provider: label(agent.agent, 80) || 'Unknown', state: agent.state, terminalId: agent.terminalId || null
          }
          nativeSessions.push(row)
          if (row.state !== 'done') active = row
          if (history && forecastEligible && agent.sessionId && !truncated && !duplicateWorkspaces.has(workspaceId)) {
            const observation = nativeObservation(row, agent.sessionId, agent.agent, agent.stateStartedAt, observedAt)
            if (observation) candidates.push({sessionId: agent.sessionId, observation})
          }
        }
        if (truncated) throw new Error('Incomplete agent list')
        if (linkedIssue && active && working + waiting === 1 && !duplicateWorkspaces.has(workspaceId) &&
            !repeatedSessions.size && !repeatedTerminals.size) active.linkedIssue = linkedIssue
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
          a.workspaceId.localeCompare(b.workspaceId) || (a.terminalId || '').localeCompare(b.terminalId || ''))
        if (nativeSessions.length > sessionLimit) {
          nativeSessions.length = sessionLimit
          nativeSessionsPartial = true
        }
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(8, jobs.length)}, countAgents))
  for (const p of projects) if (p.local && !incomplete && !uncertain.has(p.id)) p.localWorking=localCounts.get(p.id)?.count ?? 0
  await history?.observe(nativeSessions.flatMap(row => observations.get(row) ?? []))
  let bytes = Buffer.byteLength(JSON.stringify({projects, partial, directoryPartial})) + 128
  for (const [index, session] of nativeSessions.entries()) {
    bytes += Buffer.byteLength(JSON.stringify(session)) + 1
    if (bytes > 160 * 1024) {
      nativeSessions.length = index
      nativeSessionsPartial = true
      break
    }
  }
  return {projects, ...(localStation ? {localStation} : {}), partial, directoryPartial, nativeSessions, nativeSessionsPartial: partial || nativeSessionsPartial}
}
