import {createHash} from 'node:crypto'
import {sourceTime} from './activity-time.ts'
import {completionMedian} from './completion-median.ts'

type Row=Record<string,unknown>
const obj=(v:unknown):Row=>v && typeof v==='object' && !Array.isArray(v) ? v as Row : {}
const rows=(v:unknown):Row[]=>Array.isArray(v) ? v.map(obj) : []
const sha=(v:unknown):v is string=>typeof v==='string' && /^[a-f0-9]{40}$/i.test(v)
const day=86_400_000
type Check={name:string;app?:number}
export type GatePolicy={checks:Check[];approvals:number;known:boolean;specialReview:boolean}
type State='passed'|'waiting'|'rework'|'unknown'
type Gate={state:State;at?:number}
export type Steps={policyKey?:string;ci?:State;review?:State;requiredCI:boolean;requiredReview:boolean;passedChecks?:number;totalChecks?:number;checkPattern?:string;remaining?:number;basis:'history'|'steps'}
export type Peer={raw:unknown;opened:number;closed?:number;merged?:number}
const median=(v:number[])=>{const s=[...v].sort((a,b)=>a-b);return (s[(s.length-1)>>1]+s[s.length>>1])/2}

export function gatePolicy(raw:unknown):GatePolicy {
  const base=obj(raw), classic=obj(base.branchProtectionRule), legacy=obj(base.refUpdateRule), rules=obj(base.rules)
  const policy:GatePolicy={checks:[],approvals:0,specialReview:false,known:!!raw &&
    Object.hasOwn(base,'branchProtectionRule') && Object.hasOwn(base,'refUpdateRule') &&
    obj(rules.pageInfo).hasNextPage===false && Array.isArray(rules.nodes)}
  function add(name:unknown,id?:unknown) {
    if (typeof name!=='string' || !name) {policy.known=false;return}
    const app=typeof id==='number' && id>0 ? id : undefined
    if (!policy.checks.some(c=>c.name===name && c.app===app)) policy.checks.push({name,app})
  }
  function approvals(n:unknown) {
    if (typeof n==='number' && Number.isSafeInteger(n) && n>=0) policy.approvals=Math.max(policy.approvals,n)
    else policy.known=false
  }
  if (classic.requiresStatusChecks===true) {
    if (!Array.isArray(classic.requiredStatusChecks)) policy.known=false
    for (const c of rows(classic.requiredStatusChecks)) add(c.context,obj(c.app).databaseId)
  } else if (!base.branchProtectionRule && Array.isArray(legacy.requiredStatusCheckContexts)) {
    if (legacy.requiredStatusCheckContexts.length) policy.known=false // This view omits check app bindings.
    for (const name of legacy.requiredStatusCheckContexts) add(name)
  }
  if (classic.requiresApprovingReviews) approvals(classic.requiredApprovingReviewCount)
  else if (legacy.requiredApprovingReviewCount!=null) approvals(legacy.requiredApprovingReviewCount)
  policy.specialReview=!!(classic.requiresCodeOwnerReviews || legacy.requiresCodeOwnerReviews || classic.requireLastPushApproval)
  for (const rule of rows(rules.nodes)) {
    const p=obj(rule.parameters)
    if (rule.type==='REQUIRED_STATUS_CHECKS') {
      if (!Array.isArray(p.requiredStatusChecks)) policy.known=false
      for (const c of rows(p.requiredStatusChecks)) add(c.context,c.integrationId)
    }
    if (rule.type==='PULL_REQUEST') {
      approvals(p.requiredApprovingReviewCount)
      policy.specialReview ||= !!(p.requireLastPushApproval || p.requireCodeOwnerReview || Array.isArray(p.requiredReviewers) && p.requiredReviewers.length)
    }
    if (rule.type==='WORKFLOWS' || rule.type==='REQUIRED_WORKFLOW_STATUS_CHECKS') policy.known=false
  }
  // An app-bound check also satisfies a generic rule for the same context.
  const bound=new Set(policy.checks.filter(c=>c.app).map(c=>c.name))
  policy.checks=policy.checks.filter(c=>c.app || !bound.has(c.name))
    .sort((a,b)=>a.name.localeCompare(b.name,'en') || (a.app ?? 0)-(b.app ?? 0))
  return policy
}

