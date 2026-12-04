import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { parseConfig } from './config'
import { engineFor } from './engine'
import { GitHub, type Claim, type PullRequest } from './github'
import type { PipelineRun, PipelineTask } from './pipeline'
import type { verifyDesignation } from './policy'

const repository = 'team/repo', head = 'a'.repeat(40)
const live = {viewer:'owner',viewerId:'user-id',repositoryId:'repo-id',base:'main',sha:head}
function fixture(test:TestContext, phase:PipelineTask['phase'], optIn=true) {
  const policy = parseConfig(optIn ? {issueOwnership:{requiredLabel:'studio',blockedLabels:[],requireSoleAssignee:true}} : {})
  const config = {id:'run',projectId:'p',repository,base:'main',agent:'codex',maxRemediations:1}
  const task:PipelineTask = {number:5,title:'Task',branch:'owned',phase,dependsOn:[],attempts:0,activity:[],terminals:[],
    pr:8,head,approvedHead:head}
  const run:PipelineRun = {config,status:'running',tasks:[task]}
  const claim:Claim = {repository,issue:5,generation:3,installation:'machine',execution:'run-5',developer:live.viewer,
    branch:'owned',pr:8,state:'active',claimedAt:1,heartbeatAt:2,expiresAt:Date.now()+60_000}
  const prefix = 'engine.v1.p.team.repo.'
  const storage = new Map<string,unknown>([
    [prefix+'run',run], [prefix+'claim.5',claim], [prefix+'context',{...live,policy,runId:'run',installation:'machine'}],
    [prefix+'intake.clock',{next:Number.MAX_SAFE_INTEGER}]
  ])
  const logs:string[] = []
  const orca = {storage:{
    get:async(key:string)=>structuredClone(storage.get(key) ?? null),
    set:async(key:string,value:unknown)=>{storage.set(key,structuredClone(value))}
  },host:{}, log:(message:string)=>logs.push(message)} as unknown as OrcaWorkerApi
  const pr:PullRequest = {number:8,headRefOid:head,state:'OPEN',isDraft:false,url:''}
  test.mock.method(GitHub.prototype,'verify',async()=>claim)
  test.mock.method(GitHub.prototype,'findPr',async(branch:string,base:string)=>{
    assert.equal(branch,claim.branch)
    assert.equal(base,live.base)
    return pr
  })
  test.mock.method(GitHub.prototype,'checks',async()=>({...pr,mergeStateStatus:'CLEAN',statusCheckRollup:[]}))
  const renew = test.mock.method(GitHub.prototype,'renew',async()=>({...claim,expiresAt:Date.now()+1_200_000}))
  const issue = {assignee:'new-owner'}
  const designation = test.mock.fn(async (...[repo,number,expected,pin]:Parameters<typeof verifyDesignation>)=>{
    assert.equal(repo,repository)
    assert.equal(number,task.number)
    assert.equal(expected.title,task.title)
    assert.ok(pin && typeof pin !== 'string' && pin.policy.issueOwnership?.requireSoleAssignee)
    assert.equal(pin.viewer,live.viewer)
    if (issue.assignee !== pin.viewer) throw new Error('Current GitHub user must be the sole issue assignee')
  })
  const engine = engineFor(orca,'p',repository,undefined,{readAuthority:async()=>live,verifyDesignation:designation})
  return {engine,claim,pr,logs,issue,renew:renew.mock,designation:designation.mock,
    task:()=> (storage.get(prefix+'run') as PipelineRun).tasks[0], storedClaim:()=>storage.get(prefix+'claim.5')}
}

test('heartbeat and stage reporting preserve the existing lease after reassignment',async t=>{
  const f = fixture(t,'working')
  await f.engine.tick()
  assert.equal(f.task().phase,'blocked')
  assert.match(f.task().reason!,/sole issue assignee.*reconcile its claim for handoff/)
  assert.ok(f.logs.some(message=>message.includes('handoff')))
  assert.equal(f.renew.callCount(),0)
  assert.deepEqual(f.storedClaim(),f.claim)
})

test('a waiting task with an open PR still requires current ownership',async t=>{
  const f = fixture(t,'approval')
  await f.engine.tick()
  assert.equal(f.task().phase,'blocked')
  assert.equal(f.renew.callCount(),0)
})

test('a waiting task renews when the pinned policy and authenticated viewer still satisfy the issue check',async t=>{
  const f = fixture(t,'approval')
  f.issue.assignee = live.viewer
  await f.engine.tick()
  assert.equal(f.task().phase,'approval')
  assert.ok(f.designation.callCount()>0)
  assert.ok(f.renew.callCount()>0)
})

test('a denied stage-only renewal exposes the handoff instructions on a blocked task',async t=>{
  const f = fixture(t,'blocked')
  await f.engine.tick()
  assert.match((await f.engine.tasks({readOnly:true}))[0].validation,/reconcile its claim for handoff/)
  assert.equal(f.renew.callCount(),0)
  assert.deepEqual(f.storedClaim(),f.claim)
})

test('a merged PR at a different commit cannot bypass the lease check',async t=>{
  const f = fixture(t,'cleanup')
  Object.assign(f.pr,{state:'MERGED',headRefOid:'b'.repeat(40)})
  await f.engine.tick()
  assert.equal(f.task().phase,'blocked')
  assert.equal(f.renew.callCount(),0)
})

test('an exact confirmed merge permits lease renewal and transition to cleanup after issue closure',async t=>{
  const f = fixture(t,'approval')
  f.pr.state = 'MERGED'
  await f.engine.tick()
  assert.equal(f.task().phase,'cleanup')
  assert.ok(f.renew.callCount()>0)
  assert.equal(f.designation.callCount(),0)
})

test('legacy waiting tasks renew without a designation read',async t=>{
  const f = fixture(t,'approval',false)
  await f.engine.tick()
  assert.equal(f.task().phase,'approval')
  assert.ok(f.renew.callCount()>0)
  assert.equal(f.designation.callCount(),0)
})
