import assert from 'node:assert/strict'
import test from 'node:test'
import { pullGoalForecast, pullGoalModel } from './pull-goal.ts'

const repository='team/repo', ref={nameWithOwner:repository}, now=Date.UTC(2026,11,4,15)
const minute=60_000
const iso=(value:number)=>new Date(value).toISOString()
const one=<T>(node:T)=>({totalCount:1,nodes:[node]})
function pull(number:number, duration?:number, lead=90) {
  const opened=now-(duration===undefined ? 10:1440)*minute
  const closed=duration===undefined ? null:iso(opened+duration*minute)
  const issue={number:100+number,repository:ref,createdAt:iso(opened-lead*minute),closedAt:closed,
    state:closed ? 'CLOSED':'OPEN',stateReason:closed ? 'COMPLETED':null,
    subIssuesSummary:{total:0},issueDependenciesSummary:{blockedBy:0},
    closing:one({number,repository:ref}),changes:{pageInfo:{hasPreviousPage:false},
      totalCount:47,nodes:closed ? [{__typename:'ClosedEvent',closer:{__typename:'PullRequest',number,repository:ref}}]:[]}}
  return {number,repository:ref,createdAt:iso(opened),state:closed ? 'MERGED':'OPEN',
    isCrossRepository:false,baseRefName:'main',updatedAt:iso(opened),mergedAt:closed,goalIssue:one(issue)}
}
const history=()=>[8,20,30,40].map((duration,i)=>pull(i+2,duration))
const forecast=(p:unknown=pull(1),merged:unknown=history(),eligible=true,at=now)=>
  pullGoalForecast(repository,'main',p,merged,at,eligible)

test('uses whole issue age and conditional times through actual parent closure',()=>{
  // The 8-minute PR had already finished by the current PR age of 10 minutes.
  // The remaining durations are 10, 20 and 30 minutes. The parent is 100 minutes old.
  const result=forecast()!
  assert.deepEqual(result,{percentComplete:83,eta:now+20*minute,etaLow:now+10*minute,etaHigh:now+30*minute,samples:3})
  assert.equal(forecast(pull(1,undefined,60))?.percentComplete,77)
  const delayed=history()
  for (const p of delayed) p.goalIssue.nodes[0].closedAt=iso(Date.parse(p.mergedAt!)+4*minute)
  // The 8-minute merge is still ineligible even if its issue closed at minute 12.
  assert.equal(forecast(pull(1),delayed)?.eta,now+24*minute)
})

test('requires an unambiguous, open, same-repository issue and a usable unblocked PR',()=>{
  const change=(edit:(p:ReturnType<typeof pull>)=>void)=>{
    const p=pull(1)
    edit(p)
    assert.equal(forecast(p),undefined)
  }
  change(p=>{p.goalIssue.totalCount=2})
  change(p=>{p.goalIssue.nodes[0].closing.totalCount=2})
  change(p=>{p.goalIssue.nodes[0].closing.nodes[0].number++})
  change(p=>{p.goalIssue.nodes[0].closing.nodes[0].repository={nameWithOwner:'another/repo'}})
  change(p=>{p.goalIssue.nodes[0].repository={nameWithOwner:'another/repo'}})
  change(p=>{p.goalIssue.nodes[0].issueDependenciesSummary.blockedBy=1})
  change(p=>{p.goalIssue.nodes[0].subIssuesSummary.total=2})
  change(p=>{p.goalIssue.nodes[0].changes.pageInfo.hasPreviousPage=true})
  change(p=>{p.goalIssue.nodes[0].createdAt=iso(now)})
  change(p=>{p.baseRefName='stacked'})
  change(p=>{p.isCrossRepository=true})
  assert.equal(forecast(pull(1),history(),false),undefined)
})

