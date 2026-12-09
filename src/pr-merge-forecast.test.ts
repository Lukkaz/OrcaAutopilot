import assert from 'node:assert/strict'
import test from 'node:test'
import { createPullMergePool, estimatePullMerge, observePullMergePool, pullMergeModel, type PullMergePool } from './pr-merge-forecast.ts'
import {gatePolicy} from './pr-milestones.ts'

const minute=60_000, now=Date.UTC(2026,11,4,20)
const ref={nameWithOwner:'team/repo'}, repo={...ref,defaultBranchRef:{name:'main'}}
const oid='a'.repeat(40), iso=(time:number)=>new Date(time).toISOString()
const page=<T>(nodes:T[])=>({nodes,pageInfo:{hasNextPage:false}})
function pull(number:number,baseRefName='main') {
  return {number,repository:ref,baseRefName,isCrossRepository:false,goalIssue:{nodes:[],totalCount:0}}
}
function merged(number:number,minutes:number,base='main') {
  const start=now-1440*minute
  return {...pull(number,base),state:'MERGED',createdAt:iso(start),mergedAt:iso(start+minutes*minute)}
}
function open(number=1,age=10,base='main') {
  return {...pull(number,base),state:'OPEN',createdAt:iso(now-age*minute),updatedAt:iso(now),mergedAt:null,
    headRefName:'topic/'+number,headRepository:ref,headRefOid:oid,isDraft:false,mergeable:'MERGEABLE',
    mergeStateStatus:'UNSTABLE',reviewDecision:'REVIEW_REQUIRED',latestReviews:page([]),latestOpinionatedReviews:page([]),
    closingIssuesReferences:page([]),
    commits:{nodes:[{commit:{oid,statusCheckRollup:{state:'PENDING',contexts:{totalCount:1,
      ...page([{__typename:'CheckRun',status:'IN_PROGRESS',conclusion:null}])}}}}]}}
}
const history=(base='main')=>[8,20,30,40,50].map((duration,index)=>merged(index+2,duration,base))
const forecast=(pr:unknown,mergedNodes:unknown=history(),openNodes:unknown=[pr])=>
  estimatePullMerge(pr,mergedNodes,openNodes,repo,now)

test('pending head CI and ordinary review are included in PR calendar time',()=>{
  const current=open()
  assert.deepEqual(forecast(current),{
    prOpenedAt:now-10*minute,eta:now+20*minute,samples:4})
  const green={__typename:'StatusContext',state:'SUCCESS'}
  const commit={oid,statusCheckRollup:{state:'SUCCESS',contexts:{...page([green]),totalCount:1}}}
  assert.deepEqual(forecast({...current,mergeStateStatus:'CLEAN',commits:{nodes:[{commit}]}}),forecast(current))
})

test('uses matching case-sensitive targets and unlinked intake in the same repository',()=>{
  const stacked=open(1,10,'stack/A')
  assert.equal(forecast(stacked),undefined)
  assert.equal(forecast(stacked,history('stack/a')),undefined)
  assert.equal(forecast(stacked,history('stack/A'))?.samples,4)
  const few=history().slice(0,3), invalid={...merged(10,40)}
  for (const fields of [{repository:{nameWithOwner:'other/repo'}},{isCrossRepository:true},
    {baseRefName:'Main'},{state:'CLOSED'},{goalIssue:{totalCount:1,nodes:[{}]}},
    {createdAt:'2026-02-31T00:00:00Z'},{mergedAt:iso(now+minute)},{mergedAt:invalid.createdAt},
    {createdAt:iso(now-36*86400000),mergedAt:iso(now-35*86400000)}]) {
    assert.equal(forecast(open(),[...few,{...invalid,...fields}]),undefined)
  }
  const current=open()
  for (const fields of [{goalIssue:{totalCount:1,nodes:[{}]}},{closingIssuesReferences:page([{}])},
    {closingIssuesReferences:{nodes:[],pageInfo:{hasNextPage:true}}},{state:'CLOSED'},{mergedAt:iso(now)},
    {headRepository:{nameWithOwner:'fork/repo'}},{updatedAt:iso(now+minute)},
    {createdAt:'yesterday'},{updatedAt:iso(now-20*minute)}]) {
    assert.equal(forecast({...current,...fields}),undefined)
  }
})

