import { sourceTime } from './activity-time.ts'
import { completionMedian } from './completion-median.ts'
import { goalHistoryLimit } from './pull-goal.ts'
import { milestoneEstimate, type GatePolicy, type Peer, type Steps } from './pr-milestones.ts'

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
export type PullMergeEstimate = {prOpenedAt:number; eta:number; samples:number; etaLow?:number; etaHigh?:number; censored?:number; nonMerges?:number}

/** Released same-age median retained for comparisons. The caller certifies a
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
      !Array.isArray(rawOpenNodes)) return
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

  const duration=completionMedian(durations,unresolved)
  if (duration===undefined || duration-age>7*day) return
  return {prOpenedAt,eta:prOpenedAt+duration,samples:durations.length}
}

export type PullMergeReason = 'unverified'|'stale'|'blocked'|'rework'|'overdue'|'outside-horizon'|'history'|'uncertain'
export type PullMergeCI = 'unknown'|'not-required'|'pending'|'passed'|'failed'
export type PullMergeModel = {
  prMergeForecast?:PullMergeEstimate
  prMergeForecastShadow?:PullMergeEstimate
  prMergeForecastGateShadow?:PullMergeEstimate
  prMergeForecastReason?:PullMergeReason
  prMergeCi?:PullMergeCI
  prMergeSteps?:Steps
  prMergeBasePull?:number
}

function intake(pr:Row) {
  const {totalCount,nodes}=row(pr.goalIssue)
  if (typeof totalCount==='number' && Number.isSafeInteger(totalCount) && totalCount>=0 &&
      Array.isArray(nodes) && nodes.length===Math.min(totalCount,1)) return totalCount===0 ? 'ordinary' : 'linked'
}

const horizon=7*day
type Outcome={duration:number;kind:'merge'|'closed'|'open'}

// Competing-risk incidence from the age landmark. Closed-unmerged peers leave
// the risk set without adding merge probability. Open peers are censored.
function shadowQuantiles(outcomes:Outcome[]) {
  const timeline=new Map<number,{merge:number;closed:number;open:number}>()
  for (const {duration,kind} of outcomes) {
    const counts=timeline.get(duration) ?? {merge:0,closed:0,open:0}
    counts[kind]++
    timeline.set(duration,counts)
  }
  let risk=outcomes.length, survives=1, incidence=0
  const curve:{duration:number;incidence:number}[]=[]
  for (const [duration,counts] of [...timeline].sort(([a],[b])=>a-b)) {
    incidence+=survives*counts.merge/risk
    if (counts.merge) curve.push({duration,incidence})
    survives*=1-(counts.merge+counts.closed)/risk
    risk-=counts.merge+counts.closed+counts.open
  }
  if (!incidence) return
  return [0.1,0.5,0.9].map(p=>curve.find(point=>point.incidence>=incidence*p)!.duration)
}

export function pullMergeModel(raw:unknown, merged:unknown, open:unknown[], closed:unknown, repository:string,
  defaultBase:string, observedAt:number, policy:GatePolicy, evidence:{checks:string;review:string}):PullMergeModel {
  const pr=row(raw), result:PullMergeModel={}
  const reject=(reason:PullMergeReason):PullMergeModel=>({...result,prMergeForecastReason:reason})
  const sha=typeof pr.headRefOid==='string' && /^[a-f0-9]{40}$/.test(pr.headRefOid)
  const opened=sourceTime(pr.createdAt), updated=sourceTime(pr.updatedAt)
  if (!sha || !positiveNumber(pr.number) || pr.state!=='OPEN' || pr.mergedAt!==null ||
      !validRef(pr.baseRefName) || !validRef(pr.headRefName) || pr.headRefName===pr.baseRefName ||
      repositoryName(pr.repository)!==repository || repositoryName(pr.headRepository)!==repository || pr.isCrossRepository!==false ||
      typeof pr.isDraft!=='boolean' || !Number.isSafeInteger(observedAt)) return reject('unverified')
  const references=completeNodes(pr.closingIssuesReferences,10), kind=intake(pr)
  if (!references || !kind || references.length!==row(pr.goalIssue).totalCount) return reject('unverified')
  const sameRepository=(p:Row)=>repositoryName(p.repository)===repository && p.isCrossRepository===false
  const stack=open.map(row).filter(p=>sameRepository(p) && repositoryName(p.headRepository)===repository &&
    p.headRefName===pr.baseRefName && p.state==='OPEN' && p.mergedAt===null && positiveNumber(p.number))
  if (pr.baseRefName!==defaultBase && stack.length===1) result.prMergeBasePull=stack[0].number as number

  const peers:Peer[]=[], outcomes:Outcome[]=[], matches:number[]=[], waiting:number[]=[]
  const seen=new Set<number>()
  let completed=0, foundCurrent=false
  const age=opened===undefined ? 0 : observedAt-opened
  function comparable(p:Row) {
    return sameRepository(p) && p.baseRefName===pr.baseRefName && intake(p)===kind
  }
  for (const input of open) {
    const p=row(input)
    if (!positiveNumber(p.number) || seen.has(p.number) || p.state!=='OPEN' || p.mergedAt!==null ||
        repositoryName(p.repository)!==repository || !validRef(p.baseRefName) || typeof p.isCrossRepository!=='boolean')
      return reject('unverified')
    seen.add(p.number)
    if (p.number===pr.number) {
      if (p.baseRefName!==pr.baseRefName || p.headRefName!==pr.headRefName || p.headRefOid!==pr.headRefOid ||
          sourceTime(p.createdAt)!==opened) return reject('unverified')
      foundCurrent=true
      continue
    }
    if (!sameRepository(p) || p.baseRefName!==pr.baseRefName) continue
    const links=completeNodes(p.closingIssuesReferences,10)
    if (!links || !intake(p) || links.length!==row(p.goalIssue).totalCount) return reject('unverified')
    if (!comparable(p)) continue
    const start=sourceTime(p.createdAt)
    if (start===undefined || start>observedAt) return reject('unverified')
    peers.push({raw:p,opened:start})
    if (observedAt-start>=age) {
      waiting.push(observedAt-start)
      outcomes.push({kind:'open',duration:observedAt-start})
    }
  }
  if (!foundCurrent) return reject('unverified')

  for (const [items,state] of [[merged,'MERGED'],[closed,'CLOSED']] as const) {
    if (!Array.isArray(items) || items.length>goalHistoryLimit) continue
    for (const item of items) {
      const p=row(item)
      if (!comparable(p) || p.state!==state || (state==='CLOSED' && p.mergedAt!==null)) continue
      const start=sourceTime(p.createdAt), end=sourceTime(state==='MERGED' ? p.mergedAt : p.closedAt)
      if (start===undefined || end===undefined || end<=start || end>observedAt || observedAt-end>30*day) continue
      if (!positiveNumber(p.number) || seen.has(p.number)) return reject('unverified')
      seen.add(p.number)
      if (state==='MERGED') {
        completed++
        peers.push({raw:p,opened:start,closed:end,merged:end})
      }
      if (end-start<=age) continue
      if (state==='MERGED') matches.push(end-start)
      outcomes.push({kind:state==='MERGED' ? 'merge' : 'closed',duration:end-start})
    }
  }

  const commits=row(pr.commits).nodes
  const commit=row(Array.isArray(commits) && commits.length===1 && row(commits[0]).commit)
  const currentHead=commit.oid===pr.headRefOid
  const milestone=milestoneEstimate(pr,policy,observedAt,peers)
  const steps:Steps=milestoneEstimate(pr,policy,observedAt,[])?.steps ?? {
    basis:'steps',requiredCI:policy.known && policy.checks.length>0,
    requiredReview:policy.known && (policy.approvals>0 || policy.specialReview)
  }
  const checked=ordinaryChecks(pr)
  const ci:PullMergeCI=steps.ci==='rework' || currentHead && evidence.checks==='FAILURE' ? 'failed' :
    checked && steps.ci!=='unknown' && (steps.ci==='waiting' || evidence.checks==='PENDING') ? 'pending' :
    checked && steps.ci!=='unknown' && ['SUCCESS','SOME_SKIPPED'].includes(evidence.checks) ? 'passed' :
    currentHead && commit.statusCheckRollup===null && policy.known && !steps.requiredCI ? 'not-required' : 'unknown'
  result.prMergeCi=ci
  if (ci==='not-required') delete steps.ci
  else steps.ci=ci==='failed' ? 'rework' : ci==='passed' ? 'passed' : ci==='pending' ? 'waiting' : 'unknown'
  if (evidence.review==='CHANGES_REQUESTED') steps.review='rework'
  else if (evidence.review==='REVIEW_REQUIRED') steps.review='waiting'
  else if (evidence.review==='APPROVED') steps.review='passed'
  if (ci==='unknown' && steps.requiredCI) {
    delete steps.remaining
    delete steps.passedChecks
    delete steps.totalChecks
    delete steps.checkPattern
  }
  result.prMergeSteps=steps

  if (ci==='failed' || steps.review==='rework') return reject('rework')
  if (pr.mergeable==='CONFLICTING' || pr.isDraft || ['BEHIND','DIRTY','DRAFT'].includes(String(pr.mergeStateStatus)) ||
      pr.mergeStateStatus==='BLOCKED' && ci!=='pending' && steps.review!=='waiting') return reject('blocked')
  if (opened===undefined || updated===undefined || updated<opened || updated>observedAt || observedAt-updated>day)
    return reject('stale')
  if (!currentHead || pr.mergeable!=='MERGEABLE' ||
      !['CLEAN','UNSTABLE','BLOCKED'].includes(String(pr.mergeStateStatus)) || !ordinaryReviews(pr) || evidence.review==='UNKNOWN')
    return reject('unverified')

  function range(duration:number,low:number,high:number,samples:number,censored:number):PullMergeEstimate {
    return {prOpenedAt:opened!,eta:opened!+duration,etaLow:opened!+low,etaHigh:opened!+high,samples,censored}
  }
  const bounded=outcomes.filter(o=>o.duration<=age+30*day)
  const sampleCount=bounded.filter(o=>o.kind==='merge').length
  const shadow=sampleCount>=2 && shadowQuantiles(bounded)
  if (shadow && shadow[1]-age<=horizon)
    result.prMergeForecastShadow={...range(shadow[1],shadow[0],shadow[2],sampleCount,bounded.filter(o=>o.kind==='open').length),
      nonMerges:bounded.filter(o=>o.kind==='closed').length}
  if (milestone?.range) {
    const {eta,etaLow,etaHigh,samples,censored}=milestone.range
    result.prMergeForecastGateShadow={prOpenedAt:opened,eta,etaLow,etaHigh,samples,censored}
  }
  if (age>horizon) return reject('outside-horizon')
  if (completed>=3 && !matches.length) return reject('overdue')
  if (matches.length<3) return reject('history')
  if (matches.length<completed/4) return reject('uncertain')
  const duration=completionMedian(matches,waiting)
  if (duration===undefined) return reject('uncertain')
  if (duration-age>horizon) return reject('outside-horizon')
  return {...result,prMergeForecast:range(duration,Math.min(...matches),Math.max(...matches),matches.length,waiting.length)}
}
