import {sourceTime} from './activity-time.ts'
import type {GoalTimeline} from './pull-goal.ts'

const hour=3_600_000, day=24*hour, week=7*day
export const checkpointReviews=`checkpointReviews:reviews(first:8){pageInfo{hasNextPage} nodes{submittedAt author{__typename login}}}`
export const checkpointFields=`isDraft ${checkpointReviews}
  checkpointDraft:timelineItems(first:8,itemTypes:[READY_FOR_REVIEW_EVENT,CONVERT_TO_DRAFT_EVENT]){
    pageInfo{hasNextPage} nodes{__typename ... on ReadyForReviewEvent{createdAt} ... on ConvertToDraftEvent{createdAt}}}`

export type CheckpointTrace={draft?:boolean;transitions?:{at:number;draft:boolean}[];reviewAt?:number;reviewsComplete?:boolean}
type Entry={__typename?:string;createdAt?:string;submittedAt?:string;author?:{login?:string;__typename?:string}}
type Page={nodes?:Entry[];pageInfo?:{hasNextPage?:boolean}}
export function checkpointTrace(raw:unknown):CheckpointTrace|undefined {
  const p=raw as {isDraft?:boolean;author?:{login?:string};checkpointDraft?:Page;checkpointReviews?:Page}
  const trace:CheckpointTrace={}
  if (typeof p?.isDraft==='boolean' && Array.isArray(p.checkpointDraft?.nodes) && p.checkpointDraft.pageInfo?.hasNextPage===false) {
    const changes=p.checkpointDraft.nodes.filter(e=>['ReadyForReviewEvent','ConvertToDraftEvent'].includes(String(e?.__typename)))
    if (changes.every(e=>sourceTime(e.createdAt)!==undefined)) {
      trace.draft=p.isDraft
      trace.transitions=changes.map(e=>({at:sourceTime(e.createdAt)!,draft:e.__typename==='ConvertToDraftEvent'})).sort((a,b)=>a.at-b.at)
    }
  }
  if (p?.author?.login && Array.isArray(p.checkpointReviews?.nodes)) {
    const reviews=p.checkpointReviews.nodes
    trace.reviewsComplete=p.checkpointReviews.pageInfo?.hasNextPage===false && reviews.every(r=>r?.author?.login)
    const times=reviews.filter(r=>r?.author?.__typename==='User' && r.author.login?.toLowerCase()!==p.author?.login?.toLowerCase())
      .flatMap(r=>sourceTime(r.submittedAt) ?? [])
    if (times.length) trace.reviewAt=Math.min(...times)
  }
  return Object.keys(trace).length ? trace : undefined
}
export function checkpointState(trace:CheckpointTrace|undefined,at:number) {
  const next=trace?.transitions?.find(e=>e.at>at)
  return {draft:next ? !next.draft : trace?.draft,
    reviewed:trace?.reviewAt!==undefined && trace.reviewAt<=at ? true : trace?.reviewsComplete ? false : undefined}
}

export type MergeTime={pull:number;opened:number;merged:number;author?:string}
export const checkpointHistoryPages=4
export type CheckpointHistory={rows:GoalTimeline[];merges:MergeTime[]}
export type CheckpointTarget={pull:number;opened:number;started:number;author?:string;draft?:boolean;reviewed?:boolean}

export function checkpointAge(age:number) {return age>=hour/3 && age<2*hour/3}

export function mergeTime(raw:unknown,repo:string,base:string,at:number):MergeTime|undefined {
  const p=raw as {number:number;state?:string;createdAt?:string;mergedAt?:string;isCrossRepository?:boolean;
    baseRefName?:string;repository?:{nameWithOwner?:string};author?:{login?:string}}|null
  if (!p || p.state!=='MERGED' || p.isCrossRepository!==false || p.baseRefName!==base ||
      p.repository?.nameWithOwner?.toLowerCase()!==repo || !Number.isSafeInteger(p.number) || p.number<=0) return
  const opened=sourceTime(p.createdAt),merged=sourceTime(p.mergedAt)
  if (opened===undefined || merged===undefined || merged<opened || merged>at) return
  const author=p.author?.login
  return {pull:p.number,opened,merged,...(typeof author==='string' && {author:author.toLowerCase()})}
}

