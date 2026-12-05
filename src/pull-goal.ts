import {checkpointAge,checkpointEstimate,checkpointTrace,checkpointState,mergeTime,type CheckpointTrace,type MergeTime} from './checkpoint-eta.ts'
import {milestoneEstimate,type GatePolicy,type Peer,type Steps} from './pr-milestones.ts'
import { sourceTime } from './activity-time.ts'
import { completionMedian } from './completion-median.ts'

export const goalHistoryLimit=60

// Interpolate into the existing bounded open and merged PR selections alongside activityPull.
export const pullGoalFields = `
  createdAt state isCrossRepository author { login } repository { nameWithOwner }
  goalIssue: closingIssuesReferences(first:1) { totalCount nodes {
    number repository { nameWithOwner } createdAt closedAt state stateReason
    subIssuesSummary { completed total } issueDependenciesSummary { blockedBy }
    closing: closedByPullRequestsReferences(first:1,includeClosedPrs:true) {
      totalCount nodes { number repository { nameWithOwner } }
    }
    changes: timelineItems(last:2,itemTypes:[CLOSED_EVENT,REOPENED_EVENT]) {
      pageInfo { hasPreviousPage } nodes { __typename ... on ClosedEvent {
        closer { __typename ... on PullRequest { number repository { nameWithOwner } } }
      } }
    }
  } }`

const hour = 3_600_000, day = 24 * hour
type Row = Record<string, unknown>
function row(value:unknown):Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}
function onlyNode(value:unknown) {
  const {totalCount,nodes}=row(value)
  if (totalCount===1 && Array.isArray(nodes) && nodes.length===1) return row(nodes[0])
}
function issueChanges(issue:Row) {
  const {nodes,pageInfo}=row(issue.changes)
  if (row(pageInfo).hasPreviousPage===false && Array.isArray(nodes)) return nodes
}
function identity(value:Row, repository:string) {
  const name=row(value.repository).nameWithOwner, number=value.number
  if (typeof name==='string' && name.toLowerCase()===repository &&
      typeof number==='number' && Number.isSafeInteger(number) && number>0) return number
}
function linked(value:unknown, repository:string, base:string) {
  const pr=row(value), issue=onlyNode(pr.goalIssue)
  const prNumber=identity(pr,repository), issueNumber=issue && identity(issue,repository)
  if (!prNumber || !issue || !issueNumber || issueNumber===prNumber || pr.baseRefName!==base ||
      pr.isCrossRepository!==false || row(issue.subIssuesSummary).total!==0 ||
      row(issue.issueDependenciesSummary).blockedBy!==0 || identity(onlyNode(issue.closing) ?? {},repository)!==prNumber) return
  const opened=sourceTime(pr.createdAt), started=sourceTime(issue.createdAt)
  if (opened===undefined || started===undefined || opened<started) return
  return {pr,issue,prNumber,issueNumber,opened,started}
}

export type GoalForecastRange = {
  cohort:'green-head'|'similar-intake'|'repository'|'ci-review'|'checkpoint'
  issueStartedAt:number
  eta:number
  etaLow:number
  etaHigh:number
  samples:number
  censored:number
}
export type GoalHistoryEvidence = {
  completed:number
  stillOpenAtAge:number
  issueStartedAt:number
  prOpenedAt:number
  shortestPrToCloseMs:number
  longestPrToCloseMs:number
  censored:number
}

type Link = NonNullable<ReturnType<typeof linked>>
export type GoalTimeline={pull:number;issue:number;started:number;opened:number;merged:number;closed:number;author?:string;trace?:CheckpointTrace}
export function completedGoal(raw:unknown,repository:string,base:string,now:number):GoalTimeline|undefined {
  const past=linked(raw,repository,base)
  if (!past || past.pr.state!=='MERGED' || past.issue.state!=='CLOSED' || past.issue.stateReason!=='COMPLETED') return
  const changes=issueChanges(past.issue)
  const event=row(changes?.[0]), closer=row(event.closer)
  const closed=sourceTime(past.issue.closedAt), merged=sourceTime(past.pr.mergedAt)
  if (changes?.length!==1 || event.__typename!=='ClosedEvent' || closer.__typename!=='PullRequest' ||
      identity(closer,repository)!==past.prNumber || closed===undefined || merged===undefined ||
      merged<past.opened || closed<merged || closed>now) return
  const author=row(past.pr.author).login
  const trace=checkpointTrace(past.pr)
  return {pull:past.prNumber,issue:past.issueNumber,started:past.started,opened:past.opened,merged,closed,
    ...(typeof author==='string' && {author:author.toLowerCase()}),...(trace && {trace})}
}
export function prePrIssueHistory(raw:unknown,repository:string,base:string,now:number) {
  const samples=new Map<number,{ageAtPull:number;duration:number}>()
  for (const node of Array.isArray(raw) ? raw.slice(0,goalHistoryLimit) : []) {
    const past=completedGoal(node,repository,base,now)
    if (past && now-past.closed<=30*day) samples.set(past.issue,{ageAtPull:past.opened-past.started,duration:past.closed-past.started})
  }
  return [...samples.values()]
}
function openGoal(link:Link) {
  return link.pr.state==='OPEN' && link.pr.mergedAt===null && link.issue.state==='OPEN' &&
    link.issue.stateReason===null && link.issue.closedAt===null && issueChanges(link.issue)?.length===0
}

