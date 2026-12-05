import type {RepositoryActivity} from './repository-activity.ts'
import type {GoalTimeline} from './pull-goal.ts'

export type IssuedForecast={
  pull:number;issue:number;opened:number;at:number;stage:'opening'|'20-minute'|'later'
  source?:'model'|'earlier'|'repository';modelEta?:number;simpleEta?:number;eta?:number;low?:number;high?:number;closed?:number
}
export type Accuracy={issued:number;observed:number;scored:number;inside:number;intervals:number;medianErrorMinutes?:number;medianWidthMinutes?:number}
const minute=60_000
const positive=(value:unknown):value is number=>typeof value==='number' && Number.isSafeInteger(value) && value>0
export function readIssued(value:unknown):IssuedForecast[] {
  if (value==null) return []
  if (!Array.isArray(value) || value.length>256 || !value.every(r=>r && positive(r.pull) && positive(r.issue) &&
      positive(r.opened) && positive(r.at) && r.opened<=r.at && ['opening','20-minute','later'].includes(r.stage) &&
      ([r.eta,r.simpleEta,r.modelEta].every(value=>value===undefined || positive(value) && value>r.at)) && (r.low===undefined && r.high===undefined ||
        positive(r.low) && positive(r.high) && r.low<=r.high) && (r.closed===undefined || positive(r.closed) && r.closed>=r.at)))
    throw new Error('Invalid PR forecast history.')
  return value
}
export function forecastStage(age:number):IssuedForecast['stage'] {
  return age<20*minute ? 'opening' : age<40*minute ? '20-minute' : 'later'
}
export function preferRepositoryMedian(records:readonly IssuedForecast[],stage:IssuedForecast['stage'],now:number) {
  const first=new Map<number,IssuedForecast>()
  for (const r of records) {
    if (r.stage!==stage || !r.closed || r.closed>now) continue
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
export function recordForecasts(saved:IssuedForecast[],activity:RepositoryActivity,completed:GoalTimeline[]) {
  const records=saved.map(row=>{
    const goal=completed.find(g=>g.pull===row.pull && g.issue===row.issue && g.closed>=row.at)
    return goal && !row.closed ? {...row,closed:goal.closed} : row
  })
  for (const pr of activity.pulls) {
    if (pr.merged || !pr.goalEligible || !pr.branchIssue || !pr.createdAt || activity.observedAt<pr.createdAt) continue
    const at=activity.observedAt, age=at-pr.createdAt
    const stage=forecastStage(age)
    const model=pr.goalForecast ?? pr.goalForecastRange
    const prior=!model && activity.prePrPredictions?.find(r=>r.branch===pr.headRefName && r.issue===pr.branchIssue && r.eta>at)
    const point=model?.eta ?? (prior ? prior.eta : undefined)
    const last=records.find(r=>r.pull===pr.number && r.issue===pr.branchIssue && r.stage===stage)
    if (last && (last.at>=at || last.eta===point && last.low===model?.etaLow && last.high===model?.etaHigh &&
      last.simpleEta===pr.repositoryMedian?.eta && last.modelEta===(pr.originalModelEta ?? model?.eta))) continue
    records.push({pull:pr.number,issue:pr.branchIssue,opened:pr.createdAt,at,stage,
      ...(model ? {source:pr.usedRepositoryMedian ? 'repository' as const : 'model' as const,
        modelEta:pr.originalModelEta ?? model.eta,...(pr.repositoryMedian && {simpleEta:pr.repositoryMedian.eta}),eta:model.eta,low:model.etaLow,high:model.etaHigh} :
        prior ? {source:'earlier' as const,eta:prior.eta} : {})})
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
