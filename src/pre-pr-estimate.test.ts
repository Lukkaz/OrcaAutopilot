import test from 'node:test'
import assert from 'node:assert/strict'
import {readPrePrRecords,scorePrePr,type PrePrRead} from './pre-pr-estimate.ts'

const minute=60_000, now=Date.UTC(2026,11,4,12)
const work={issue:10,branch:'feature'}
const read:PrePrRead={branches:[work],records:[],repositoryId:'R',viewerId:'V',save:async()=>{}}
const goal={number:10,createdAt:new Date(now-10*minute).toISOString(),state:'OPEN',stateReason:null,
  closedByPullRequestsReferences:{totalCount:0},issueDependenciesSummary:{blockedBy:0}}
const samples=[20,30,40].map(m=>({ageAtPull:15*minute,duration:m*minute}))
const open=new Map([[10,goal]]), heads=new Set(['feature'])

test('compares age-matched pre-PR issues, identifies broader and cold-start baselines',()=>{
  const estimate=(evidence:typeof samples)=>scorePrePr(read,open,heads,evidence,now,'main').predictions[0]
  assert.deepEqual(estimate(samples),{...work,basis:'issues',startedAt:now,eta:now+20*minute,samples:3})
  assert.equal(estimate(samples.map(s=>({...s,ageAtPull:minute}))).basis,'baseline')
  assert.equal(estimate([]).basis,'initial')
  assert.equal(estimate([]).eta,now+60*minute)
  assert.deepEqual(scorePrePr(read,open,new Set(),samples,now,'main').records,[])
  assert.deepEqual(scorePrePr(read,open,heads,samples,now,'feature').records,[])
  assert.deepEqual(scorePrePr(read,new Map([[10,{...goal,closedByPullRequestsReferences:{totalCount:1}}]]),heads,samples,now,'main').records,[])
})

test('freezes the first prediction, survives restart and scores once after the branch disappears',()=>{
  const first=scorePrePr(read,open,heads,samples,now,'main')
  const reload={...read,records:readPrePrRecords(JSON.parse(JSON.stringify(first.records)))}
  assert.deepEqual(scorePrePr(reload,open,heads,[],now+minute,'main').predictions,first.predictions)
  const inactive={...reload,branches:[]}
  assert.equal(scorePrePr(inactive,new Map(),heads,[],now+minute,'main').accuracy.pending,1)
  const closedAt=now+25*minute
  const closure=(reason:string)=>new Map([[10,{state:'CLOSED',stateReason:reason,closedAt:new Date(closedAt).toISOString()}]])
  const result=scorePrePr(inactive,closure('COMPLETED'),heads,[],closedAt+minute,'main')
  assert.deepEqual(result.accuracy,{pending:0,completed:1,medianErrorMs:5*minute,latest:{...first.records[0],closedAt}})
  assert.deepEqual(scorePrePr({...inactive,records:result.records},closure('COMPLETED'),heads,[],closedAt+2*minute,'main'),result)
  assert.deepEqual(scorePrePr(inactive,closure('NOT_PLANNED'),heads,[],closedAt,'main').records,[])
})

test('learns from distinct scored goals and includes unresolved branches in time at risk',()=>{
  const records=[1,2,3].map((issue,i)=>({...work,issue,basis:'initial' as const,samples:0,startedAt:now-60*minute,
    eta:now,closedAt:now-(50-i*10)*minute}))
  const predictions=(history:PrePrRead['records'])=>scorePrePr({...read,records:history},open,heads,[],now,'main').predictions
  assert.deepEqual(predictions(records)[0],{...work,basis:'branches',samples:3,eta:now+20*minute,startedAt:now})
  const pending=[4,5,6,7].map(issue=>({...records[0],issue,closedAt:undefined}))
  assert.equal(predictions([...records,...pending])[0].basis,'initial')
})

test('an overdue branch uses the surviving tail without moving its original forecast',()=>{
  const durations=[15,15,15,15,40,60,80].map(m=>({ageAtPull:m*minute-1,duration:m*minute}))
  const first=scorePrePr(read,open,heads,durations,now,'main')
  const stored={...read,records:first.records}
  const later=scorePrePr(stored,open,heads,durations,now+25*minute,'main')
  const again=scorePrePr(stored,open,heads,durations,now+26*minute,'main')
  assert.equal(later.predictions[0].revised,true)
  assert.ok(later.predictions[0].eta>now+25*minute)
  assert.equal(again.predictions[0].eta,later.predictions[0].eta)
  assert.equal(later.records[0].eta,first.records[0].eta)
  assert.equal(later.records[0].revision?.eta,later.predictions[0].eta)
})
