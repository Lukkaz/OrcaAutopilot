import type { OrcaWorkerApi } from 'orca/worker'
import type { RepositoryActivity } from './repository-activity'
import { itemUrl, matchesTasksReturn, type TasksReturn } from './tasks-navigation'

const returnLifetime = 10 * 60_000

function validTarget(target: TasksReturn) {
  return (target.surface===undefined || target.surface==='all') && typeof target.projectId==='string' && !!target.projectId && typeof target.repository==='string' &&
    !!itemUrl(target.repository,'issues',target.number) && Number.isSafeInteger(target.page) && target.page>=0 &&
    (target.group==='issues' ? target.head===undefined : (target.group==='open' || target.group==='merged') &&
      ((target.surface==='all' && target.head===undefined) || typeof target.head==='string' && /^[a-f0-9]{40}$/.test(target.head)))
}

export function registerTasksNavigation(orca: OrcaWorkerApi, readActivity:(target:TasksReturn)=>Promise<RepositoryActivity>) {
  // The worker outlives the sidebar. Keep only the most recent return, scoped to its desktop workspace.
  let pending: {target: TasksReturn; workspace: string; expiresAt: number} | undefined
  let generation=0
  // The host action opens Tasks. Exact item selection is handled separately.
  async function openTasks(target?:TasksReturn) {
    const version=++generation
    pending=undefined
    if (target && !validTarget(target)) throw new Error('Invalid Tasks return item.')
    const workspace=target ? (await orca.host.call('workspace.readContext').catch(()=>null))?.workspaceId : undefined
    const candidate=target && workspace ? {target,workspace,expiresAt:Date.now()+returnLifetime} : undefined
    if (version===generation) pending=candidate
    try { return await orca.host.call('commands.run',{action:'view.tasks'}) }
    catch (error) {
      if (pending===candidate) pending=undefined
      throw error
    }
  }
  orca.panels.handle('dashboard.openTasks',openTasks)
  orca.panels.handle('dashboard.takeTasksReturn',async () => {
    const version=generation
    const candidate=pending
    pending=undefined
    if (!candidate || Date.now()>=candidate.expiresAt ||
        (await orca.host.call('workspace.readContext'))?.workspaceId!==candidate.workspace) return null
    const {target,expiresAt}=candidate
    const activity=await readActivity(target)
    if (version!==generation || !matchesTasksReturn(activity,target)) return null
    const current=await orca.host.call('workspace.readContext')
    return version===generation && Date.now()<expiresAt && current?.workspaceId===candidate.workspace ? {target,activity,expiresAt} : null
  })
  return openTasks
}
