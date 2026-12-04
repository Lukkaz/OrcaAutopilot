import type { OrcaWorkerApi } from 'orca/worker'
import type { RepositoryActivity } from './repository-activity'

export type TasksReturn = {
  projectId: string
  repository: string
  number: number
  group: 'open' | 'merged' | 'issues'
  head?: string
  page: number
  surface?: 'all'
}
export type TasksReturnResult = {target: TasksReturn; activity: RepositoryActivity; expiresAt: number}
const returnLifetime = 10 * 60_000

function validTarget(target: TasksReturn) {
  return (target.surface===undefined || target.surface==='all') && typeof target.projectId==='string' && !!target.projectId && typeof target.repository==='string' &&
    !!itemUrl(target.repository,'issues',target.number) && Number.isSafeInteger(target.page) && target.page>=0 &&
    (target.group==='issues' ? target.head===undefined : (target.group==='open' || target.group==='merged') &&
      ((target.surface==='all' && target.head===undefined) || typeof target.head==='string' && /^[a-f0-9]{40}$/.test(target.head)))
}

export function matchesTasksReturn(activity: RepositoryActivity, target: TasksReturn) {
  if (activity.repository!==target.repository) return false
  if (target.surface==='all') return target.group==='issues'
    ? [...activity.issues,...(activity.closedIssues ?? [])].some(i=>i.number===target.number)
    : [...activity.pulls,...(activity.closedPulls ?? [])].some(p=>p.number===target.number)
  if (target.group==='issues') return activity.issues.some(issue=>issue.number===target.number)
  return activity.pulls.some(pr=>pr.number===target.number && pr.head===target.head && pr.merged===(target.group==='merged'))
}

export function registerTasksNavigation(orca: OrcaWorkerApi, readActivity:(target:TasksReturn)=>Promise<RepositoryActivity>) {
  // The worker outlives the sidebar. Keep only the most recent return, scoped to its desktop workspace.
  let pending: {target: TasksReturn; workspace: string; expiresAt: number} | undefined
  let generation=0
  // Orca 1.4.287 accepts only the built-in action ID. The user selects the item in Tasks.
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
    return version===generation && Date.now()<expiresAt && matchesTasksReturn(activity,target) ? {target,activity,expiresAt} : null
  })
  return openTasks
}

export function itemUrl(repository: string, kind: 'issues' | 'pull', number: number) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository) ||
      /\/\.{1,2}$/.test(repository) || !Number.isSafeInteger(number) || number < 1) return
  return 'https://github.com/' + repository + '/' + kind + '/' + number
}