test('open peers influence the median even when the upper quartile is unknown',()=>{
  const current=open(), long=open(20,1000)
  assert.deepEqual(forecast(current,history(),[current,long]),{
    prOpenedAt:now-10*minute,eta:now+30*minute,samples:4})
  assert.equal(forecast(current,history(),[current,long,open(21,90)])?.eta,now+30*minute)
  assert.equal(forecast(current,history(),[current,long,...[21,22,23,24].map(id=>open(id,90))]),undefined)
  assert.deepEqual(forecast(current,history(),[current,open(20,8),open(21,1000,'side')]),forecast(current))
  assert.equal(forecast(current,history(),[current,{...long,createdAt:null}]),undefined)
  assert.equal(forecast(current,history(),[current,{...long,goalIssue:null}]),undefined)
  assert.equal(forecast(current,history(),[long]),undefined)
  assert.equal(forecast(current,history(),[current,{...current}]),undefined)
  assert.equal(forecast(current,[...history(),merged(1,100)]),undefined)
  assert.equal(forecast(current,[...history(),merged(3,40)]),undefined)
})

test('withholds for a stale candidate or a sparsely supported tail',()=>{
  const current=open()
  const stale=open(1,2*1440)
  assert.equal(forecast({...stale,updatedAt:stale.createdAt}),undefined)
  const longLived=[merged(3,30),merged(4,40),merged(5,50)]
  const shortLived=Array.from({length:12},(_,i)=>merged(i+10,5))
  assert.equal(forecast(current,[...longLived,...shortLived]),undefined)
  assert.equal(forecast(current,[...longLived,...shortLived.slice(0,9)])?.samples,3)
  assert.deepEqual(estimatePullMerge(current,history(),[current],ref.nameWithOwner,now),forecast(current))
})

test('explicit blockers, stale heads and incomplete check or review evidence withhold timing',()=>{
  const current=open()
  for (const fields of [{mergeable:'CONFLICTING'},{mergeStateStatus:'BEHIND'},{mergeStateStatus:'BLOCKED'},
    {isDraft:true},{reviewDecision:'CHANGES_REQUESTED'},{latestReviews:null},
    {latestOpinionatedReviews:page([{author:{__typename:'User',login:'reviewer'},state:'CHANGES_REQUESTED'}])},
    {commits:null},{headRefOid:'b'.repeat(40)}]) {
    assert.equal(forecast({...current,...fields}),undefined)
  }
  const rollup=current.commits.nodes[0].commit.statusCheckRollup
  for (const fields of [{state:'FAILURE'},{contexts:{...rollup.contexts,totalCount:2}},
    {contexts:{...rollup.contexts,pageInfo:{hasNextPage:true}}},
    {contexts:{...rollup.contexts,totalCount:2,nodes:[...rollup.contexts.nodes,
      {__typename:'CheckRun',status:'COMPLETED',conclusion:'FAILURE'}]}}]) {
    const commit={oid,statusCheckRollup:{...rollup,...fields}}
    assert.equal(forecast({...current,commits:{nodes:[{commit}]}}),undefined)
  }
})

const noRollup={nodes:[{commit:{oid,statusCheckRollup:null}}]}
const unknownPolicy=gatePolicy(undefined)
const noRequiredChecks=gatePolicy({branchProtectionRule:null,refUpdateRule:null,rules:page([])})
function model(pr:ReturnType<typeof open> | Record<string,unknown>, options:{
  merged?:unknown[]; peers?:unknown[]; closed?:unknown[]; checks?:string; review?:string; policy?:typeof unknownPolicy
}={}) {
  return pullMergeModel(pr,options.merged ?? history(),[pr,...options.peers ?? []],options.closed ?? [],
    ref.nameWithOwner,'main',now,options.policy ?? unknownPolicy,{checks:options.checks ?? 'UNKNOWN',review:options.review ?? 'REVIEW_REQUIRED'})
}