function gates(pr:Row,policy:GatePolicy,at:number,live:boolean) {
  const page=obj(pr.milestoneCommits), commits=rows(page.nodes).map(n=>obj(n.commit))
  const reviews=obj(pr.milestoneReviews), events=obj(pr.milestoneHeadEvents)
  if (!commits.length || !sha(pr.headRefOid) || commits.at(-1)?.oid!==pr.headRefOid) return
  const head=commits.at(-1)!
  const decisions=rows(reviews.nodes).filter(r=>{const t=sourceTime(r.submittedAt);return t!==undefined && t<=at})
  if (!live) {
    // A push to the repository does not establish when a PR pointed to that SHA.
    if (obj(events.pageInfo).hasNextPage!==false || !Array.isArray(events.nodes) || events.nodes.length) return
    if (page.totalCount!==1 && !decisions.some(r=>obj(r.commit).oid===head.oid)) return
  }
  const rollup=obj(head.statusCheckRollup), contexts=obj(rollup.contexts), all=rows(contexts.nodes)
  const complete=Array.isArray(contexts.nodes) && contexts.totalCount===all.length && obj(contexts.pageInfo).hasNextPage===false
  function check(c:Row):Gate|undefined {
    const run=c.__typename==='CheckRun'
    const start=sourceTime(run ? c.startedAt : c.createdAt), end=sourceTime(run ? c.completedAt : c.createdAt)
    if (!live && (start===undefined || start>at) && (end===undefined || end>at)) return
    if (run && (c.status!=='COMPLETED' || end===undefined || end>at)) return {state:'waiting'}
    const value=run ? c.conclusion : c.state
    if (['SUCCESS','NEUTRAL','SKIPPED'].includes(String(value))) return {state:'passed',at:end}
    if (['FAILURE','ERROR','CANCELLED','ACTION_REQUIRED','TIMED_OUT','STARTUP_FAILURE','STALE'].includes(String(value))) return {state:'rework',at:end}
    return {state:'waiting'}
  }
  const observed=all.filter(c=>check(c))
  let ci:Gate|undefined, checks:Gate[]=[]
  if (policy.checks.length || observed.length) {
    const items:Gate[]=policy.checks.length ? policy.checks.map(rule=>{
      const named=observed.filter(c=>(c.name ?? c.context)===rule.name)
      if (rule.app && named.some(c=>obj(obj(c.checkSuite).app).databaseId==null)) return {state:'unknown'}
      const matches=named.filter(c=>!rule.app || obj(obj(c.checkSuite).app).databaseId===rule.app)
      return matches.length===1 ? check(matches[0])! : {state:matches.length || !complete ? 'unknown' : 'waiting'}
    }) : observed.map(c=>check(c)!)
    if (policy.checks.length) checks=items.map(c=>!complete && c.state==='passed' ? {state:'unknown'} : c)
    const state=items.some(c=>c.state==='rework') ? 'rework' : !complete || items.some(c=>c.state==='unknown') ? 'unknown' :
      items.some(c=>c.state==='waiting') ? 'waiting' : 'passed'
    ci={state,at:state==='passed' && items.every(c=>c.at!==undefined) ? Math.max(...items.map(c=>c.at!)) : undefined}
  }
  let review:Gate|undefined
  const actor=obj(pr.author).login
  const latest=new Map<string,Row>()
  for (const r of decisions.sort((a,b)=>sourceTime(a.submittedAt)!-sourceTime(b.submittedAt)!)) {
    const author=obj(r.author)
    if (typeof author.login!=='string' || author.__typename==='Bot' || typeof actor!=='string' ||
        author.login.toLowerCase()===actor.toLowerCase() || obj(r.commit).oid!==head.oid) continue
    if (['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(String(r.state))) latest.set(author.login.toLowerCase(),r)
  }
  const requiredReview=policy.approvals>0 || policy.specialReview
  const opinions=[...latest.values()]
  const unverifiedVote=requiredReview && opinions.some(r=>typeof r.authorCanPushToRepository!=='boolean')
  const votes=opinions.filter(r=>!requiredReview || r.authorCanPushToRepository===true), approvalTimes=votes.filter(r=>r.state==='APPROVED').map(r=>sourceTime(r.submittedAt)!).sort((a,b)=>a-b)
  if (policy.approvals || policy.specialReview || votes.length || live && pr.reviewDecision!=null) {
    const needed=Math.max(1,policy.approvals)
    const enough=approvalTimes.length>=needed
    const reviewComplete=reviews.totalCount===rows(reviews.nodes).length && Array.isArray(reviews.nodes)
    const state:State=live && pr.reviewDecision==='APPROVED' ? 'passed' :
      live && pr.reviewDecision==='CHANGES_REQUESTED' ? 'rework' : live && pr.reviewDecision==='REVIEW_REQUIRED' ? 'waiting' :
      live && requiredReview || unverifiedVote || !reviewComplete || policy.specialReview && enough || votes.some(r=>r.state==='DISMISSED') ? 'unknown' :
      votes.some(r=>r.state==='CHANGES_REQUESTED') ? 'rework' : enough ? 'passed' : 'waiting'
    review={state,at:state==='passed' && enough ? approvalTimes[needed-1] : undefined}
  }
  return {ci,review,checks}
}
type Gates=NonNullable<ReturnType<typeof gates>>
function sameCheck(a:Gates,b:Gates) {
  return a.ci?.state===b.ci?.state && (a.ci?.state!=='rework' ||
    a.checks.every((c,i)=>(c.state==='rework')===(b.checks[i]?.state==='rework')))
}
function credits(g:Gates,policy:GatePolicy):Gate[] {
  const required=[...g.checks]
  if (policy.approvals || policy.specialReview) required.push(g.review ?? {state:'unknown'})
  return required
}
export function milestoneEstimate(raw:unknown,policy:GatePolicy,at:number,peers:Peer[],live=true) {
  const pr=obj(raw),opened=sourceTime(pr.createdAt)
  if (opened===undefined || opened>at) return
  const current=gates(pr,policy,at,live)
  if (!current) return
  const evidence=(['ci','review'] as const).filter(k=>current[k])
  const parts=credits(current,policy)
  const steps:Steps={
    requiredCI:policy.known && policy.checks.length>0,
    requiredReview:policy.known && (policy.approvals>0 || policy.specialReview),
    basis:'steps'
  }
  if (current.ci) steps.ci=current.ci.state
  if (current.review) steps.review=current.review.state
  if (evidence.length) steps.policyKey=createHash('sha256').update(JSON.stringify([
    policy.known,policy.approvals,policy.specialReview,policy.checks.map(c=>[c.name,c.app]).sort()
  ])).digest('hex').slice(0,16)
  if (current.checks.length) {
    steps.checkPattern=current.checks.map(c=>({waiting:'w',rework:'r',passed:'p',unknown:'u'})[c.state]).join('')
    steps.totalChecks=current.checks.length
    steps.passedChecks=current.checks.filter(c=>c.state==='passed').length
  }
  const known=evidence.filter(k=>current[k]?.state!=='unknown')
  if (!known.length) return {steps}
  const shares:number[]=[]
  const comparisons=[known]
  if (known.length===2) {
    for (const key of known) {
      // A single-gate fallback must still describe any known rework.
      if (!known.some(other=>other!==key && current[other]?.state==='rework')) comparisons.push([key])
    }
  }
  const groups=comparisons.map(keys=>({keys,finished:[] as number[],censored:[] as number[],possible:[] as number[],reference:[] as number[]}))
  const age=at-opened
  for (const peer of peers) {
    if (peer.opened>at || peer.closed!==undefined && (peer.closed>at || at-peer.closed>180*day)) continue
    const end=peer.closed ?? at, checkpoint=peer.opened+age
    if (peer.closed && peer.closed<=opened && peer.merged && end>peer.opened) {
      const final=gates(obj(peer.raw),policy,peer.merged,false)
      const reached=final && credits(final,policy)
      if (reached?.length && reached.length===parts.length && reached.every(g=>g.state==='passed' && g.at!==undefined)) {
        // Parallel gates which finish together share credit for that interval.
        const times=[...new Set(reached.map(g=>Math.max(peer.opened,g.at!)))].sort((a,b)=>a-b)
        let last=peer.opened,earned=0
        for (const when of times) {
          const simultaneous=reached.map((g,i)=>Math.max(peer.opened,g.at!)===when ? i : -1).filter(i=>i>=0)
          earned+=(when-last)*simultaneous.filter(i=>parts[i].state==='passed').length/simultaneous.length
          last=when
        }
        shares.push(earned/(end-peer.opened))
      }
    }
    if (checkpoint>at || (peer.merged ?? at)<=checkpoint) continue
    const past=gates(obj(peer.raw),policy,checkpoint,false)
    for (const group of groups) {
      const comparable=group.keys.filter(k=>past?.[k] && past[k]?.state!=='unknown')
      if (peer.closed && comparable.length===group.keys.length) group.reference.push(end-checkpoint)
      if (past && comparable.some(k=>k==='ci' ? !sameCheck(current,past) : current.review?.state!==past.review?.state)) continue
      if (comparable.length!==group.keys.length) {
        if (!peer.closed) group.possible.push(at-checkpoint)
      } else if (peer.closed) group.finished.push(end-checkpoint)
      else group.censored.push(at-checkpoint)
    }
  }
  steps.basis=shares.length>=3 ? 'history' : 'steps'
  const credit=shares.length>=3 ? median(shares) : parts.filter(g=>g.state==='passed').length/(parts.length+1)
  if (policy.known && parts.length && !parts.every(g=>g.state==='unknown'))
    steps.remaining=Math.max(1,100-Math.min(99,Math.round(100*credit)))
  for (const {finished,censored,possible,reference} of groups.sort((a,b)=>b.keys.length-a.keys.length || b.finished.length-a.finished.length)) {
    const delay=completionMedian(finished,censored)
    // An off-page unfinished peer with unknown gate state can still match.
    // Publish only if including every such peer leaves the median supported and unchanged.
    const stable=!possible.length || delay===completionMedian(finished,[...censored,...possible])
    if (stable && delay!==undefined && delay>0 && delay<=7*day && censored.length+possible.length<finished.length) {
      // A common gate state provides no evidence that this PR is faster or
      // slower. Compare with confidently observed peers in a different state.
      const other=reference.length-finished.length
      const support=Math.min(other,finished.length)
      const relative=support>=3 ? Math.max(.5,Math.min(2,delay/median(reference))) : 1
      const gateFactor=Math.pow(relative,support/(support+8))
      return {steps,gateFactor,range:{cohort:'ci-review' as const,issueStartedAt:opened,eta:at+delay,
        etaLow:at+Math.min(...finished),etaHigh:at+Math.max(...finished),samples:finished.length,censored:censored.length}}
    }
  }
  return {steps}
}
