// Run with a saved repository activity GraphQL response. Only aggregate metrics leave memory.
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {preferRepositoryMedian} from '../src/pr-forecast-journal.ts'
import {completedGoal,pullGoalModel,goalHistoryLimit} from '../src/pull-goal.ts'

const [snapshot,baselinePath]=process.argv.slice(2)
if (!snapshot) throw new Error('Usage: node scripts/replay-issue-eta.mjs <snapshot.json> [previous-pull-goal.ts]')
const previous=baselinePath && (await import(pathToFileURL(resolve(baselinePath)))).pullGoalModel
const repo=JSON.parse(readFileSync(snapshot,'utf8')).data.repository
const name=repo.nameWithOwner.toLowerCase(), base=repo.defaultBranchRef.name
const minute=60_000
const history=repo.goalHistory.nodes, open=repo.open.nodes
const verified=history.flatMap(pr=>{
  const goal=completedGoal(pr,name,base,Date.now())
  return goal ? [{pr,goal}] : []
})
function asOpen(pr,at) {
  const copy=structuredClone(pr)
  copy.state='OPEN'
  copy.mergedAt=null
  copy.updatedAt=new Date(at).toISOString()
  Object.assign(copy.goalIssue.nodes[0],{state:'OPEN',stateReason:null,closedAt:null,
    changes:{nodes:[],pageInfo:{hasPreviousPage:false}}})
  // The production model itself rejects final-head check timestamps beyond the cutoff.
  return copy
}
function median(values) {
  if (!values.length) return null
  const sorted=[...values].sort((a,b)=>a-b)
  return (sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2
}
const minutes=value=>value===null ? null : Math.round(value/minute)
const results=[], journal=[]
for (const {pr,goal} of verified.sort((a,b)=>a.goal.opened-b.goal.opened)) {
  const at=goal.opened+20*minute
  if (goal.merged<=at) continue
  const prior=verified.filter(peer=>peer.goal.closed<=at && peer.goal.pull!==goal.pull)
  // At that time, only previously merged PRs could occupy the merged page.
  // Merge time approximates the last known update in this historical snapshot.
  const merged=history.filter(p=>Date.parse(p.mergedAt)<=at).sort((a,b)=>Date.parse(b.mergedAt)-Date.parse(a.mergedAt))
  const recent=merged.slice(0,goalHistoryLimit)
  const current=asOpen(pr,at)
  const peers=[current,...verified.filter(peer=>peer.goal.pull!==goal.pull && peer.goal.opened<=at && peer.goal.merged>at)
    .map(peer=>asOpen(peer.pr,at)),...open.filter(p=>Date.parse(p.createdAt)<=at && p.goalIssue?.nodes?.length===1).map(p=>asOpen(p,at))]
  function estimate(model,older=[]) {
    let output=model(name,base,current,recent,at,true,peers)
    if (older.length && ['uncertain','history'].includes(output.goalForecastReason))
      output=model(name,base,current,recent,at,true,peers,older)
    const modelPoint=output.goalForecast ?? output.goalForecastRange
    if (model!==pullGoalModel) return modelPoint
    const simple=output.repositoryMedian
    const useSimple=simple && modelPoint && preferRepositoryMedian(journal,'20-minute',at)
    journal.push({pull:goal.pull,stage:'20-minute',at,modelEta:modelPoint?.eta,simpleEta:simple?.eta,closed:goal.closed})
    return useSimple ? simple : modelPoint
  }
  const durations=prior.filter(p=>p.goal.merged-p.goal.opened>20*minute).map(p=>p.goal.closed-p.goal.opened)
  const simple=median(durations)
  results.push({end:goal.closed,current:estimate(pullGoalModel,merged.slice(goalHistoryLimit,goalHistoryLimit+100).flatMap(p=>completedGoal(p,name,base,at) ?? [])),
    previous:previous && estimate(previous),simple:simple===null ? undefined : {eta:goal.opened+simple}})
}
function summarize(rows,key) {
  const forecasts=rows.filter(r=>r[key]), ranges=forecasts.filter(r=>Number.isFinite(r[key].etaLow))
  const errors=forecasts.map(r=>Math.abs(r[key].eta-r.end))
  return {eligible:rows.length,estimated:forecasts.length,medianAbsoluteErrorMin:minutes(median(errors)),
    within30Min:errors.filter(error=>error<=30*minute).length,within60Min:errors.filter(error=>error<=60*minute).length,
    worstAbsoluteErrorMin:errors.length ? minutes(Math.max(...errors)) : null,
    ranges:ranges.length,inRange:ranges.filter(r=>r.end>=r[key].etaLow && r.end<=r[key].etaHigh).length,
    medianWidthMin:minutes(median(ranges.map(r=>r[key].etaHigh-r[key].etaLow)))}
}
const shared=results.filter(r=>r.previous && r.current)
console.log(JSON.stringify({checkpointMinutes:20,verified:verified.length,current:summarize(results,'current'),
  simple:summarize(results,'simple'),...(previous && {previous:summarize(results,'previous'),
  shared:{previous:summarize(shared,'previous'),current:summarize(shared,'current'),simple:summarize(shared,'simple')},
  newlyEstimated:summarize(results.filter(r=>!r.previous),'current')})},null,2))
