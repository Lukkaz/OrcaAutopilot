import { localQuery, record, type LocalQuery } from './native-chat-focus'
import { itemUrl } from './tasks-navigation'
import { checkoutOrigin } from './project-origin'
import { command } from './policy'

type LinkedIssue = {repository: string; number: number}
type Workspace = {id: string; projectId?: string | null; hostId: string | null; kind: string; path: string}
export type LinkedIssueBinder = ((workspace: Workspace) => LinkedIssue | undefined) & {
  pull?: (workspace:Workspace,branch:string)=>Promise<LinkedIssue|undefined>
}
const rowLimit = 256

function checkoutPath(path: string) {
  // Backslashes can belong to a filename on Unix.
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/') : path
}

function checkoutKey(id:unknown,project:string) {
  const prefix=project+'::'
  return typeof id==='string' && id.startsWith(prefix) ? prefix+checkoutPath(id.slice(prefix.length)) : undefined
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

function linkedPull(row:Record<string,unknown>):LinkedIssue|undefined {
  const number=row.linkedPR
  const repository=githubProject(row.projectId)
  if (row.isArchived!==false || !repository || typeof number!=='number' || !Number.isSafeInteger(number) ||
      number<=0 || number>2_147_483_647 || !itemUrl(repository,'pull',number)) return
  if (row.linkedItems!=null && (!Array.isArray(row.linkedItems) || row.linkedItems.length>128)) return
  const items=(row.linkedItems ?? []) as unknown[]
  const pulls=items.filter((item):item is Record<string,unknown>=>record(item) && item.type==='pr')
  if (pulls.length>1) return
  const item=pulls[0]
  if (item) {
    if (item.provider!=='github' || item.number!==number || item.repoId!=null && item.repoId!==row.repoId) return
    if (item.url!=null && (typeof item.url!=='string' || item.url.toLowerCase()!==itemUrl(repository,'pull',number))) return
    if (item.taskSourceContext!=null && contextRepository(item.taskSourceContext)!==repository) return
  }
  return {repository,number}
}

async function checkout(path:string) {
  const [repository,revisions]=await Promise.all([checkoutOrigin(path),
    command('git',['-C',path,'rev-parse','--show-toplevel','--symbolic-full-name','HEAD'])])
  const [root,ref]=revisions.split(/\r?\n/)
  if (checkoutPath(root)!==checkoutPath(path)) throw new Error('Workspace checkout changed')
  return {repository,ref}
}

/** Read the installed Orca worktree projection once for both workspace link types. */
export async function readLinkedIssueBinder(query: LocalQuery = localQuery,readCheckout=checkout): Promise<LinkedIssueBinder> {
  try {
    const response = await query(['worktree', 'list', '--limit', String(rowLimit)])
    if (!record(response) || response.ok !== true || !record(response.result)) return () => undefined
    const {worktrees, totalCount, truncated} = response.result
    if (truncated !== false || !Array.isArray(worktrees) || worktrees.length > rowLimit ||
        totalCount !== worktrees.length) return () => undefined
    const byCheckout = new Map<string, {workspaceId?: string; issue?: LinkedIssue; pull?:LinkedIssue} | undefined>()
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
      if (byCheckout.has(checkout) || checkoutKey(row.id,row.repoId)!==checkout) byCheckout.set(checkout, undefined)
      else byCheckout.set(checkout, {workspaceId, issue: linkedIssue(row), pull:linkedPull(row)})
    }
    function match(workspace:Workspace) {
      if (workspace.kind !== 'worktree' || workspace.hostId !== 'local' || !workspace.projectId) return
      const checkout = workspace.projectId + '::' + checkoutPath(workspace.path)
      const row = byCheckout.get(checkout)
      if (row && (checkoutKey(workspace.id,workspace.projectId)===checkout ||
          workspace.id === row.workspaceId && !ambiguousIdentities.has(workspace.id)))
        return row
    }
    const binder:LinkedIssueBinder=workspace=>match(workspace)?.issue
    binder.pull=async (workspace,branch)=>{
      const row=match(workspace), selected=row?.pull
      if (!selected || row.workspaceId && ambiguousIdentities.has(row.workspaceId)) return
      const actual=await readCheckout(workspace.path).catch(()=>undefined)
      if (actual?.repository===selected.repository && actual.ref==='refs/heads/'+branch) return selected
    }
    return binder
  } catch {
    return () => undefined
  }
}
