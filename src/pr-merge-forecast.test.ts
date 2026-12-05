import assert from 'node:assert/strict'
import test from 'node:test'
import { estimatePullMerge } from './pr-merge-forecast.ts'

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