type Sample={value:number;weight:number}
function center(values:Sample[],linkedCount:number) {
  values.sort((a,b)=>a.value-b.value)
  const middle=values.reduce((sum,p)=>sum+p.weight,0)/2
  let cumulative=0,median=values[0].value
  for (let i=0;i<values.length;i++) {
    cumulative+=values[i].weight
    if (cumulative<middle) continue
    median=cumulative===middle && i+1<values.length ? (values[i].value+values[i+1].value)/2 : values[i].value
    break
  }
  // The center of the shortest interval containing half the mass minimizes the
  // radius needed to cover a typical finish. Shrink it towards the median
  // when the linked sample is small.
  let left=0,mass=0,width=Infinity,midpoint=median
  for (const right of values) {
    mass+=right.weight
    while (mass-values[left].weight>=middle) mass-=values[left++].weight
    if (mass>=middle && right.value-values[left].value<width) {
      width=right.value-values[left].value
      midpoint=(right.value+values[left].value)/2
    }
  }
  const strength=linkedCount/(linkedCount+8)
  return median+strength*(midpoint-median)
}

// Each week has 168 UTC hour buckets. A uniform prior leaves every hour open.
// Events from neighboring hours and other days of the same type share weight.
function workCalendar(history:MergeTime[]) {
  const buckets=Array<number>(168).fill(1)
  const weekend=(d:number)=>d===2 || d===3 // The Unix epoch was a Thursday.
  for (const p of history) {
    const slot=Math.floor(p.merged/hour)%168
    const d=Math.floor(slot/24)
    for (let other=0;other<7;other++) {
      if (weekend(other)!==weekend(d)) continue
      const weight=other===d ? 1 : 0.25
      for (let offset=-2;offset<=2;offset++) {
        const i=(other*24+slot%24+offset+168)%168
        buckets[i]+=weight*(3-Math.abs(offset))/3
      }
    }
  }
  const prefix=[0]
  for (const value of buckets) prefix.push(prefix.at(-1)!+value)
  const perWeek=prefix[168]
  function position(time:number) {
    const weeks=Math.floor(time/week),slot=(time-weeks*week)/hour,i=Math.floor(slot)
    return weeks*perWeek+prefix[i]+(slot-i)*buckets[i]
  }
  function advance(time:number,work:number) {
    const end=position(time)+work,weeks=Math.floor(end/perWeek),within=end-weeks*perWeek
    let i=0
    while (i<167 && prefix[i+1]<=within) i++
    return weeks*week+(i+(within-prefix[i])/buckets[i])*hour
  }
  return {position,advance}
}

function median(values:number[]) {
  values.sort((a,b)=>a-b)
  return (values[(values.length-1)>>1]+values[values.length>>1])/2
}

// Compare the most recent eight gaps between verified closures to the preceding
// gaps. A burst or a pause can shift the estimate without multiplying it severalfold.
function closurePace(goals:GoalTimeline[]) {
  if (goals.length<17) return 1
  const times=goals.map(g=>g.closed).sort((a,b)=>b-a).slice(0,41)
  const gaps=times.slice(1).map((t,i)=>times[i]-t)
  const relative=(median(gaps.slice(0,8))+60_000)/(median(gaps.slice(8))+60_000)
  return Math.pow(Math.max(.25,Math.min(4,relative)),.25)
}

