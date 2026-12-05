import { sourceTime } from './activity-time.ts'
import { completionMedian } from './completion-median.ts'
import { goalHistoryLimit } from './pull-goal.ts'

type Row = Record<string, unknown>
function row(value:unknown):Row {
  return value && typeof value==='object' && !Array.isArray(value) ? value as Row : {}
}
function repositoryName(value:unknown) {
  const name=row(value).nameWithOwner
  if (typeof name==='string' && /^[\w.-]+\/[\w.-]+$/.test(name)) return name.toLowerCase()
}
function positiveNumber(value:unknown):value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>0
}
function completeNodes(value:unknown, limit:number) {
  const {nodes,pageInfo}=row(value)
  if (row(pageInfo).hasNextPage===false && Array.isArray(nodes) && nodes.length<=limit) return nodes
}
function validRef(value:unknown):value is string {
  return typeof value==='string' && value.length>0 && value.length<=255 && !/\s/.test(value)
}
function unlinked(pr:Row) {
  const {totalCount,nodes}=row(pr.goalIssue)
  return totalCount===0 && Array.isArray(nodes) && nodes.length===0
}

// Verify that the rollup belongs to this head. A running check is part of the
// observed PR lifecycle, but a failed context can coexist with a pending rollup.
function ordinaryChecks(pr:Row) {
  const commits=row(pr.commits).nodes
  if (typeof pr.headRefOid!=='string' || !/^[a-f0-9]{40}$/.test(pr.headRefOid) ||
      !Array.isArray(commits) || commits.length!==1) return false
  const commit=row(row(commits[0]).commit), rollup=row(commit.statusCheckRollup)
  const contexts=completeNodes(rollup.contexts,30)
  if (commit.oid!==pr.headRefOid || !['SUCCESS','PENDING','EXPECTED'].includes(String(rollup.state)) ||
      !contexts?.length || contexts.length!==row(rollup.contexts).totalCount) return false
  let running=false, passed=false
  for (const raw of contexts) {
    const check=row(raw)
    if (check.__typename==='StatusContext') {
      if (check.state==='SUCCESS') passed=true
      else if (check.state==='EXPECTED' || check.state==='PENDING') running=true
      else return false
    } else if (check.__typename==='CheckRun') {
      if (check.status==='COMPLETED') {
        if (check.conclusion==='SUCCESS') passed=true
        else if (check.conclusion!=='SKIPPED' && check.conclusion!=='NEUTRAL') return false
      } else if (check.conclusion===null && ['REQUESTED','QUEUED','IN_PROGRESS','PENDING','WAITING'].includes(String(check.status))) running=true
      else return false
    } else return false
  }
  return rollup.state==='SUCCESS' ? passed && !running : running
}

function ordinaryReviews(pr:Row) {
  if (pr.reviewDecision!==null && pr.reviewDecision!=='APPROVED' && pr.reviewDecision!=='REVIEW_REQUIRED') return false
  return [pr.latestReviews,pr.latestOpinionatedReviews].every(page=>completeNodes(page,20)?.every(raw=>{
    const review=row(raw), actor=row(review.author)
    if ((actor.__typename!=='User' && actor.__typename!=='Bot') || typeof actor.login!=='string' || !actor.login) return false
    if (review.state==='PENDING' || review.state==='DISMISSED') return true
    const oid=row(review.commit).oid
    return (review.state==='COMMENTED' || review.state==='APPROVED') && typeof oid==='string' && /^[a-f0-9]{40}$/.test(oid)
  }))
}

const day=86_400_000
export type PullMergeEstimate = {prOpenedAt:number; eta:number; etaLow:number; etaHigh:number; samples:number}

/** Conditional calendar time from PR creation to merge. The caller certifies a
 * complete open window and a unique active head before exposing this estimate.
 * Only same-base, same-repository PRs with the same (unlinked) intake qualify.
 */