export function isOpenGoal(raw:unknown,repository:string,base:string) {
  const link=linked(raw,repository,base)
  return !!link && openGoal(link)
}

// The observed head must have a complete, terminal rollup with a positive result.
// The last completion includes skipped jobs, since the rollup was still running before then.
function greenHeadAt({pr,opened}:Link, cutoff:number) {
  const commits=row(pr.commits).nodes
  const commit=row(Array.isArray(commits) && commits.length===1 && row(commits[0]).commit)
  if (typeof pr.headRefOid!=='string' || !/^[a-f0-9]{40}$/i.test(pr.headRefOid) || commit.oid!==pr.headRefOid) return
  const rollup=row(commit.statusCheckRollup), contexts=row(rollup.contexts), checks=contexts.nodes
  if (rollup.state!=='SUCCESS' || row(contexts.pageInfo).hasNextPage!==false || !Array.isArray(checks) ||
      checks.length!==contexts.totalCount || checks.length>30) return
  let latest=0, passed=false
  for (const raw of checks) {
    const check=row(raw)
    if (check.__typename==='CheckRun' && check.status==='COMPLETED' &&
        (check.conclusion==='SUCCESS' || check.conclusion==='SKIPPED')) {
      passed ||= check.conclusion==='SUCCESS'
    } else if (check.__typename==='StatusContext' && check.state==='SUCCESS') passed=true
    else return
    const at=sourceTime(check.__typename==='CheckRun' ? check.completedAt : check.createdAt)
    if (at===undefined || at>cutoff) return
    latest=Math.max(latest,at)
  }
  if (passed && latest>=opened) return latest
}

type Cohort = {durations:number[]; survivors:number[]; censored:number[]}
function cohort():Cohort { return {durations:[],survivors:[],censored:[]} }
function observe(group:Cohort, landmark:number, currentAge:number, merged:number|undefined, end:number) {
  if (merged===undefined) {
    if (end-landmark>=currentAge) group.censored.push(end-landmark)
  } else {
    group.durations.push(end-landmark)
    // At observation the target PR is still open. A closed PR awaiting issue closure is no match.
    if (merged-landmark>currentAge) group.survivors.push(end-landmark)
  }
}
function median(values:number[]) {
  const sorted=values.sort((a,b)=>a-b), mid=(sorted.length-1)/2
  return Math.round((sorted[Math.floor(mid)]+sorted[Math.ceil(mid)])/2)
}
function historicalRange(group:Cohort, landmark:number, issueStartedAt:number, now:number, cohort:GoalForecastRange['cohort']) {
  const samples=group.survivors.length, censored=group.censored.length
  // The CI cohort spans different issue intake times and can assign a range with no
  // supported opening-age forecast. Require five independent completed peers there.
  if (samples<(cohort==='green-head' ? 5 : 3) || censored>=samples) return
  const etaLow=landmark+Math.min(...group.survivors), etaHigh=landmark+Math.max(...group.survivors)
  const duration=completionMedian(group.survivors,group.censored)
  if (duration===undefined || landmark+duration-now>7*day) return
  return {eta:landmark+duration,etaLow,etaHigh,samples,censored,cohort,issueStartedAt}
}

export type ForecastReason='history'|'stale'|'uncertain'|'unverified'
type GoalModel = {
  goalSteps?:Steps
  repositoryMedian?:GoalForecastRange
  goalForecastReason?:ForecastReason
  goalHistoryEvidence?:GoalHistoryEvidence
  goalForecastRange?:GoalForecastRange
  goalForecast?:{percentComplete:number; eta:number; etaLow:number; etaHigh:number; samples:number}
}
/** Conditional calendar time through the exact linked issue's completed closure.
 * All intervals are observed ranges from successful completions. Unresolved peers supply
 * lower bounds only. A green-head range additionally assumes the same head goes on to merge.
 */
