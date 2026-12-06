import {strict as assert} from 'node:assert'
import test from 'node:test'
import {checkpointEstimate,checkpointState,checkpointTrace,mergeTime} from './checkpoint-eta.ts'
import {preferRepositoryMedian,type IssuedForecast} from './pr-forecast-journal.ts'

const minute=60_000,day=1440*minute
const start=Date.UTC(2026,8,3,15),at=start+20*minute
const iso=(t:number)=>new Date(t).toISOString()

test('reconstructs draft and human-review context at the cutoff, preserving unknowns',()=>{
  const p={author:{login:'writer'},isDraft:false,checkpointDraft:{pageInfo:{hasNextPage:false},
    nodes:[{__typename:'ReadyForReviewEvent',createdAt:iso(at+minute)}]},checkpointReviews:{pageInfo:{hasNextPage:true},nodes:[
      {submittedAt:iso(start),author:{__typename:'User',login:'WRITER'}},
      {submittedAt:iso(start),author:{__typename:'Bot',login:'bot'}},
      {submittedAt:iso(at+minute),author:{__typename:'User',login:'reviewer'}}]}}
  assert.deepEqual(checkpointState(checkpointTrace(p),at),{draft:true,reviewed:undefined})
  assert.deepEqual(checkpointState(checkpointTrace(p),at+minute),{draft:false,reviewed:true})
  p.checkpointReviews.pageInfo.hasNextPage=false
  assert.equal(checkpointState(checkpointTrace(p),at).reviewed,false)
  p.checkpointDraft.pageInfo.hasNextPage=true
  assert.equal(checkpointState(checkpointTrace(p),at).draft,undefined)
})

test('a +20m forecast uses completed survivors available by the landmark and caps the estimate at their range',()=>{
  const target={pull:1,opened:start,started:start-day,author:'alice',draft:false,reviewed:true}
  const goals=[50,60,70,400,450,500,550].map((minutes,i)=>{
    const opened=start-(10-i)*day
    return {pull:i+2,issue:i+200,opened,started:opened-day,merged:opened+minutes*minute,closed:opened+minutes*minute,
      author:i<3 ? 'alice' : 'bob',trace:{draft:i>=3,transitions:[],reviewsComplete:true,...(i<3 && {reviewAt:opened+minute})}}
  })
  const forecast=checkpointEstimate(target,goals,goals,at)!
  const other=checkpointEstimate({...target,author:'bob',draft:true,reviewed:false},goals,goals,at)!
  assert.ok(forecast.eta<other.eta)
  assert.ok(forecast.eta>=forecast.etaLow && forecast.eta<=forecast.etaHigh)
  const future={...goals[0],pull:91,closed:at+minute}
  const mergedBefore={...goals[0],pull:92,merged:goals[0].opened+20*minute}
  assert.deepEqual(checkpointEstimate(target,[...goals,future,mergedBefore],goals,at),forecast)
  assert.equal(checkpointEstimate(target,goals.slice(0,2),goals,at),undefined)
  assert.equal(checkpointEstimate(target,goals,goals,at-1),undefined)
  assert.equal(mergeTime({state:'MERGED',number:2,isCrossRepository:false,baseRefName:'main',repository:{nameWithOwner:'a/b'},
    createdAt:iso(start),mergedAt:iso(at+minute)},'a/b','main',at),undefined)
})

test('merge timing transfers author-specific waits only from known surviving merges',()=>{
  const target={pull:1,opened:start,started:start-day,author:'quick'}
  const goals=[30,70,100,170,300,500].map((duration,i)=>{
    const opened=start-(40+i)*day
    return {pull:i+2,issue:i+200,opened,started:opened-day,merged:opened+duration*minute,closed:opened+duration*minute}
  })
  const merges=Array.from({length:60},(_,i)=>{
    const opened=start-(i+3)*day,fast=i%2===0
    return {pull:100+i,opened,merged:opened+(fast ? 35 : 400)*minute,author:fast ? 'quick' : 'slow'}
  })
  const predict=(author:string,history=merges)=>checkpointEstimate({...target,author},goals,history,at)!.eta
  assert.ok(predict('quick')<predict('slow'))
  assert.equal(predict('quick',[...merges,{pull:903,author:'quick',opened:start-day,merged:at+minute}]),predict('quick'))
  assert.equal(preferRepositoryMedian(goals.map(g=>({stage:'20-minute',issue:g.issue,pull:g.pull,opened:1,
    at:10,modelEta:80,simpleEta:50,closed:53,checkpointModel:true})), '20-minute',100,3),false)
})

test('selecting a checkpoint forecast uses scores from the same algorithm generation',()=>{
  const records:IssuedForecast[]=Array.from({length:5},(_,i)=>({stage:'20-minute',issue:i+20,pull:i+1,opened:1,at:10,
    modelEta:80,simpleEta:50,closed:53}))
  assert.equal(preferRepositoryMedian(records,'20-minute',100,true),false)
  assert.equal(preferRepositoryMedian(records.map(r=>({...r,checkpointModel:true})),'20-minute',100,true),true)
})
