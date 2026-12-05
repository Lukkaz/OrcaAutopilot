import { sourceTime } from './activity-time.ts'
import { completionMedian } from './completion-median.ts'

export type GoalBranch = {branch:string; issue:number}
export type PrePrPrediction = GoalBranch & {
  startedAt:number; eta:number; basis:'branches'|'issues'|'baseline'|'initial'; samples:number
}
type Revision=Pick<PrePrPrediction,'basis'|'samples'|'eta'> & {at:number}
export type PrePrRecord = PrePrPrediction & {closedAt?:number;revision?:Revision}
export function lastPrePrEstimate(record:PrePrRecord):PrePrDisplay {
  const {issue,branch,startedAt,eta,basis,samples,revision}=record
  return revision ? {issue,branch,startedAt,eta:revision.eta,basis:revision.basis,samples:revision.samples,revised:true} :
    {issue,branch,startedAt,eta,basis,samples}
}
export type PrePrDisplay = PrePrPrediction & {revised?:true}
export type PrePrAccuracy = {pending:number; completed:number; medianErrorMs?:number; latest?:PrePrRecord}
export type PrePrRead = {
  branchNames?:string[]
  journal?:{records:import('./pr-forecast-journal.ts').IssuedForecast[];save:(rows:import('./pr-forecast-journal.ts').IssuedForecast[])=>Promise<void>}
  archive?:{milestones?:import('./milestone-observations.ts').MilestoneCache;cursor?:string;at?:number;rows?:import('./pull-goal.ts').GoalTimeline[];checkpoint?:import('./checkpoint-eta.ts').CheckpointHistory}
  branches:GoalBranch[]; records:PrePrRecord[]; repositoryId:string; viewerId:string
  save:(records:PrePrRecord[])=>Promise<void>
}

const minute=60_000
export const pendingLimit=32
const completedLimit=64
const positive=(value:unknown):value is number=>typeof value==='number' && Number.isSafeInteger(value) && value>0

export function readPrePrRecords(raw:unknown):PrePrRecord[] {
  if (raw==null) return []
  if (!Array.isArray(raw) || raw.length>pendingLimit+completedLimit || !raw.every(r=>r &&
      typeof r.branch==='string' && r.branch.length>0 && r.branch.length<=255 && positive(r.issue) &&
      positive(r.startedAt) && positive(r.eta) && r.eta>r.startedAt &&
      ['branches','issues','baseline','initial'].includes(r.basis) && Number.isSafeInteger(r.samples) && r.samples>=0 &&
      (r.revision===undefined || r.revision && positive(r.revision.at) && r.revision.at>=r.startedAt &&
        positive(r.revision.eta) && r.revision.eta>r.revision.at && ['branches','issues','baseline'].includes(r.revision.basis) &&
        Number.isSafeInteger(r.revision.samples) && r.revision.samples>=3) &&
      (r.closedAt===undefined || positive(r.closedAt) && r.closedAt>=r.startedAt)))
    throw new Error('Invalid saved pre-PR predictions.')
  return raw
}

export function forecastFields({branches,records}:PrePrRead) {
  const issues=new Set([...records.filter(r=>!r.closedAt),...branches].map(r=>r.issue))
  const fields=[...issues].map(n=>{
    if (!positive(n)) throw new Error('Invalid forecast issue.')
    return 'forecastIssue'+n+':issue(number:'+n+'){number createdAt state stateReason closedAt issueDependenciesSummary{blockedBy} closedByPullRequestsReferences(first:1){totalCount}}'
  })
  for (const [index,row] of branches.entries()) fields.push('forecastHead'+index+
    ':pullRequests(first:1,states:[OPEN],headRefName:'+JSON.stringify(row.branch)+'){totalCount}')
  return fields.join('\n')
}

