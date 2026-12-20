import type { RepositoryActivity } from './repository-activity'

export type HomeEvent = {
  kind:'issue-open'|'issue-completed'|'issue-closed'|'pr-open'|'pr-closed'|'pr-merged'
  number:number; title:string; url:string; at?:number
}
export type HomeData = {
  repository:string; observedAt?:number; stale:boolean; incomplete:boolean; unavailable:boolean
  events:HomeEvent[]
  openIssues?:number; openPulls?:number; mergedPulls?:number
  forecast:{
    state:'estimated'|'empty'|'blocked'|'insufficient'|'incomplete'|'stale'|'unavailable'
    samples:number; periodDays:number; remaining?:number; blocked:number
    earliestMs?:number; latestMs?:number; deadlineMs?:number
    risk:'unknown'|'overdue'|'high'|'possible'|'low'
    assumptions:string
  }
}

const minute=60_000
const day=1440*minute
const assumptions='Fixed open issue scope, equal weight, no new work. Range uses the faster and slower of two 14-day completion rates, at least two completions each. PRs excluded.'

export function buildHomeData(snapshot:RepositoryActivity|null|undefined, nowMs:number, deadlineMs?:number):HomeData {
  const events=new Map<number,HomeEvent>()
  let incomplete=!!snapshot?.partial || !!snapshot?.unavailableGroups?.length
  const observedAt=snapshot?.observedAt
  // Allow the five-minute idle cache plus one polling interval.
  const stale=!!snapshot && (!Number.isSafeInteger(observedAt) || snapshot.observedAt>nowMs ||
    nowMs-snapshot.observedAt>6*minute)
  function add(row:Pick<HomeEvent,'number'|'url'|'title'>,kind:HomeEvent['kind'],at?:number) {
    const {number,url,title}=row
    const prior=events.get(number)
    if (prior) incomplete=true
    if (at===undefined || !Number.isSafeInteger(at) || observedAt===undefined || at>observedAt) {
      incomplete=true
      at=undefined
    }
    if (!prior || (prior.at ?? -Infinity)<(at ?? -Infinity) ||
        kind==='pr-merged' && at!==undefined && prior.at===at)
      events.set(number,{number,url,title,kind,at})
  }
  for (const issue of snapshot?.issues ?? []) add(issue,'issue-open',issue.updatedAt)
  for (const issue of snapshot?.closedIssues ?? [])
    add(issue,issue.completedGoal && issue.closedAt!==undefined ? 'issue-completed':'issue-closed',issue.closedAt)
  for (const pr of snapshot?.pulls ?? []) {
    if (pr.merged) add(pr,'pr-merged',pr.mergedAt)
    else add(pr,'pr-open',pr.updatedAt)
  }
  for (const pr of snapshot?.closedPulls ?? []) add(pr,'pr-closed',pr.closedAt)

  const history=snapshot?.completionHistory
  const remaining=snapshot?.openIssueTotal
  const blocked=new Set(snapshot?.issues.filter(i=>i.blockedBy?.length).map(i=>i.number)).size
  const forecast:HomeData['forecast']={
    state:'unavailable',samples:history ? history.recent+history.previous : 0,
    periodDays:28,remaining,blocked,assumptions,risk:'unknown',
    deadlineMs:Number.isSafeInteger(deadlineMs) ? deadlineMs : undefined
  }
  const scopeKnown=snapshot && remaining===snapshot.issues.length &&
    !snapshot.closedIssues?.some(closed=>snapshot.issues.some(open=>open.number===closed.number)) &&
    snapshot.issues.every(i=>i.blockedBy && !i.blockersPartial && events.get(i.number)?.kind==='issue-open') &&
    new Set(snapshot.issues.map(i=>i.number)).size===remaining && !snapshot.unavailableGroups?.includes('issues')
  if (!snapshot) forecast.state='unavailable'
  else if (stale) forecast.state='stale'
  else if (!scopeKnown || remaining===undefined) forecast.state='incomplete'
  else if (!remaining) forecast.state='empty'
  else if (blocked) forecast.state='blocked'
  else if (!history) forecast.state='incomplete'
  else if (Math.min(history.previous,history.recent)<2) forecast.state='insufficient'
  else {
    forecast.state='estimated'
    const finish=(count:number)=>snapshot.observedAt+Math.ceil(remaining*14*day/count)
    forecast.earliestMs=finish(Math.max(history.previous,history.recent))
    forecast.latestMs=finish(Math.min(history.previous,history.recent))
    const due=forecast.deadlineMs
    if (due!==undefined) forecast.risk=due<forecast.earliestMs ? 'high' :
      due<forecast.latestMs ? 'possible' : 'low'
  }
  if (scopeKnown && remaining && forecast.deadlineMs!==undefined && forecast.deadlineMs<=nowMs && !stale)
    forecast.risk='overdue'
  return {repository:snapshot?.repository ?? '',observedAt,stale,unavailable:!snapshot,
    incomplete:incomplete || forecast.state==='incomplete',
    events:[...events.values()].sort((a,b)=>(b.at ?? 0)-(a.at ?? 0) || b.number-a.number),
    openIssues:remaining,openPulls:snapshot?.openPullTotal,mergedPulls:snapshot?.mergedPullTotal,forecast}
}
