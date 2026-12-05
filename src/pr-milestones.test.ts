import test from 'node:test'
import assert from 'node:assert/strict'
import {gatePolicy,milestoneEstimate} from './pr-milestones.ts'
import {gateState,observedStepForecast,type IssuedForecast} from './pr-forecast-journal.ts'

const t=Date.UTC(2026,10,1),m=60_000
const iso=(n:number)=>new Date(t+n*m).toISOString()
const head='a'.repeat(40)
const policy=gatePolicy({branchProtectionRule:null,refUpdateRule:null,rules:{pageInfo:{hasNextPage:false},nodes:[
  {type:'REQUIRED_STATUS_CHECKS',parameters:{requiredStatusChecks:[{context:'unit',integrationId:5},{context:'integration',integrationId:5}]}},
  {type:'PULL_REQUEST',parameters:{requiredApprovingReviewCount:1}}
]}})
function pull(open:number,finish:number,decision:string|null='REVIEW_REQUIRED') {
  const checks=['unit','integration'].map((name,i)=>({name,__typename:'CheckRun',checkSuite:{app:{databaseId:5}},
    status:'COMPLETED',conclusion:'SUCCESS',startedAt:iso(open+1),completedAt:iso(open+(i ? finish : 5))}))
  const commit={oid:head,statusCheckRollup:{contexts:{totalCount:2,nodes:checks,pageInfo:{hasNextPage:false}}}}
  return {createdAt:iso(open),headRefOid:head,reviewDecision:decision,author:{login:'author'},
    milestoneCommits:{totalCount:1,nodes:[{commit}],pageInfo:{hasPreviousPage:false}},
    milestoneHeadEvents:{nodes:[],pageInfo:{hasNextPage:false}},milestoneReviews:{totalCount:1,pageInfo:{hasNextPage:false},
      nodes:[{state:'APPROVED',authorCanPushToRepository:true,submittedAt:iso(open+15),author:{__typename:'User',login:'reviewer'},commit:{oid:head}}]}}
}
test('a required check earns credit once; waiting, failed checks and elapsed time do not advance it',()=>{
  const pr=pull(0,50)
  const checks=pr.milestoneCommits.nodes[0].commit.statusCheckRollup.contexts.nodes
  checks[1].status='IN_PROGRESS'
  const read=(age:number)=>milestoneEstimate(pr,policy,t+age*m,[])!.steps
  assert.equal(read(20).remaining,75)
  assert.equal(read(30).remaining,75)
  checks[1].status='COMPLETED'
  checks[1].completedAt=iso(31)
  checks[1].conclusion='FAILURE'
  assert.deepEqual([read(32).ci,read(35).remaining],['rework',75])
  checks[1].conclusion='SUCCESS'
  pr.reviewDecision='APPROVED'
  assert.deepEqual([read(36).passedChecks,read(36).review,read(36).remaining],[2,'passed',25])
  checks[1].checkSuite.app.databaseId=2
  assert.equal(read(37).passedChecks,1)
  pr.headRefOid='b'.repeat(40)
  assert.equal(milestoneEstimate(pr,policy,t+37*m,[]),undefined)
})
test('matches joint CI and review state at the checkpoint and measures actual wall time to closure',()=>{
  const current=pull(0,40,'APPROVED')
  const peers=[-1000,-900,-800].map((open,i)=>({raw:pull(open,40),opened:t+open*m,merged:t+(open+50+i*10)*m,closed:t+(open+50+i*10)*m}))
  const result=milestoneEstimate(current,policy,t+20*m,peers,false)!
  assert.equal(result.steps.ci,'waiting')
  assert.equal(result.steps.review,'passed')
  assert.equal(result.steps.basis,'history')
  assert.equal(result.range?.eta,t+60*m)
  assert.equal(result.range?.samples,3)
  const unknown=[1,2,3].map(i=>({raw:{},opened:t-i*100*m}))
  assert.equal(milestoneEstimate(current,policy,t+20*m,[...peers,...unknown],false)?.range,undefined)
  current.milestoneReviews.nodes[0].authorCanPushToRepository=false
  assert.equal(milestoneEstimate(current,policy,t+20*m,peers,false)?.steps.review,'waiting')
  current.milestoneReviews.nodes[0].authorCanPushToRepository=true
  current.reviewDecision=null
  assert.equal(milestoneEstimate(current,policy,t+20*m,[],true)?.steps.review,'unknown')
  current.milestoneReviews.nodes[0].submittedAt=iso(22)
  assert.equal(milestoneEstimate(current,policy,t+20*m,peers,false)?.steps.review,'waiting')
  current.milestoneCommits.totalCount=4
  assert.equal(milestoneEstimate(current,policy,t+20*m,peers,false),undefined)
})
test('a common CI state cannot move the checkpoint ETA without observed contrasting peers',()=>{
  const current=pull(0,10,'APPROVED')
  const peer=(i:number,fast:boolean)=>{
    const open=-2000-i*150, duration=fast ? 50 : 130
    return {raw:pull(open,fast ? 10 : 60,'APPROVED'),opened:t+open*m,merged:t+(open+duration)*m,closed:t+(open+duration)*m}
  }
  const passed=[0,1,2,3].map(i=>peer(i,true)),waiting=[4,5,6,7,8].map(i=>peer(i,false))
  assert.equal(milestoneEstimate(current,policy,t+20*m,passed)?.gateFactor,1)
  assert.ok(milestoneEstimate(current,policy,t+20*m,[...passed,...waiting])!.gateFactor!<1)
})

test('optional and incomplete requirements cannot award progress; three prior repairs can supply a repair ETA',()=>{
  const current=pull(0,40)
  const observed=gatePolicy({branchProtectionRule:null,refUpdateRule:null,rules:{nodes:[],pageInfo:{hasNextPage:false}}})
  assert.equal(milestoneEstimate(current,observed,t+20*m,[])?.steps.remaining,undefined)
  const run=current.milestoneCommits.nodes[0].commit.statusCheckRollup.contexts.nodes[0]
  run.conclusion='FAILURE'
  const steps=milestoneEstimate(current,policy,t+20*m,[])!.steps
  const key=gateState(steps)!
  const history:IssuedForecast[]=[50,80,90].map((duration,i)=>({pull:i+1,issue:i+10,stage:'20-minute',
    gateState:key,opened:t-200*m,at:t-180*m,closed:t-(180-duration)*m}))
  assert.equal(observedStepForecast(history,steps,20,t,t+20*m)?.eta,t+100*m)
  assert.equal(observedStepForecast(history,steps,20,t,t+22*m)?.eta,t+100*m)
  assert.equal(observedStepForecast(history.slice(1),steps,20,t,t+20*m),undefined)
})
