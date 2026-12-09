import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {firstPrReport,mergeBaseline,summarize} from './eta-trial-metrics.mjs'

test('baseline uses only previously completed PRs that survived the checkpoint age',()=>{
  const at=Date.UTC(2026,0,7), age=20*60_000
  const pull=(number,duration,end)=>({number,createdAt:new Date(end-duration).toISOString(),mergedAt:new Date(end).toISOString()})
  const history=[pull(1,age+60_000,at-1),pull(2,age+180_000,at-2),pull(3,age,at-3),pull(4,age+99_000,at+1)]
  assert.deepEqual(mergeBaseline([...history,history[0]],at-age,at),{eta:at+120_000,samples:2})
  assert.equal(mergeBaseline([],at-age,at),undefined)
})

test('first PR comparison uses frozen forecasts, counts unresolved work and keeps older unpaired records',()=>{
  const min=60_000
  const row={repo:'team/repo',started:min,issued:{observedAt:2*min,eta:5*min,etaLow:3*min,etaHigh:8*min},baselineEta:8*min}
  const done={...row,end:'opened',outcome:{at:4*min}}
  const result=firstPrReport([done,{...done,baselineEta:undefined},row,{...row,end:'censored'},
    {...row,end:'existing'},{...done,issued:{eta:5*min,observedAt:4*min}},{repo:'team/other',started:min,end:'unknown'}])
  assert.deepEqual(result.counts,{pending:1,opened:3,existing:1,censored:1,unknown:1})
  assert.equal(result.eligible,6)
  assert.equal(result.issued.issued,4)
  assert.equal(result.issued.scored,2)
  assert.equal(result.issued.insideInterval,2)
  assert.equal(result.pairedWithMedian.baseline.scored,1)
  assert.equal(result.pairedWithMedian.baseline.p50Minutes,4)
  assert.equal(result.byRepository['team/other'].pairedWithMedian.candidate.p50Minutes,null)
})

test('coverage and paired error include the right risk sets for the same endpoint',()=>{
  const min=60_000
  const point=(n)=>({eta:n*min})
  const base={status:'resolved',targetVerified:true,onTime:true,openAt20:true}
  const rows=[
    {...base,actual:100*min,candidate:{...point(90),low:85*min,high:110*min},released:point(140),baseline:point(150)},
    {...base,actual:120*min,candidate:point(125),releasedAbstained:true},
    {...base,status:'open',candidate:point(90),releasedAbstained:true},
    {...base,actual:120*min,candidate:point(130)}, // Prior read failed.
    {...base,actual:120*min,onTime:false,candidate:point(120)},
    {...base,status:'closed before checkpoint',openAt20:false}
  ]
  const s=summarize(rows)
  assert.deepEqual(s.coverage,{candidate:4,released:1,baseline:1})
  assert.equal(s.openAt20,5)
  assert.equal(s.enrolled,6)
  assert.equal(s.newlyCovered.issued,2)
  assert.equal(s.newlyCovered.scored,1)
  assert.equal(s.pairedWithMedian.candidate.p50Minutes,10)
  assert.equal(s.pairedWithMedian.baseline.p50Minutes,50)
  assert.equal(s.absoluteErrors.candidate.insideInterval,1)
  assert.equal(s.absoluteErrors.candidate.medianWidthMinutes,25)
  assert.equal(s.absoluteErrors.candidate.p80Minutes,10)
  assert.equal(s.shadowComparisons.gateShadow.candidate.issued,0)
  const shadow=summarize([{...base,actual:120*min,gateShadow:point(100),baseline:point(90)}])
  assert.equal(shadow.shadowComparisons.gateShadow.pairedCandidate.p80Minutes,20)
  assert.equal(shadow.shadowComparisons.gateShadow.pairedMedian.p80Minutes,30)
  assert.equal(shadow.coverage.candidate,0)
})
