import type { OrcaWorkerApi } from 'orca/worker'

export type ProjectInventory = {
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
  directoryPartial?: boolean
}

export async function readProjectInventory(orca: OrcaWorkerApi): Promise<ProjectInventory> {
  const [directory, listing] = await Promise.all([
    orca.host.call('project.list').catch(() => null),
    orca.host.call('workspace.list').catch(() => null)
  ])
  if (!directory) return {projects: [], partial: true, directoryPartial: true}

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
  if (!listing || incomplete) return {projects, partial: true, directoryPartial}

  let partial = directory.truncated
  const jobs: {project: ProjectInventory['projects'][number]; workspaceId: string}[] = []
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
    project.workspaces!++
    jobs.push({project, workspaceId: workspace.id})
  }

  // Keep at most eight host requests in flight, including when one workspace is slow.
  let next = 0
  async function countAgents() {
    while (next < jobs.length) {
      const {project, workspaceId} = jobs[next++]
      try {
        const result = await orca.host.call('agents.list', {workspaceId})
        if ('truncated' in result && result.truncated === true) throw new Error('Incomplete agent list')
        let working = 0
        let waiting = 0
        for (const agent of result.agents) {
          if (agent.state === 'working') working++
          else if (agent.state === 'waiting' || agent.state === 'blocked') waiting++
          else if (agent.state !== 'done') throw new Error('Unknown agent state')
        }
        if (project.working !== null && project.waiting !== null) {
          project.working += working
          project.waiting += waiting
        }
      } catch {
        project.working = project.waiting = null
        project.partial = partial = true
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(8, jobs.length)}, countAgents))
  return {projects, partial, directoryPartial}
}