export function pullGoalModel(repository:string, defaultBranch:string, rawOpenPr:unknown, rawMergedNodes:unknown,
  observedAt:number, eligible:boolean, openPeers:unknown[]=[], older:readonly GoalTimeline[]=[], milestones?:{policy:GatePolicy;live:boolean;stageOnly?:boolean},olderMerges:readonly MergeTime[]=[]):GoalModel {
  const model:GoalModel={}
  if (eligible!==true || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !defaultBranch ||
      !Number.isSafeInteger(observedAt) || !Array.isArray(rawMergedNodes) || rawMergedNodes.length>goalHistoryLimit) return model
  const repo=repository.toLowerCase(), current=linked(rawOpenPr,repo,defaultBranch)
  if (!current || !openGoal(current)) return {goalForecastReason:'unverified'}
  const {pr,started,opened}=current, updated=sourceTime(pr.updatedAt)
  if (updated===undefined || updated<opened || updated>observedAt) return {goalForecastReason:'stale'}
  const atCheckpoint=checkpointAge(observedAt-opened)
  const oldIssue=observedAt-started>30*day
  if (observedAt-updated>day || oldIssue && !atCheckpoint) {
    // Freshly verified gates still describe the head while an idle PR has no time forecast.
    const steps=milestones && milestoneEstimate(pr,milestones.policy,observedAt,[],milestones.live)?.steps
    return {goalForecastReason:'stale',...(steps && {goalSteps:steps})}
  }

  const age=observedAt-opened, lead=Math.max(hour,opened-started), green=greenHeadAt(current,observedAt)
  const intake=cohort(), checked=cohort(), repositoryPeers=cohort()
  const stagePeers:Peer[]=[],goals:GoalTimeline[]=[]
  const pulls=new Set([current.prNumber]), issues=new Set([current.issueNumber])
  function add(link:Link, merged:number|undefined, end:number) {
    if (merged===undefined) observe(repositoryPeers,link.opened,age,undefined,end)
    const pastLead=Math.max(hour,link.opened-link.started)
    if (pastLead>=lead/4 && pastLead<=lead*4) observe(intake,link.opened,age,merged,end)
    if (green===undefined) return
    const pastGreen=greenHeadAt(link,merged ?? end)
    if (pastGreen!==undefined) observe(checked,pastGreen,observedAt-green,merged,end)
  }
  function unique(link:Link) {
    if (pulls.has(link.prNumber) || issues.has(link.issueNumber)) return false
    pulls.add(link.prNumber)
    issues.add(link.issueNumber)
    return true
  }

  for (const raw of rawMergedNodes) {
    const past=linked(raw,repo,defaultBranch)
    if (!past || past.pr.state!=='MERGED' || past.issue.state!=='CLOSED' || past.issue.stateReason!=='COMPLETED') continue
    const timeline=completedGoal(raw,repo,defaultBranch,observedAt)
    if (!timeline) continue
    stagePeers.push({raw,opened:past.opened,closed:timeline.closed,merged:timeline.merged})
    if (!unique(past)) return {goalForecastReason:'unverified'}
    goals.push(timeline)
    if (observedAt-timeline.closed<=180*day) observe(repositoryPeers,past.opened,age,timeline.merged,timeline.closed)
    if (observedAt-timeline.closed<=30*day) add(past,timeline.merged,timeline.closed)
  }
  for (const timeline of older) {
    if (pulls.has(timeline.pull) || issues.has(timeline.issue) || timeline.closed>observedAt || observedAt-timeline.closed>180*day) continue
    pulls.add(timeline.pull)
    issues.add(timeline.issue)
    goals.push(timeline)
    observe(repositoryPeers,timeline.opened,age,timeline.merged,timeline.closed)
  }
  for (const raw of openPeers) {
    if (raw===rawOpenPr) continue
    const peer=linked(raw,repo,defaultBranch)
    if (!peer || !openGoal(peer) || peer.opened>observedAt) continue
    if (!unique(peer)) return {goalForecastReason:'unverified'}
    stagePeers.push({raw,opened:peer.opened})
    add(peer,undefined,observedAt)
  }

  const broad=historicalRange(repositoryPeers,opened,started,observedAt,'repository')
  if (broad && age<=7*day && (!milestones?.stageOnly || atCheckpoint)) {
    const eta=opened+median([...repositoryPeers.survivors])
    if (eta-observedAt<=7*day) model.repositoryMedian={...broad,eta}
  }
  const candidate=milestones && milestoneEstimate(pr,milestones.policy,observedAt,stagePeers,milestones.live)
  if (milestones) {
    model.goalSteps=candidate?.steps ?? {basis:'steps',requiredCI:false,requiredReview:false}
    if (candidate?.steps.ci==='rework' || candidate?.steps.review==='rework') delete model.repositoryMedian
    if (candidate?.range && (!atCheckpoint || !model.repositoryMedian))
      return {...model,goalForecastRange:candidate.range}
    if ((milestones.stageOnly && !candidate?.range) || candidate?.steps.ci==='rework' || candidate?.steps.review==='rework')
      return {goalSteps:model.goalSteps,goalForecastReason:'history'}
  }
  if (intake.durations.length) model.goalHistoryEvidence={
    completed:intake.durations.length,stillOpenAtAge:intake.survivors.length,censored:intake.censored.length,
    issueStartedAt:started,prOpenedAt:opened,
    shortestPrToCloseMs:Math.min(...intake.durations),longestPrToCloseMs:Math.max(...intake.durations)
  }
  const checkedRange=green===undefined ? undefined : historicalRange(checked,green,started,observedAt,'green-head')
  if (broad && model.repositoryMedian && atCheckpoint) {
    const author=row(pr.author).login
    const merges=new Map<number,MergeTime>()
    for (const raw of rawMergedNodes) {
      const p=mergeTime(raw,repo,defaultBranch,observedAt)
      if (p) merges.set(p.pull,p)
    }
    for (const p of olderMerges) if (!merges.has(p.pull)) merges.set(p.pull,p)
    const state=checkpointState(checkpointTrace(pr),observedAt)
    const forecast=checkpointEstimate({pull:current.prNumber,opened,started,reviewed:state.reviewed,draft:typeof pr.isDraft==='boolean' ? pr.isDraft : undefined,
      author:typeof author==='string' ? author.toLowerCase() : undefined},
      goals,[...merges.values()],observedAt,candidate?.gateFactor,
      broad.censored ? broad.eta-observedAt : undefined)
    if (forecast) return {...model,goalForecastRange:{...forecast,cohort:'checkpoint',issueStartedAt:started,censored:broad.censored}}
  }
  if (candidate?.range || checkedRange) return {...model,goalForecastRange:candidate?.range ?? checkedRange}
  if (oldIssue) return {goalSteps:model.goalSteps,goalForecastReason:'stale'}
  const range=historicalRange(intake,opened,started,observedAt,'similar-intake')
  if (range && age<=7*day && range.samples>=intake.durations.length/4) {
    // Bound the empirical median by putting each unresolved peer at its last observed age
    // and then beyond every completion. Emit a point only when both placements agree.
    const low=median([...intake.survivors,...intake.censored])
    const high=median([...intake.survivors,...intake.censored.map(()=>Infinity)])
    if (low===high) {
      const eta=opened+low
      model.goalForecast={percentComplete:Math.floor(100*(observedAt-started)/(eta-started)),eta,
        etaLow:range.etaLow,etaHigh:range.etaHigh,samples:range.samples}
    } else model.goalForecastRange=range
  }
  const narrow=model.goalForecast ?? model.goalForecastRange
  // When the matched cohort is too sparse for an independent forecast, blend its
  // observed duration with the broader repository estimate. Each issue counts once.
  if (broad && age<=7*day && !narrow) {
    const local=completionMedian(intake.survivors,intake.censored) ??
      (!intake.censored.length && intake.survivors.length ? median([...intake.survivors]) : undefined)
    if (local!==undefined) {
      const weight=intake.survivors.length/(intake.survivors.length+5)
      broad.eta=Math.round(weight*(opened+local)+(1-weight)*broad.eta)
    }
    if (broad.eta-observedAt<=7*day) {
      delete model.goalForecast
      model.goalForecastRange=broad
    }
  }
  if (!model.goalForecast && !model.goalForecastRange)
    model.goalForecastReason=repositoryPeers.survivors.length<3 ? 'history' : 'uncertain'
  return model
}

export function pullGoalForecast(repository:string, defaultBranch:string, rawOpenPr:unknown, rawMergedNodes:unknown,
  observedAt:number, eligible:boolean) {
  return pullGoalModel(repository,defaultBranch,rawOpenPr,rawMergedNodes,observedAt,eligible).goalForecast
}