test('the ordinary baseline issues a range while CI coverage and review remain explicitly unresolved',()=>{
  const pr={...open(),commits:noRollup,mergeStateStatus:'BLOCKED'}
  const unknown=model(pr)
  assert.equal(unknown.prMergeCi,'unknown')
  assert.equal(unknown.prMergeSteps?.review,'waiting')
  assert.equal(unknown.prMergeSteps?.remaining,undefined)
  assert.deepEqual(unknown.prMergeForecast,{prOpenedAt:now-10*minute,eta:now+25*minute,
    etaLow:now+10*minute,etaHigh:now+40*minute,samples:4})
  assert.equal(unknown.prMergeForecastCohortShadow?.eta,now+20*minute)
  assert.equal(model(pr,{policy:noRequiredChecks}).prMergeCi,'not-required')
  assert.equal(model({...pr,headRefOid:'b'.repeat(40)}).prMergeForecastReason,'unverified')
  assert.equal(model({...pr,reviewDecision:'CHANGES_REQUESTED'},{review:'CHANGES_REQUESTED'}).prMergeForecastReason,'rework')
  assert.equal(model(pr,{review:'NONE'}).prMergeForecastReason,'blocked')
  const failedCommit={oid,statusCheckRollup:{state:'FAILURE'}}
  assert.equal(model({...pr,commits:{nodes:[{commit:failedCommit}]}},{checks:'FAILURE'}).prMergeForecastReason,'rework')
})

test('exact stacked base supplies independently timed history and a verified parent association',()=>{
  const pr=open(1,10,'topic/20'), parent=open(20)
  const result=model(pr,{merged:history('topic/20'),peers:[parent]})
  assert.equal(result.prMergeForecast?.samples,4)
  assert.equal(result.prMergeBasePull,20)
  assert.equal(model(pr,{merged:history('Topic/20'),peers:[parent]}).prMergeForecastReason,'history')
  const fork={...parent,headRepository:{nameWithOwner:'other/repo'},isCrossRepository:true}
  assert.equal(model(pr,{merged:history('topic/20'),peers:[fork]}).prMergeBasePull,undefined)
})

test('default-base merge forecasts use the repository median even when exact-history support is sparse',()=>{
  const past=[merged(5,20,'release'),merged(6,40,'main'),{...merged(7,70,'other'),isCrossRepository:true},
    merged(8,5),merged(9,15,'release'),{...merged(10,50),mergedAt:iso(now+minute)},
    {...merged(11,30),repository:{nameWithOwner:'different/repo'}},merged(5,20,'release')]
  const result=model(open(),{merged:past})
  assert.equal(result.prMergeForecast?.samples,4)
  assert.equal(result.prMergeForecast?.eta,now+20*minute)
  assert.equal(result.prMergeForecastCohortShadow,undefined)
  assert.equal(model(open(1,10,'stack'),{merged:past}).prMergeForecast,undefined)
  assert.equal(model({...open(),mergeable:'CONFLICTING'},{merged:past}).prMergeForecast,undefined)
})

test('non-merges affect only the shadow candidate and sparse points remain unpromoted',()=>{
  const pr=open(), merged=[mergedPull(2,25),mergedPull(3,60)]
  function mergedPull(id:number,duration:number) {
    return {...history()[0],number:id,mergedAt:iso(now-(1440-duration)*minute)}
  }
  const closed={...merged[0],number:44,state:'CLOSED',mergedAt:null,closedAt:iso(now-(1440-20)*minute)}
  const sparse=model(pr,{merged,closed:[closed]})
  assert.equal(sparse.prMergeForecastReason,'history')
  assert.equal(sparse.prMergeForecast,undefined)
  assert.equal(sparse.prMergeForecastShadow?.samples,2)
  const later={...closed,closedAt:iso(now-(1440-30)*minute)}
  const peers=[open(40,20),open(41,35)]
  const withClose=model(pr,{merged:history(),peers,closed:[later]})
  const withoutClose=model(pr,{merged:history(),peers})
  assert.deepEqual(withClose.prMergeForecast,withoutClose.prMergeForecast)
  assert.equal(withClose.prMergeForecastShadow?.nonMerges,1)
  assert.equal(withoutClose.prMergeForecastShadow?.nonMerges,0)
})

