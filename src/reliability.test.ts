import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { createExecution } from './execution'
import { publicationRecovery, verifyApprovalTarget } from './engine'
import type { Claim, PullRequest } from './github'
import { checkMergeConflict, PipelineController, type PipelineRun, type PipelineTask } from './pipeline'

const head = '1'.repeat(40), next = '2'.repeat(40)
function task(phase: PipelineTask['phase']): PipelineTask {
  return {number:1,title:'Issue',dependsOn:[],phase,attempts:0,activity:[],terminals:['a','r'],
    workspace:'w',branch:'b',author:'a',reviewer:'r',pr:3,head,approvedHead:head}
}
function fixture(phase: PipelineTask['phase']) {
  const run: PipelineRun = {status:'running',config:{id:'r',repository:'o/r',projectId:'p',base:'main',agent:'codex',maxRemediations:1},
    tasks:[task(phase)]}
  const state = {head,conflict:false,negative:false,failed:false}
  const calls: string[] = []
  const controller = () => new PipelineController({load:async()=>structuredClone(run),save:async r=>{Object.assign(run,structuredClone(r))}},
    {create:async()=>{throw Error('unexpected create')}, launch:async(_c,_t,role)=>{calls.push(role);return role + calls.length},
      poll:async (_t,role)=>({state:'done',head:state.head,approved:!state.negative,detail:role + ' receipt'}),
      cleanup:async()=>{throw Error('unexpected cleanup')}},
    {claim:async()=>{},release:async()=>{},pull:async()=>({number:3,url:'pr',head:state.head}),inspect:async()=>{
      checkMergeConflict('OPEN',state.conflict ? 'DIRTY' : 'CLEAN')
      return {head:state.head,merged:false,checks:state.failed ? 'failed' : 'passed',failedChecks:state.failed ? ['test: FAILURE'] : []}
    },merge:async()=>{throw Error('unexpected merge')}})
  const tick = async (n=1) => {for(let i=0;i<n;i++) await controller().tick()}
  return {run,state,calls,controller,tick}
}

test('absent agent waits during launch grace and expiry requires reconciliation',async()=>{
  const orca = {host:{call:async(method:string)=>method==='workspace.list' ?
    {workspaces:[{id:'w',branch:'b',hostId:'local',kind:'worktree'}]} : {agents:[]}}} as unknown as OrcaWorkerApi
  const poll = createExecution(orca).poll
  const t = task('working'), now = Date.now()
  t.assignment = {id:'assign',role:'author',startHead:head,workspace:'w',startedAt:now,deadline:now+600_000}
  assert.equal((await poll(t,'author')).state,'waiting')
  t.assignment.startedAt = now-100_000
  await assert.rejects(poll(t,'author'),/unavailable/)
  t.assignment.deadline = now-1
  assert.match((await poll(t,'author')).detail!,/timed out/)
})

test('supervised approval binds the displayed head to the owned open ready PR',()=>{
  const t=task('approval'), claim={pr:t.pr} as Claim
  const pr:PullRequest={number:3,url:'pr',state:'OPEN',headRefOid:head,isDraft:false}
  verifyApprovalTarget(t,claim,head,pr)
  for (const changed of [null,{...pr,number:4},{...pr,isDraft:true},{...pr,state:'CLOSED' as const},{...pr,headRefOid:next}])
    assert.throws(()=>verifyApprovalTarget(t,claim,head,changed))
  assert.throws(()=>verifyApprovalTarget(t,{...claim,pr:4},head,pr))
  assert.throws(()=>verifyApprovalTarget(t,claim,next,pr))
})

test('interrupted publication adopts only the exact open PR and immutable head',()=>{
  const pr = {number:3,state:'OPEN',headRefOid:head}
  assert.equal(publicationRecovery(head,3,head,pr),'adopt')
  assert.equal(publicationRecovery(head,undefined,head,pr),'adopt')
  assert.equal(publicationRecovery(head,undefined,head,null),'retry')
  for (const result of [publicationRecovery(head,4,head,pr),publicationRecovery(head,3,head,null),
    publicationRecovery(head,3,undefined,pr),publicationRecovery(head,3,next,pr),
    publicationRecovery(head,3,head,{...pr,state:'CLOSED'})]) assert.equal(result,'hold')
})

test('negative review requires a new assignment and exhausts the repair budget',async()=>{
  const f = fixture('reviewing')
  f.state.negative = true
  await f.tick()
  assert.equal(f.run.tasks[0].approvedHead,undefined)
  f.state.head = next
  await f.tick(5)
  assert.deepEqual(f.calls,['remediate','review'])
  assert.equal(f.run.tasks[0].head,next)
  assert.equal(f.run.tasks[0].attempts,1)
  assert.match(f.run.tasks[0].reason!,/limit/)
})

test('conflict retry preserves evidence and rechecks the current head before merge',async()=>{
  const f = fixture('merge')
  f.state.conflict = true
  await f.tick()
  const before = f.run.tasks[0]
  assert.equal(before.phase,'blocked')
  assert.match(before.reason!,/manual|manually/)
  assert.equal(before.pending,undefined)
  await f.controller().action(1,'retry')
  assert.equal(f.run.tasks[0].approvedHead,before.approvedHead)
  assert.equal(f.run.tasks[0].attempts,0)
  f.state.conflict = false
  f.state.head = next
  await f.tick()
  assert.equal(f.run.tasks[0].phase,'review')
  assert.equal(f.run.tasks[0].approvedHead,undefined)
})

test('identical failed CI checks on the repaired head stop repeated remediation',async()=>{
  const f = fixture('checks')
  f.run.config.maxRemediations = 3
  f.state.failed = true
  await f.tick()
  f.state.head = next
  await f.tick(6)
  assert.equal(f.run.tasks[0].phase,'blocked')
  assert.equal(f.run.tasks[0].attempts,1)
  assert.match(f.run.tasks[0].reason!,/Same CI checks/)
  assert.deepEqual(f.calls,['remediate','review'])
})