function mergeDelay(target:CheckpointTarget,history:MergeTime[],age:number,at:number,lag:number,prior:number) {
  const weekday=(t:number)=>new Date(t).getUTCDay()%6!==0
  const openingHour=new Date(target.opened).getUTCHours(), workingDay=weekday(target.opened)
  const samples:Sample[]=[]
  let mass=0,squares=0
  for (const p of history) {
    const delay=p.merged-p.opened-age
    if (delay<=0) continue
    const difference=Math.abs(new Date(p.opened).getUTCHours()-openingHour)
    const clock=.25+.75*Math.exp(-Math.min(difference,24-difference)/3)
    const recency=.3+.7*Math.exp(-(at-p.merged)/(28*day))
    const weight=(target.author && target.author===p.author ? 6 : 1)*
      (workingDay===weekday(p.opened) ? 1 : .35)*clock*recency
    samples.push({value:delay+lag,weight})
    mass+=weight
    squares+=weight*weight
  }
  if (samples.length<3) return
  samples.sort((a,b)=>a.value-b.value)
  let cumulative=0
  for (const sample of samples) {
    cumulative+=sample.weight
    if (cumulative>=mass/2) {
      const effective=mass*mass/squares
      return prior*Math.pow(sample.value/prior,effective/(effective+24))
    }
  }
}

export function checkpointEstimate(target:CheckpointTarget,goals:readonly GoalTimeline[],merges:readonly MergeTime[],at:number,
  gateFactor=1,censorDelay?:number) {
  const age=at-target.opened
  if (!checkpointAge(age)) return
  const eligible=goals.filter(g=>g.pull!==target.pull && g.closed<=at && at-g.closed<=180*day && g.merged-g.opened>age)
  if (eligible.length<3) return
  const history=merges.filter(p=>p.pull!==target.pull && p.merged<=at && at-p.merged<=180*day)
  const calendar=workCalendar(history)
  const values:Sample[]=[]
  for (const peer of eligible) {
    const lead=Math.log2((hour+target.opened-target.started)/(hour+peer.opened-peer.started))
    const state=checkpointState(peer.trace,peer.opened+age)
    const draft=target.draft!==undefined && state.draft!==undefined ? (target.draft===state.draft ? 1 : .15) : 1
    const review=target.reviewed!==undefined && state.reviewed!==undefined ? (target.reviewed===state.reviewed ? 1 : .4) : 1
    const weight=draft*review*(target.author && peer.author===target.author ? 3 : 1)*(1+1/(1+Math.abs(lead)))
    const work=calendar.position(peer.closed)-calendar.position(peer.opened+age)
    const wall=peer.closed-peer.opened-age
    // Partially pool calendar-adjusted and ordinary elapsed time.
    values.push({value:Math.sqrt(wall*(calendar.advance(at,work)-at)),weight})
  }
  const context=center(values,eligible.length)
  const remaining=eligible.map(g=>g.closed-g.opened-age).sort((a,b)=>a-b)
  const prior=(remaining[(remaining.length-1)>>1]+remaining[remaining.length>>1])/2
  const mass=values.reduce((s,p)=>s+p.weight,0)
  const effective=mass*mass/values.reduce((s,p)=>s+p.weight*p.weight,0)
  const trust=effective/(effective+12)
  const low=remaining[0],high=remaining[remaining.length-1]
  const linkedDelay=prior*Math.pow(context/prior,trust)
  const transfer=mergeDelay(target,history,age,at,median(eligible.map(g=>g.closed-g.merged)),prior)
  const combined=transfer===undefined ? linkedDelay : Math.sqrt(linkedDelay*transfer)
  // Unfinished peers can lengthen the risk-set median. Only the supported
  // upward adjustment is used; an even-sized lower median cannot shorten it.
  const censorFactor=censorDelay===undefined ? 1 : Math.sqrt(Math.max(1,censorDelay/prior))
  const estimate=combined*closurePace(eligible)*gateFactor*censorFactor
  const delay=Math.max(low,Math.min(high,Math.round(estimate)))
  if (delay<=0 || delay>7*day) return
  return {eta:at+delay,etaLow:at+low,etaHigh:at+high,samples:eligible.length}
}