export function estimatePullMerge(rawOpenPr:unknown, rawMergedNodes:unknown, rawOpenNodes:unknown,
  repository:unknown, observedAt:number):PullMergeEstimate|undefined {
  // Exact base names distinguish default and stacked targets without guessing
  // the default's name or pooling unrelated integration branches.
  const repo=repositoryName(typeof repository==='string' ? {nameWithOwner:repository} : repository), pr=row(rawOpenPr)
  if (!repo || !validRef(pr.baseRefName) ||
      !Number.isSafeInteger(observedAt) || !Array.isArray(rawMergedNodes) || rawMergedNodes.length>goalHistoryLimit ||
      !Array.isArray(rawOpenNodes) || rawOpenNodes.length>30) return
  function comparable(pull:Row) {
    return repositoryName(pull.repository)===repo && pull.isCrossRepository===false &&
      pull.baseRefName===pr.baseRefName && unlinked(pull)
  }
  const prOpenedAt=sourceTime(pr.createdAt), updated=sourceTime(pr.updatedAt)
  if (!comparable(pr) || completeNodes(pr.closingIssuesReferences,10)?.length!==0 ||
      !positiveNumber(pr.number) || repositoryName(pr.headRepository)!==repo ||
      !validRef(pr.headRefName) || pr.headRefName===pr.baseRefName ||
      pr.state!=='OPEN' || pr.mergedAt!==null || pr.isDraft!==false || pr.mergeable!=='MERGEABLE' ||
      !['CLEAN','UNSTABLE'].includes(String(pr.mergeStateStatus)) || !ordinaryChecks(pr) || !ordinaryReviews(pr) ||
      prOpenedAt===undefined || updated===undefined || updated<prOpenedAt || updated>observedAt ||
      observedAt-updated>day || observedAt-prOpenedAt>7*day) return

  const age=observedAt-prOpenedAt, durations:number[]=[], unresolved:number[]=[]
  const seen=new Set<number>()
  let completed=0
  for (const raw of rawMergedNodes) {
    const past=row(raw)
    if (!comparable(past) || past.state!=='MERGED') continue
    const start=sourceTime(past.createdAt), end=sourceTime(past.mergedAt)
    if (start===undefined || end===undefined || end<=start || end>observedAt || observedAt-end>30*day) continue
    if (!positiveNumber(past.number) || seen.has(past.number)) return
    seen.add(past.number)
    completed++
    if (end-start>age) durations.push(end-start)
  }
  if (durations.length<3 || durations.length<completed/4) return
  let foundCurrent=false
  for (const raw of rawOpenNodes) {
    const peer=row(raw)
    if (!positiveNumber(peer.number) || seen.has(peer.number) ||
        peer.state!=='OPEN' || peer.mergedAt!==null || !validRef(peer.baseRefName) ||
        repositoryName(peer.repository)!==repo || typeof peer.isCrossRepository!=='boolean') return
    seen.add(peer.number)
    if (peer.isCrossRepository || peer.baseRefName!==pr.baseRefName) continue
    const references=completeNodes(peer.closingIssuesReferences,10), goal=row(peer.goalIssue)
    if (!references || goal.totalCount!==references.length || !Array.isArray(goal.nodes) ||
        goal.nodes.length!==Math.min(references.length,1)) return
    if (references.length) continue
    const start=sourceTime(peer.createdAt)
    if (start===undefined || start>observedAt) return
    if (peer.number===pr.number) {
      if (start!==prOpenedAt || peer.headRefName!==pr.headRefName || peer.headRefOid!==pr.headRefOid) return
      foundCurrent=true
    } else if (observedAt-start>=age) unresolved.push(observedAt-start)
  }
  if (!foundCurrent) return

  // Bound the central half of the surviving cohort. For the lower quartile,
  // place unresolved peers at their current ages. For the upper quartile,
  // their eventual merges could be later than every measured outcome.
  durations.sort((a,b)=>a-b)
  const lower=[...durations,...unresolved].sort((a,b)=>a-b)
  const high=durations[Math.ceil(0.75*lower.length)-1]
  if (high===undefined || prOpenedAt+high-observedAt>7*day) return
  const low=lower[Math.ceil(0.25*lower.length)-1]
  const duration=completionMedian(durations,unresolved)
  if (duration===undefined) return
  return {prOpenedAt,eta:prOpenedAt+duration,etaLow:prOpenedAt+low,etaHigh:prOpenedAt+high,samples:durations.length}
}
