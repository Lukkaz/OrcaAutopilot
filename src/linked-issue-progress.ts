import { localQuery, record, type LocalQuery } from './native-chat-focus'
import { itemUrl } from './tasks-navigation'

type LinkedIssue = {repository: string; number: number}
type Workspace = {id: string; projectId?: string | null; hostId: string | null; kind: string; path: string}
export type LinkedIssueBinder = (workspace: Workspace) => LinkedIssue | undefined
const rowLimit = 256

function checkoutPath(path: string) {
  // Backslashes can belong to a filename on Unix.
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path
}

function githubProject(projectId: unknown) {
  return typeof projectId === 'string' && projectId.startsWith('github:') ? projectId.slice(7).toLowerCase() : undefined
}

function contextRepository(context: unknown) {
  if (!record(context) || context.provider !== 'github') return
  const project = githubProject(context.projectId)
  const identity = context.providerIdentity
  if (identity == null) return project
  if (!record(identity) || identity.provider !== 'github' || (identity.host != null && identity.host !== 'github.com') ||
      typeof identity.owner !== 'string' || typeof identity.repo !== 'string') return
  const repository = (identity.owner + '/' + identity.repo).toLowerCase()
  if (!project || project === repository) return repository
}

function linkedIssue(row: Record<string, unknown>): LinkedIssue | undefined {
  if (row.isArchived !== false || !Array.isArray(row.linkedItems) || row.linkedItems.length > 128) return
  const issues = row.linkedItems.filter((item): item is Record<string, unknown> =>
    record(item) && item.provider === 'github' && item.type === 'issue')
  if (issues.length !== 1) return
  const item = issues[0]
  const number = item.number
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0 ||
      (row.linkedIssue != null && row.linkedIssue !== number)) return
  // An observed URL in a tab alone does not designate its worktree's issue.
  if (item.origins != null && (!Array.isArray(item.origins) || item.origins.length > 0 && row.linkedIssue !== number)) return
  const candidates = new Set<string>()
  for (const context of [item.taskSourceContext, row.linkedTaskSourceContext]) {
    if (context == null) continue
    const repository = contextRepository(context)
    if (!repository) return
    candidates.add(repository)
  }
  if (item.url !== undefined) {
    if (typeof item.url !== 'string') return
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/([1-9]\d*)$/i.exec(item.url)
    if (!match || match[2] !== String(number)) return
    candidates.add(match[1].toLowerCase())
  }
  // A native --issue N link has neither URL nor task-source context. It is scoped to
  // the registration's canonical GitHub project, unless the item names another repo.
  if (!candidates.size && row.linkedIssue === number && (item.repoId == null || item.repoId === row.repoId)) {
    const project = githubProject(row.projectId)
    if (project) candidates.add(project)
  }
  const [repository] = candidates
  if (candidates.size === 1 && itemUrl(repository, 'issues', number)) return {repository, number}
}

/** Read once for all locally inventoried workspaces. Only a verified issue identity leaves this projection. */
export async function readLinkedIssueBinder(query: LocalQuery = localQuery): Promise<LinkedIssueBinder> {
  try {
    const response = await query(['worktree', 'list', '--limit', String(rowLimit)])
    if (!record(response) || response.ok !== true || !record(response.result)) return () => undefined
    const {worktrees, totalCount, truncated} = response.result
    if (truncated !== false || !Array.isArray(worktrees) || worktrees.length > rowLimit ||
        totalCount !== worktrees.length) return () => undefined
    const byCheckout = new Map<string, {workspaceId?: string; issue?: LinkedIssue} | undefined>()
    const seenIdentities = new Set<string>()
    const ambiguousIdentities = new Set<string>()
    for (const row of worktrees) {
      if (!record(row) || row.hostId !== 'local' || typeof row.repoId !== 'string' || !row.repoId ||
          typeof row.path !== 'string' || !row.path) continue
      const checkout = row.repoId + '::' + checkoutPath(row.path)
      const identity = row.identity
      const workspaceId = record(identity) && identity.executionHostId === 'local' &&
        typeof identity.instanceId === 'string' && identity.instanceId.length > 0 &&
        identity.key === 'wt2:local:' + identity.instanceId ? 'identity:' + identity.key : undefined
      if (workspaceId) {
        if (seenIdentities.has(workspaceId)) ambiguousIdentities.add(workspaceId)
        seenIdentities.add(workspaceId)
      }
      if (byCheckout.has(checkout) || row.id !== checkout) byCheckout.set(checkout, undefined)
      else byCheckout.set(checkout, {workspaceId, issue: linkedIssue(row)})
    }
    return workspace => {
      if (workspace.kind !== 'worktree' || workspace.hostId !== 'local' || !workspace.projectId) return
      const checkout = workspace.projectId + '::' + checkoutPath(workspace.path)
      const row = byCheckout.get(checkout)
      if (row && (workspace.id === checkout || workspace.id === row.workspaceId && !ambiguousIdentities.has(workspace.id)))
        return row.issue
    }
  } catch {
    return () => undefined
  }
}