test('requires independent, recent, comparable successful closures by their exact PR',()=>{
  const rejected=(edit:(p:ReturnType<typeof pull>)=>void)=>{
    const rows=history()
    edit(rows[1])
    assert.equal(forecast(pull(1),rows),undefined)
  }
  rejected(p=>{p.goalIssue.nodes[0].stateReason='NOT_PLANNED'})
  rejected(p=>{p.goalIssue.nodes[0].changes.pageInfo.hasPreviousPage=true})
  rejected(p=>{const nodes=p.goalIssue.nodes[0].changes.nodes;nodes.unshift({...nodes[0],__typename:'ReopenedEvent'})})
  rejected(p=>{p.goalIssue.nodes[0].changes.nodes[0].closer.__typename='Commit'})
  rejected(p=>{p.goalIssue.nodes[0].changes.nodes[0].closer.number++})
  rejected(p=>{p.goalIssue.nodes[0].changes.nodes[0].closer.repository={nameWithOwner:'team/other'}})
  rejected(p=>{p.goalIssue.nodes[0].closedAt=iso(Date.parse(p.mergedAt!)-minute)})
  rejected(p=>{p.goalIssue.nodes[0].createdAt=iso(Date.parse(p.createdAt)-12*60*minute)})
  rejected(p=>{p.goalIssue.nodes[0].closedAt=iso(now+minute)})
  const duplicate=history()
  assert.equal(forecast(pull(1),[...duplicate,duplicate[1]]),undefined)
  assert.equal(forecast(pull(1),[null,{},...history().slice(0,3)]),undefined)
})

test('withholds after inactivity, overlong outcomes or an unsupported tail',()=>{
  assert.equal(forecast(pull(1),history(),true,now+25*60*minute),undefined)
  const rows=history()
  rows.push(...Array.from({length:12},(_,i)=>pull(20+i,5)))
  assert.equal(forecast(pull(1),rows),undefined)
  assert.equal(forecast(pull(1),history(),true,now+30*minute),undefined)
  const old=history()
  for (const p of old) {
    const shift=(date:string)=>iso(Date.parse(date)-31*24*60*minute)
    const issue=p.goalIssue.nodes[0]
    p.createdAt=shift(p.createdAt)
    p.mergedAt=shift(p.mergedAt!)
    issue.createdAt=shift(issue.createdAt)
    issue.closedAt=shift(issue.closedAt!)
  }
  assert.equal(forecast(pull(1),old),undefined)
})

const sha='b'.repeat(40)
function checked(p:ReturnType<typeof pull>, at:number) {
  const nodes=[{__typename:'CheckRun',status:'COMPLETED',conclusion:'SUCCESS',completedAt:iso(at)}]
  return {...p,headRefOid:sha,commits:{nodes:[{commit:{oid:sha,statusCheckRollup:{state:'SUCCESS',
    contexts:{totalCount:1,pageInfo:{hasNextPage:false},nodes}}}}]}}
}
function longOpen(number:number, age:number) {
  const p=pull(number)
  p.createdAt=iso(now-age*minute)
  p.goalIssue.nodes[0].createdAt=iso(now-(age+90)*minute)
  return p
}
test('a recent verified green head can support a closure range after a long in-flight PR',()=>{
  const current=checked(longOpen(1,9*1440),now-5*minute)
  const history=[10,20,25,35,45].map((tail,i)=>{
    const p=pull(i+2,100)
    p.goalIssue.nodes[0].closedAt=iso(Date.parse(p.mergedAt!)+2*minute)
    return checked(p,Date.parse(p.mergedAt!)-tail*minute)
  })
  const peer=checked(longOpen(16,10*1440),now-50*minute)
  const run=(candidate=current,rows=history,peers=[candidate,peer])=>
    pullGoalModel(repository,'main',candidate,rows,now,true,peers)
  assert.deepEqual(run().goalHistoryEvidence,{completed:5,stillOpenAtAge:0,censored:1,
    issueStartedAt:now-(9*1440+90)*minute,prOpenedAt:now-9*1440*minute,shortestPrToCloseMs:102*minute,longestPrToCloseMs:102*minute})
  assert.equal(run().goalForecast,undefined)
  assert.deepEqual(run().goalForecastRange,{cohort:'green-head',samples:5,censored:1,issueStartedAt:now-(9*1440+90)*minute,
    eta:now+22*minute,etaLow:now+7*minute,etaHigh:now+42*minute})

  const rejects=(edit:(p:typeof current)=>void)=>{
    const candidate=structuredClone(current)
    edit(candidate)
    assert.equal(run(candidate).goalForecastRange,undefined)
  }
  rejects(p=>{p.commits.nodes[0].commit.oid='a'.repeat(40)})
  rejects(p=>{p.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage=true})
  rejects(p=>{p.commits.nodes[0].commit.statusCheckRollup.contexts.totalCount=2})
  rejects(p=>{p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].conclusion='SKIPPED'})
  rejects(p=>{p.commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].completedAt=iso(now+minute)})
  assert.equal(run(current,history.slice(1)).goalForecastRange,undefined)
  const postMerge=structuredClone(history)
  postMerge[0].commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0].completedAt=iso(Date.parse(postMerge[0].mergedAt!)+minute)
  assert.equal(run(current,postMerge).goalForecastRange,undefined)
  assert.equal(run(current,history,[current,peer,...[7,8,9,10].map(i=>checked(longOpen(i,700),now-50*minute))]).goalForecastRange,undefined)
})