function median(values:number[]) {
  const sorted=[...values].sort((a,b)=>a-b)
  return Math.round((sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2)
}

type IssueSample={ageAtPull:number; duration:number}
type Observation={number?:number;createdAt?:string;closedAt?:string|null;state?:string;stateReason?:string|null;
  issueDependenciesSummary?:{blockedBy?:number};closedByPullRequestsReferences?:{totalCount?:number}}

export function scorePrePr(read:PrePrRead, observations:Map<number,Observation>, clearHeads:Set<string>,
    samples:IssueSample[], now:number, base:string) {
  let records:PrePrRecord[]=[]
  for (const record of read.records) {
    const issue=observations.get(record.issue)
    if (record.closedAt || issue?.state!=='CLOSED') { records.push(record); continue }
    const finish=sourceTime(issue.closedAt)
    if (finish===undefined || finish<record.startedAt || finish>now) { records.push(record); continue }
    if (issue.stateReason==='COMPLETED') records.push({...record,closedAt:finish})
    else if (issue.stateReason!=='NOT_PLANNED' && issue.stateReason!=='DUPLICATE') records.push(record)
  }
  const finished=records.filter(r=>r.closedAt).sort((a,b)=>b.closedAt!-a.closedAt!).slice(0,completedLimit)
  records=records.filter(r=>!r.closedAt)
  const predictions:PrePrDisplay[]=[]
  // Multiple worktrees can target one issue. Give each historical goal one vote.
  const branchDurations=new Map<number,number>()
  for (const row of [...finished].sort((a,b)=>a.startedAt-b.startedAt))
    if (!branchDurations.has(row.issue)) branchDurations.set(row.issue,row.closedAt!-row.startedAt)
  for (const {issue,branch} of read.branches) {
    const goal=observations.get(issue)
    const created=sourceTime(goal?.createdAt)
    if (!base || base===branch || !clearHeads.has(branch) || goal?.state!=='OPEN' || goal.stateReason!==null ||
        goal.closedByPullRequestsReferences?.totalCount!==0 || goal.issueDependenciesSummary?.blockedBy!==0 ||
        created===undefined || created>now) continue
    const original=records.find(r=>r.issue===issue && r.branch===branch)
    const last=original && lastPrePrEstimate(original)
    if (last && last.eta>now) { predictions.push(last); continue }
    if (!original && records.length>=pendingLimit) continue
    // GitHub closure timestamps have second precision. Keep predictions anchored to a
    // landmark so refreshing an overdue estimate cannot slide it forward indefinitely.
    const startedAt=original?.startedAt ?? Math.floor(now/1000)*1000
    const elapsed=now-startedAt
    const branchTimes=[...branchDurations].filter(([id,d])=>id!==issue && d>elapsed).map(([,d])=>d)
    const unresolved=new Map<number,number>()
    for (const pending of records) if (pending.issue!==issue && !branchDurations.has(pending.issue) && now-pending.startedAt>=elapsed)
      unresolved.set(pending.issue,Math.max(unresolved.get(pending.issue) ?? 0,now-pending.startedAt))
    const learned=completionMedian(branchTimes,[...unresolved.values()])
    const matched=samples.filter(s=>s.ageAtPull>now-created).map(s=>s.duration)
    const baseline=samples.filter(s=>s.duration>elapsed).map(s=>s.duration)
    let basis:PrePrPrediction['basis']='initial', count=0, eta=startedAt+60*minute
    if (learned!==undefined) {
      basis='branches'; count=branchTimes.length; eta=startedAt+learned
    } else if (matched.length>=3) {
      basis='issues'; count=matched.length; eta=created+median(matched)
    } else if (baseline.length>=3) {
      // Old backlog items may have no age-matched peers. Anchor this looser
      // repository baseline to first observed work instead of issue creation.
      basis='baseline'; count=baseline.length; eta=startedAt+median(baseline)
    } else if (original) {
      predictions.push(last!)
      continue
    }
    const prediction={issue,branch,startedAt,eta,basis,samples:count}
    if (!original) records.push(prediction)
    else records[records.indexOf(original)]={...original,revision:{eta,basis,samples:count,at:now}}
    predictions.push(original ? {...prediction,revised:true} : prediction)
  }
  const accuracy:PrePrAccuracy={completed:finished.length,pending:records.length}
  if (finished.length) {
    accuracy.medianErrorMs=median(finished.map(r=>Math.abs(r.closedAt!-r.eta)))
    accuracy.latest=finished[0]
  }
  return {records:[...records,...finished],predictions,accuracy}
}
