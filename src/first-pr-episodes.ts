import {displayBranch} from './worker-observability.ts'

export const minute=60_000
export const horizon=7*24*60*minute
export const journalLimit=192
export const activeLimit=48

export type FirstPrForecast={branch:string; eta:number; observedAt:number; samples:number; etaLow?:number; etaHigh?:number}
export type FirstPrProjection=FirstPrForecast & {projectId:string; startedAt?:number}
export type RefGeneration={root:string; token:string; born:number; oid:string}
export type FirstPrEpisode={
  repo:string; branch:string; ref:RefGeneration; started:number; localAt:number; after?:number
  repositoryId?:string; viewerId?:string
  confirmed?:number
  end?:'existing'|'opened'|'censored'|'unknown'
  outcome?:{id:string; at:number; state:'OPEN'|'CLOSED'|'MERGED'}
  issued?:FirstPrForecast
  baselineEta?:number
  latest?:FirstPrForecast
  errorMs?:number
}

export type FirstPrOpening=NonNullable<FirstPrEpisode['outcome']>

const time=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>0 && n<=8.64e15
const hash=(s:unknown)=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s)
const oid=(s:unknown)=>typeof s==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
export const validId=(s:unknown):s is string=>typeof s==='string' && /^[a-z0-9_=-]{1,200}$/i.test(s)
export const validRepo=(s:unknown):s is string=>typeof s==='string' && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/.test(s) && !/\/(?:\.|\.\.)$/.test(s)
export const validBranch=(s:unknown):s is string=>typeof s==='string' && displayBranch(s).branch===s

function validForecast(value:FirstPrForecast, row:FirstPrEpisode) {
  return value && value.branch===row.branch && time(value.observedAt) && value.observedAt>=row.started &&
    time(value.eta) && value.eta>value.observedAt && Number.isSafeInteger(value.samples) && value.samples>=3 &&
    (value.etaLow===undefined || time(value.etaLow) && value.etaLow>value.observedAt && value.etaLow<=value.eta) &&
    (value.etaHigh===undefined || time(value.etaHigh) && value.etaHigh>=value.eta)
}

export function readFirstPrEpisodes(raw:unknown):FirstPrEpisode[] {
  if (raw==null) return []
  if (!Array.isArray(raw) || raw.length>journalLimit || !raw.every((r:FirstPrEpisode)=>
    r && validRepo(r.repo) && validBranch(r.branch) && r.ref && hash(r.ref.root) && hash(r.ref.token) &&
    time(r.ref.born) && oid(r.ref.oid) && time(r.started) && time(r.localAt) && r.localAt>=r.started &&
    (r.after===undefined || time(r.after) && r.after<=r.started) &&
    (r.repositoryId===undefined && r.viewerId===undefined || validId(r.repositoryId) && validId(r.viewerId)) &&
    (r.confirmed===undefined || time(r.confirmed) && r.confirmed>=r.started && !!r.repositoryId) &&
    (r.end===undefined || ['existing','opened','censored','unknown'].includes(r.end)) &&
    (r.end==='opened' || r.end==='existing' ? r.outcome && validId(r.outcome.id) &&
      time(r.outcome.at) && ['OPEN','CLOSED','MERGED'].includes(r.outcome.state) && !!r.repositoryId : r.outcome===undefined) &&
    (r.end!=='censored' || r.confirmed!==undefined) &&
    (r.issued===undefined || validForecast(r.issued,r)) &&
    (r.baselineEta===undefined || !!r.issued && time(r.baselineEta) && r.baselineEta>r.issued.observedAt) &&
    (r.latest===undefined || validForecast(r.latest,r)) &&
    (r.errorMs===undefined || Number.isSafeInteger(r.errorMs) && r.errorMs>=0)
  )) throw new Error('Invalid first-PR episodes.')
  return raw
}

export function applyFirstPrObservation(row:FirstPrEpisode, openings:readonly FirstPrOpening[], confirmed:number, knownAt:number) {
  const birth=Math.max(row.ref.born,row.after ?? 0)
  const eligible=openings.filter(o=>o.at<=knownAt && (o.state==='OPEN' || o.at>=birth))
  const first=[...eligible].sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id))[0]
  if (first && first.at<=row.started+horizon) {
    // GitHub's second-resolution timestamp represents an interval. The entry
    // second is ambiguous and cannot supply a positive elapsed time.
    const existing=first.at<=row.started
    row.end=existing ? 'existing' : 'opened'
    row.outcome=first
    if (!existing && row.issued && row.issued.observedAt<first.at)
      row.errorMs=Math.abs(row.issued.eta-first.at)
    return
  }
  row.confirmed=Math.min(confirmed,row.started+horizon)
  if (row.confirmed>=row.started+horizon) row.end='censored'
}

/** Conditional Kaplan–Meier quantiles in the same repository at the current age. */
export function firstPrForecast(row:FirstPrEpisode, history:readonly FirstPrEpisode[], observedAt:number) {
  if (row.end || !row.repositoryId || !row.viewerId || row.confirmed===undefined || observedAt<row.started) return
  const age=observedAt-row.started
  const times=new Map<number,{events:number; censored:number}>()
  const openings:number[]=[]
  let atRisk=0
  for (const peer of history) {
    if (peer===row || peer.started>=row.started || peer.repositoryId!==row.repositoryId ||
        peer.viewerId!==row.viewerId || peer.end==='existing' || peer.end==='unknown') continue
    const opening=peer.end==='opened' && peer.outcome && peer.outcome.at<observedAt ? peer.outcome.at : undefined
    const stop=opening ?? peer.confirmed
    if (stop===undefined || stop>observedAt) continue
    const duration=stop-peer.started
    if (duration<=age) continue
    const bucket=times.get(duration) ?? {events:0,censored:0}
    if (opening!==undefined) { bucket.events++; openings.push(duration) }
    else bucket.censored++
    atRisk++
    times.set(duration,bucket)
  }
  if (openings.length<3) return
  const samples=atRisk
  let survival=1
  let low:number|undefined, eta:number|undefined, high:number|undefined
  for (const [duration, bucket] of [...times].sort(([a],[b])=>a-b)) {
    survival*=1-bucket.events/atRisk
    atRisk-=bucket.events+bucket.censored
    const point=row.started+duration
    if (survival<=0.9+Number.EPSILON) low ??=point
    if (survival<=0.5+Number.EPSILON) eta ??=point
    if (survival<=0.1+Number.EPSILON) high ??=point
  }
  if (eta===undefined) return
  openings.sort((a,b)=>a-b)
  const mid=Math.floor(openings.length/2)
  const median=(openings[Math.floor((openings.length-1)/2)]+openings[mid])/2
  const forecast:FirstPrForecast={branch:row.branch,observedAt,eta,samples,
    ...(low!==undefined && high!==undefined ? {etaLow:low,etaHigh:high} : {})}
  return {forecast,baselineEta:row.started+Math.round(median)}
}
