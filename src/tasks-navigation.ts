import type { IssuePageResult, RepositoryActivity } from './repository-activity'

export type TasksReturn = {
  projectId: string
  repository: string
  number: number
  group: 'open' | 'merged' | 'issues'
  head?: string
  page: number
  surface?: 'all'
  issueWindow?: {after:string; offset:number; repositoryId:string; viewerId:string}
}
export type TasksReturnResult = {target: TasksReturn; activity: RepositoryActivity; expiresAt: number; issueContinuation?:IssuePageResult}
export function matchesTasksReturn(activity: RepositoryActivity, target: TasksReturn, continuation?:IssuePageResult) {
  if (activity.repository!==target.repository) return false
  if (target.issueWindow) {
    const {repositoryId,viewerId}=target.issueWindow
    return target.group==='issues' && target.surface!=='all' && activity.issuePage?.repositoryId===repositoryId &&
      activity.issuePage.viewerId===viewerId && continuation?.repository===target.repository &&
      continuation.issuePage.repositoryId===repositoryId && continuation.issuePage.viewerId===viewerId &&
      continuation.issues.some(issue=>issue.number===target.number)
  }
  if (target.surface==='all') return target.group==='issues'
    ? [...activity.issues,...(activity.closedIssues ?? [])].some(i=>i.number===target.number)
    : [...activity.pulls,...(activity.closedPulls ?? [])].some(p=>p.number===target.number)
  if (target.group==='issues') return activity.issues.some(issue=>issue.number===target.number)
  return activity.pulls.some(pr=>pr.number===target.number && pr.head===target.head && pr.merged===(target.group==='merged'))
}

export function itemUrl(repository: string, kind: 'issues' | 'pull', number: number) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository) ||
      /\/\.{1,2}$/.test(repository) || !Number.isSafeInteger(number) || number < 1) return
  return 'https://github.com/' + repository + '/' + kind + '/' + number
}