test('a supported checkpoint on a waiting CI gate records paired ETAs and preserves earned progress',()=>{
  function withCheck(p:ReturnType<typeof pull>,state:string) {
    const opened=Date.parse(p.createdAt)
    const check={__typename:'CheckRun',name:'tests',startedAt:iso(opened+minute),status:state,
      completedAt:state==='COMPLETED' ? iso(opened+35*minute) : null,conclusion:state==='COMPLETED' ? 'SUCCESS' : null}
    return {...p,headRefOid:sha,milestoneHeadEvents:{nodes:[],pageInfo:{hasNextPage:false}},
      milestoneReviews:{nodes:[],totalCount:0,pageInfo:{hasNextPage:false}},
      milestoneCommits:{totalCount:1,nodes:[{commit:{oid:sha,statusCheckRollup:{contexts:{
        nodes:[check],totalCount:1,pageInfo:{hasNextPage:false}}}}}]}}
  }
  const current=withCheck(longOpen(1,20),'IN_PROGRESS')
  const history=[50,70,90,110].map((minutes,i)=>withCheck(pull(i+2,minutes),'COMPLETED'))
  const policy={checks:[{name:'tests'}],approvals:0,known:true,specialReview:false}
  const run=()=>pullGoalModel(repository,'main',current,history,now,true,[current],[],{live:true,policy,stageOnly:true})
  const observed=run()
  assert.equal(observed.goalSteps?.ci,'waiting')
  assert.equal(observed.goalSteps?.passedChecks,0)
  assert.equal(observed.goalForecastRange?.cohort,'checkpoint')
  assert.equal(observed.repositoryMedian?.eta,now+60*minute)
  const check=current.milestoneCommits.nodes[0].commit.statusCheckRollup.contexts.nodes[0]
  Object.assign(check,{status:'COMPLETED',completedAt:iso(now-minute),conclusion:'FAILURE'})
  const failed=run()
  assert.equal(failed.goalSteps?.ci,'rework')
  assert.equal(failed.goalForecastRange,undefined)
  assert.equal(failed.repositoryMedian,undefined)
})

test('unresolved comparable peers bound the intake median without becoming completed samples',()=>{
  const current=pull(1)
  const run=(peerAge:number)=>pullGoalModel(repository,'main',current,history(),now,true,[current,longOpen(8,peerAge)])
  assert.deepEqual(run(5).goalForecast,forecast())
  assert.equal(run(15).goalForecast,undefined)
  assert.deepEqual(run(15).goalForecastRange,{cohort:'similar-intake',eta:now+20*minute,etaLow:now+10*minute,etaHigh:now+30*minute,
    samples:3,censored:1,issueStartedAt:now-100*minute})
  assert.equal(run(50).goalForecast?.eta,now+25*minute)
  assert.equal(run(50).goalForecast?.samples,3)
})
