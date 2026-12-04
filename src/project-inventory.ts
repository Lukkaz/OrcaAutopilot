import { Buffer } from 'node:buffer'
import { display, displayBranch } from './worker-observability'
import type { OrcaWorkerApi } from 'orca/worker'

export type NativeSession = {
  projectId: string
  workspaceId: string
  workspaceName: string
  branch?: string
  title: string | null
  local: boolean | null
  provider: string
  state: 'working' | 'waiting' | 'blocked' | 'done'
  terminalId: string | null
}

const sessionLimit = 160
const priority = {working: 0, blocked: 1, waiting: 2, done: 3}

function label(value: string | null | undefined, width: number) {
  // Drop path-bearing labels in full: native paths may contain spaces.
  const clean = display(value || '', 4096).trim()
  return /(?:[a-z]:[\\/]|\\\\|(?:^|[\s"'=(])(?:~?\/|\\))/i.test(clean) ? '' : clean.slice(0, width)
}

export type ProjectInventory = {
  localStation?: {name:string; at:number}
  projects: {
    id: string
    name: string
    kind: 'git' | 'folder'
    local: boolean
    hidden: boolean
    workspaces: number | null
    working: number | null
    waiting: number | null
    partial: boolean
  }[]
  partial: boolean
  nativeSessions?: NativeSession[]
  nativeSessionsPartial?: boolean
  directoryPartial?: boolean
}

// Only the worker can list workspaces. Some panel events omit a path-based
// workspace ID, so resolve those using the worker's current context.
export async function readWorkspaceProject(orca:OrcaWorkerApi, workspaceId?:string):Promise<string|null> {
  const id=workspaceId ?? (await orca.host.call('workspace.readContext'))?.workspaceId
  if (!id) return null
  const {workspaces}=await orca.host.call('workspace.list')
  const matches=workspaces.filter(workspace=>workspace.id===id)
  return matches.length===1 ? matches[0].projectId ?? null : null
}

export async function readProjectInventory(orca: OrcaWorkerApi, readName?:()=>Promise<string|undefined>): Promise<ProjectInventory> {
  const [directory, listing, localStation] = await Promise.all([
    orca.host.call('project.list').catch(() => null),
    orca.host.call('workspace.list').catch(() => null),
    readName?.().then(name=>name ? {name,at:Date.now()} : undefined).catch(()=>undefined)
  ])
  const nativeSessions: NativeSession[] = []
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
  const jobs: {project: ProjectInventory['projects'][number]; workspaceId: string; workspaceName: string; branch?: string; local: boolean | null}[] = []
  const workspaceIds = new Set<string>()
  let nativeSessionsPartial = false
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
    if (workspaceIds.has(workspace.id)) continue
    workspaceIds.add(workspace.id)
    if (project.workspaces !== null) project.workspaces++
    jobs.push({project, workspaceId: workspace.id, workspaceName: label(workspace.name, 120) || 'Workspace',
      ...(workspace.kind==='worktree' ? displayBranch(workspace.branch) : {}),
      local: workspace.hostId ? workspace.hostId === 'local' : null})
  }

  // Keep at most eight host requests in flight, including when one workspace is slow.
  let next = 0
  async function countAgents() {
    while (next < jobs.length) {
      const {project, workspaceId, workspaceName, branch, local} = jobs[next++]
      try {
        const result = await orca.host.call('agents.list', {workspaceId})
        const truncated = 'truncated' in result && result.truncated === true
        const terminals = new Set<string>()
        const sessions = new Set<string>()
        let working = 0
        let waiting = 0
        for (const agent of result.agents) {
          if ((agent.terminalId && terminals.has(agent.terminalId)) || (agent.sessionId && sessions.has(agent.sessionId))) continue
          if (agent.terminalId) terminals.add(agent.terminalId)
          if (agent.sessionId) sessions.add(agent.sessionId)
          if (agent.state === 'working') working++
          else if (agent.state === 'waiting' || agent.state === 'blocked') waiting++
          else if (agent.state !== 'done') throw new Error('Unknown agent state')
          nativeSessions.push({
            projectId: project.id, workspaceId, workspaceName, local, ...(branch ? {branch} : {}),
            title: label(agent.task?.title, 120) || label(agent.title, 120) || null,
            provider: label(agent.agent, 80) || 'Unknown', state: agent.state, terminalId: agent.terminalId || null
          })
        }
        if (truncated) throw new Error('Incomplete agent list')
        if (project.working !== null && project.waiting !== null) {
          project.working += working
          project.waiting += waiting
        }
      } catch {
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
