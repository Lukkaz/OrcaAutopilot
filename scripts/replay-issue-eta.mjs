// Run with a saved repository activity GraphQL response. Only aggregate metrics leave memory.
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {checkpointState,checkpointTrace,checkpointHistoryPages,mergeTime} from '../src/checkpoint-eta.ts'
import {gatePolicy} from '../src/pr-milestones.ts'
import {checkpointGeneration,gateState,observedStepForecast,preferRepositoryMedian} from '../src/pr-forecast-journal.ts'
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
  copy.isDraft=checkpointState(checkpointTrace(pr),at).draft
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
const results=[], journals={current:[],previous:[]}
const policy=gatePolicy(repo.milestoneBase)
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
  const extra=merged.slice(goalHistoryLimit,goalHistoryLimit+100*checkpointHistoryPages)
  let steps,usedMilestones=false
  function estimate(model,key) {
    const journal=journals[key]
    const options=key==='current' && current.milestoneCommits ? {policy,live:false} : undefined
    let enriched=0
    const window=options ? recent.map(p=>{
      if (!completedGoal(p,name,base,at) || ++enriched<=36) return p
      const copy={...p}
      delete copy.milestoneCommits
      return copy
    }) : recent
    let output=model(name,base,current,window,at,true,peers,[],options)
    if (extra.length && (key==='current' || ['uncertain','history'].includes(output.goalForecastReason))) {
      const archive=key==='current' ? extra : extra.slice(0,100)
      output=model(name,base,current,window,at,true,peers,archive.flatMap(p=>completedGoal(p,name,base,at) ?? []),options,
        archive.flatMap(p=>mergeTime(p,name,base,at) ?? []))
    }
    if (key==='current') steps=output.goalSteps
    const observed=key==='current' && output.goalForecastReason!=='stale' && output.goalForecastRange?.cohort!=='ci-review' && output.goalForecastRange?.cohort!=='checkpoint' ?
      observedStepForecast(journal,steps,goal.pull,goal.opened,at) : undefined
    const modelPoint=observed ?? output.goalForecast ?? output.goalForecastRange
    const simple=output.repositoryMedian
    const checkpointModel=modelPoint?.cohort==='checkpoint' ? (key==='current' ? checkpointGeneration : true) : undefined
    const useSimple=simple && modelPoint && preferRepositoryMedian(journal,'20-minute',at,checkpointModel)
    journal.push({checkpointModel,pull:goal.pull,opened:goal.opened,gateState:key==='current' ? gateState(steps) : undefined,stage:'20-minute',at,modelEta:modelPoint?.eta,simpleEta:simple?.eta,closed:goal.closed})
    if (key==='current') usedMilestones=!useSimple && modelPoint?.cohort==='ci-review'
    return useSimple ? simple : modelPoint
  }
  const durations=prior.filter(p=>p.goal.merged-p.goal.opened>20*minute).map(p=>p.goal.closed-p.goal.opened)
  const simple=median(durations)
  results.push({end:goal.closed,current:estimate(pullGoalModel,'current'),steps,usedMilestones,
    previous:previous && estimate(previous,'previous'),simple:simple===null ? undefined : {eta:goal.opened+simple}})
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
  milestoneEvidence:results.filter(r=>[r.steps?.ci,r.steps?.review].some(state=>state && state!=='unknown')).length,
  milestoneForecasts:summarize(results.filter(r=>r.usedMilestones),'current'),
  simple:summarize(results,'simple'),...(previous && {previous:summarize(results,'previous'),
  shared:{previous:summarize(shared,'previous'),current:summarize(shared,'current'),simple:summarize(shared,'simple')},
  newlyEstimated:summarize(results.filter(r=>!r.previous),'current')})},null,2))
