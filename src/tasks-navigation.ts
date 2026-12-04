import type { IssuePageResult, MergedPageResult, RepositoryActivity } from './repository-activity'

type PageWindow = {after:string; offset:number; repositoryId:string; viewerId:string}
export type TasksReturn = {
  projectId: string
  repository: string
  number: number
  group: 'open' | 'merged' | 'issues'
  head?: string
  page: number
  surface?: 'all'
  issueWindow?:PageWindow
  mergedWindow?:PageWindow
}
export type TasksReturnResult = {target: TasksReturn; activity: RepositoryActivity; expiresAt: number; issueContinuation?:IssuePageResult; mergedContinuation?:MergedPageResult}
export function matchesTasksReturn(activity: RepositoryActivity, target: TasksReturn, continuation?:IssuePageResult, merged?:MergedPageResult) {
  if (activity.repository!==target.repository) return false
  if (target.mergedWindow) {
    const {repositoryId,viewerId}=target.mergedWindow
    return !target.issueWindow && target.group==='merged' && target.surface!=='all' && activity.mergedPage?.repositoryId===repositoryId &&
      activity.mergedPage.viewerId===viewerId && merged?.repository===target.repository &&
      merged.mergedPage.repositoryId===repositoryId && merged.mergedPage.viewerId===viewerId &&
      merged.pulls.some(pr=>pr.merged && pr.number===target.number && pr.head===target.head)
  }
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