test('outside-horizon, stale evidence and elapsed comparable merges have distinct reasons',()=>{
  assert.equal(model(open(1,90)).prMergeForecastReason,'overdue')
  assert.equal(model(open(1,8*1440)).prMergeForecastReason,'outside-horizon')
  assert.equal(model({...open(1,8*1440),updatedAt:iso(now-2*1440*minute)}).prMergeForecastReason,'stale')
})

function donor(pool:PullMergePool, repository:string, durations:number[], options:{
  account?:string; at?:number; base?:string; addRisk?:boolean; policy?:typeof unknownPolicy
}={}) {
  const at=options.at ?? now-minute, base=options.base ?? 'main'
  const source={nameWithOwner:repository}
  const mergedNodes=durations.map((duration,i)=>({...merged(10+i,duration,base),repository:source}))
  const peer={...open(1,options.addRisk ? 40 : 2,base),repository:source,headRepository:source,
    commits:noRollup,reviewDecision:null}
  const closed={...merged(90,45,base),repository:source,state:'CLOSED',mergedAt:null,closedAt:iso(now-1395*minute)}
  observePullMergePool(pool,{account:options.account ?? 'viewer',repository,defaultBase:'main',observedAt:at,
    policy:options.policy ?? unknownPolicy,merged:mergedNodes,open:[peer],closed:options.addRisk ? [closed] : []})
}
function withPool(pool:PullMergePool, row={...open(),commits:noRollup,reviewDecision:null}, account='viewer') {
  return pullMergeModel(row,[],[row],[],ref.nameWithOwner,'main',now,unknownPolicy,{checks:'UNKNOWN',review:'NONE'},{pool,account})
}

test('zero-local merges can borrow from two same-workflow repositories without promoting the candidate',()=>{
  const pool=createPullMergePool()
  donor(pool,'team/voluminous',Array(25).fill(200))
  assert.equal(withPool(pool).prMergeForecastShadow,undefined)
  donor(pool,'team/lighter',[30,30])
  const result=withPool(pool)
  assert.equal(result.prMergeForecast,undefined)
  assert.equal(result.prMergeForecastReason,'history')
  assert.equal(result.prMergeForecastShadow?.eta,now+20*minute)
  assert.deepEqual([result.prMergeForecastShadow?.localSamples,result.prMergeForecastShadow?.donorSamples,
    result.prMergeForecastShadow?.donorRepositories],[0,27,2])
  donor(pool,'team/risk-only',[],{addRisk:true})
  const shadow=withPool(pool).prMergeForecastShadow
  assert.deepEqual([shadow?.donorRepositories,shadow?.donorCensored,shadow?.donorNonMerges],[3,1,1])
})

test('donor retries, account, base, workflow, and source cutoff preserve isolated support',()=>{
  const pool=createPullMergePool()
  donor(pool,'team/a',[30,30])
  donor(pool,'team/a',[50,50])
  donor(pool,'team/a',[75,75],{at:now-2*minute})
  donor(pool,'team/other-account',[30,30],{account:'different'})
  donor(pool,'team/on-cutoff',[30,30],{at:now})
  donor(pool,'team/after-cutoff',[30,30],{at:now+minute})
  donor(pool,'team/future-outcomes',[1500,1500])
  donor(pool,'team/alternate',[30,30],{base:'release'})
  donor(pool,'team/other-workflow',[30,30],{policy:noRequiredChecks})
  donor(pool,'team/stale-donor',[30,30],{at:now-8*1440*minute})
  donor(pool,'team/repo',[30,30])
  assert.equal(withPool(pool).prMergeForecastShadow,undefined)
  donor(pool,'team/b',[40,40])
  assert.equal(withPool(pool).prMergeForecastShadow?.donorSamples,4)
  assert.equal(withPool(pool).prMergeForecastShadow?.eta,now+20*minute)
  assert.equal(withPool(pool,undefined,'different').prMergeForecastShadow,undefined)
})
