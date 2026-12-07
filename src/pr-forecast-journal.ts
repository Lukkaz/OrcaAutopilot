import {createHash} from 'node:crypto'
import {completionMedian} from './completion-median.ts'
import type {Steps} from './pr-milestones.ts'
import type {RepositoryActivity} from './repository-activity.ts'
import type {GoalTimeline} from './pull-goal.ts'

export const checkpointGeneration=3
export type CheckpointGeneration=true|2|typeof checkpointGeneration
export type IssuedForecast={
  pull:number;issue:number;opened:number;at:number;stage:'opening'|'20-minute'|'later'
  checkpointModel?:CheckpointGeneration;gateState?:string;head?:string;remaining?:number
  source?:'model'|'earlier'|'repository';modelEta?:number;simpleEta?:number;eta?:number;low?:number;high?:number;closed?:number
}
export type Accuracy={issued:number;observed:number;scored:number;inside:number;intervals:number;medianErrorMinutes?:number;medianWidthMinutes?:number}
const minute=60_000
const positive=(value:unknown):value is number=>typeof value==='number' && Number.isSafeInteger(value) && value>0
export function readIssued(value:unknown):IssuedForecast[] {
  if (value==null) return []
  if (!Array.isArray(value) || value.length>256 || !value.every(r=>r && positive(r.pull) && positive(r.issue) &&
      positive(r.opened) && positive(r.at) && r.opened<=r.at && ['opening','20-minute','later'].includes(r.stage) &&
      (r.checkpointModel===undefined || r.checkpointModel===true || r.checkpointModel===2 || r.checkpointModel===checkpointGeneration) &&
      (r.gateState===undefined || typeof r.gateState==='string' && r.gateState.length<=512) &&
      (r.head===undefined || typeof r.head==='string' && /^[a-f0-9]{40}$/i.test(r.head)) &&
      (r.remaining===undefined || Number.isInteger(r.remaining) && r.remaining>=1 && r.remaining<=100) &&
      ([r.eta,r.simpleEta,r.modelEta].every(value=>value===undefined || positive(value) && value>r.at)) && (r.low===undefined && r.high===undefined ||
        positive(r.low) && positive(r.high) && r.low<=r.high) && (r.closed===undefined || positive(r.closed) && r.closed>=r.at)))
    throw new Error('Invalid PR forecast history.')
  return value
}
export function forecastStage(age:number):IssuedForecast['stage'] {
  return age<20*minute ? 'opening' : age<40*minute ? '20-minute' : 'later'
}
export function preferRepositoryMedian(records:readonly IssuedForecast[],stage:IssuedForecast['stage'],now:number,checkpointModel?:CheckpointGeneration) {
  const first=new Map<number,IssuedForecast>()
  for (const r of records) {
    if (r.checkpointModel!==checkpointModel || r.stage!==stage || !r.closed || r.closed>now) continue
    const saved=first.get(r.pull)
    if (!saved || r.at<saved.at) first.set(r.pull,r)
  }
  const paired=[...first.values()].filter(r=>r.modelEta && r.simpleEta)
  if (paired.length<5) return false
  const error=(key:'modelEta'|'simpleEta')=>{
    const sorted=paired.map(r=>Math.abs(r[key]!-r.closed!)).sort((a,b)=>a-b)
    return (sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2
  }
  return error('simpleEta')<error('modelEta')
}
export function gateState(steps:Steps|undefined) {
  if (steps?.policyKey && (steps.ci || steps.review) && steps.ci!=='unknown' && steps.review!=='unknown')
    return createHash('sha256').update([steps.policyKey,steps.ci ?? '-',steps.review ?? '-',steps.checkPattern ?? '-'].join('/')).digest('hex')
}
export function observedStepForecast(saved:readonly IssuedForecast[],steps:Steps|undefined,pull:number,opened:number,at:number) {
  const key=gateState(steps)
  if (!key) return
  const age=at-opened
  const lastSeen=new Map<number,number>(), peers=new Map<number,IssuedForecast>()
  for (const r of saved) {
    if (r.pull===pull || r.at>at || at-r.at>180*86400_000) continue
    lastSeen.set(r.pull,Math.max(lastSeen.get(r.pull) ?? 0,r.at))
    const cutoff=r.opened+age
    if (r.at>cutoff || cutoff>at || cutoff-r.at>5*minute || forecastStage(age)!==r.stage) continue
    const prior=peers.get(r.pull)
    if (!prior || r.at>prior.at) peers.set(r.pull,r)
  }
  const durations:number[]=[],censored:number[]=[]
  for (const r of peers.values()) {
    if (r.gateState!==key) continue
    const cutoff=r.opened+age
    if (r.closed && r.closed<=at) {
      if (r.closed>cutoff) durations.push(r.closed-cutoff)
    } else if (lastSeen.get(r.pull)!>=cutoff) censored.push(lastSeen.get(r.pull)!-cutoff)
  }
  const delay=completionMedian(durations,censored)
  if (delay===undefined || delay<=0 || delay>7*86400_000 || censored.length>=durations.length) return
  return {cohort:'ci-review' as const,issueStartedAt:opened,eta:at+delay,etaLow:at+Math.min(...durations),
    etaHigh:at+Math.max(...durations),samples:durations.length,censored:censored.length}
}
export function recordForecasts(saved:IssuedForecast[],activity:RepositoryActivity,completed:GoalTimeline[]) {
  const records=saved.map(row=>{
    const goal=completed.find(g=>g.pull===row.pull && g.issue===row.issue && g.closed>=row.at)
    return goal && !row.closed ? {...row,closed:goal.closed} : row
  })
  for (const pr of activity.pulls) {
    if (pr.merged || (!pr.goalEligible && !pr.goalSteps) || !pr.branchIssue || !pr.createdAt || activity.observedAt<pr.createdAt) continue
    const at=activity.observedAt, age=at-pr.createdAt
    const stage=forecastStage(age)
    const model=pr.goalForecast ?? pr.goalForecastRange
    const prior=!model && activity.prePrPredictions?.find(r=>r.branch===pr.headRefName && r.issue===pr.branchIssue && r.eta>at)
    const key=gateState(pr.goalSteps)
    const point=model?.eta ?? (prior ? prior.eta : undefined)
    const last=records.find(r=>r.pull===pr.number && r.issue===pr.branchIssue && r.stage===stage)
    if (last && (last.at>=at || last.checkpointModel===pr.checkpointModel && last.gateState===key && (!key || last.head===pr.head) && last.eta===point && last.low===model?.etaLow && last.high===model?.etaHigh &&
      last.simpleEta===pr.repositoryMedian?.eta && last.modelEta===(pr.originalModelEta ?? model?.eta))) continue
    const record:IssuedForecast={pull:pr.number,issue:pr.branchIssue,opened:pr.createdAt,at,stage}
    if (pr.checkpointModel) record.checkpointModel=pr.checkpointModel
    if (key) {
      record.gateState=key
      record.head=pr.head
      if (pr.goalSteps?.remaining!==undefined) record.remaining=pr.goalSteps.remaining
    }
    if (model) {
      record.source=pr.usedRepositoryMedian ? 'repository' : 'model'
      record.modelEta=pr.originalModelEta ?? model.eta
      record.eta=model.eta
      if (pr.repositoryMedian) record.simpleEta=pr.repositoryMedian.eta
      if (model.etaLow!==undefined && model.etaHigh!==undefined) {
        record.low=model.etaLow
        record.high=model.etaHigh
      }
    } else if (prior) {
      record.source='earlier'
      record.eta=prior.eta
    }
    records.push(record)
  }
  const recent=records.sort((a,b)=>b.at-a.at).slice(0,256)
  // Each PR contributes one vote, from the earliest retained observation in the window.
  const first=new Map<number,IssuedForecast>()
  for (const row of recent) if (row.stage==='20-minute') first.set(row.pull,row)
  const checkpoint=[...first.values()]
  const scored=checkpoint.filter(r=>r.closed && r.eta)
  const errors=scored.map(r=>Math.abs(r.eta!-r.closed!)/minute).sort((a,b)=>a-b)
  const ranges=scored.filter(r=>r.low!==undefined && r.high!==undefined)
  const accuracy:Accuracy={observed:checkpoint.length,issued:checkpoint.filter(r=>r.eta).length,scored:scored.length,
    intervals:ranges.length,inside:ranges.filter(r=>r.low!<=r.closed! && r.high!>=r.closed!).length}
  if (errors.length) accuracy.medianErrorMinutes=Math.round((errors[(errors.length-1)>>1]+errors[errors.length>>1])/2)
  if (ranges.length) {
    const widths=ranges.map(r=>(r.high!-r.low!)/minute).sort((a,b)=>a-b)
    accuracy.medianWidthMinutes=Math.round((widths[(widths.length-1)>>1]+widths[widths.length>>1])/2)
  }
  return {records:recent,accuracy}
}
