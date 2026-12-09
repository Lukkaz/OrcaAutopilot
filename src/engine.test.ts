import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { OrcaWorkerApi } from 'orca/worker'
import { parseConfig } from './config'
import { engineFor } from './engine'
import type { Claim } from './github'
import type { PipelineRun, PipelineTask } from './pipeline'
import { stageSample } from './shared-stage'

const start=Date.UTC(2026,11,4), repository='team/repo', head='a'.repeat(40)
function scheduler(t:TestContext,phase:'complete'|'checks'|'reviewing',throttle=false,availableMemory=()=>1024**3) {
  let now=start, receipts=0
  t.mock.method(Date,'now',()=>now)
  const reads={authority:0,intake:0,claim:0,pr:0,checks:0}
  const live={viewer:'dev',viewerId:'viewer',repositoryId:'repo',base:'main',sha:head}
  const config={id:'run',projectId:'p',repository,base:'main',agent:'codex',maxRemediations:1}
  const task:PipelineTask={number:1,title:'Task',phase,dependsOn:[],attempts:0,activity:[],terminals:[],
    branch:'topic',head,approvedHead:head,pr:5}
  if (phase==='reviewing') {
    task.reviewer='reviewer'
    task.reviewWorkspaces=[{terminal:'reviewer',workspace:'review-tree',branch:'review',head}]
    task.assignment={id:'assignment',workspace:'review-tree',role:'reviewer',startHead:head,deadline:start+600_000}
  }
  const claim:Claim={repository,issue:1,generation:1,installation:'machine',developer:'dev',execution:'run-1',
    branch:'topic',pr:5,claimedAt:start,heartbeatAt:start,expiresAt:start+1_200_000,state:'active'}
  const run:PipelineRun={config,tasks:[task],status:phase==='complete' ? 'complete':'running'}
  const prefix='engine.v1.p.team.repo.'
  const storage=new Map<string,unknown>([
    [prefix+'run',run],[prefix+'claim.1',structuredClone(claim)],
    [prefix+'context',{...live,policy:parseConfig({requiredChecks:['test']}),runId:'run',installation:'machine'}],
    [prefix+'progress.1',{execution:'run-1',generation:1,time:start,sent:JSON.stringify(stageSample(config,task))}]
  ])
  const orca={storage:{get:async(k:string)=>structuredClone(storage.get(k) ?? null),
    set:async(k:string,v:unknown)=>storage.set(k,structuredClone(v))},
    host:{call:async(method:string)=>{
      if (method==='workspace.list') return {workspaces:[{kind:'worktree',id:'review-tree',hostId:'local',branch:'review'}]}
      assert.equal(method,'agents.list')
      receipts++
      return {agents:[{terminalId:'reviewer',state:'working'}]}
    }},log:()=>{}} as unknown as OrcaWorkerApi
  const pull={number:5,state:'OPEN',headRefOid:head,headRefName:'topic',baseRefName:'main',isCrossRepository:false,isDraft:false}
  const github=async(args:string[])=>{
    if (args.includes('graphql')) {
      reads.claim++
      assert.ok(args.includes('--include') && args.includes('path=claims/1.json'))
      const file={object:{isTruncated:false,text:JSON.stringify(claim)}}
      return 'HTTP/2 200 OK\r\nDate: '+new Date(now).toUTCString()+'\r\n\r\n'+
        JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},ref:{target:{oid:head,file}}}}})
    }
    if (args[1]==='list') {reads.pr++;return JSON.stringify([pull])}
    if (args[1]==='view') {
      reads.checks++
      if (throttle) throw new Error('gh operation failed (rate limit).')
      return JSON.stringify({...pull,statusCheckRollup:[{name:'test',status:'IN_PROGRESS'}]})
    }
    assert.match(args[3],/\/issues\?state=open/)
    reads.intake++
    return '[[]]'
  }
  return {reads,receipts:()=>receipts,revoke:()=>{claim.state='released'},async tick(seconds:number,expected:PipelineTask['phase']=phase) {
    now=start+seconds*1000
    await engineFor(orca,'p',repository,undefined,{availableMemory,readAuthority:async()=>{reads.authority++;return live},
      verifyDesignation:async()=>{throw new Error('Unexpected designation check')}},github).tick()
    assert.equal((storage.get(prefix+'run') as PipelineRun).tasks[0].phase,expected)
  }}
}

for (const [phase,claim,pr] of [['complete',0,0],['checks',3,3],['reviewing',3,2]] as const) {
  test('scheduler request counts over 60 seconds in '+phase,async t=>{
    const f=scheduler(t,phase)
    for (const seconds of [0,30,60]) await f.tick(seconds)
    assert.deepEqual(f.reads,{authority:3,intake:3,claim,pr,checks:pr})
    assert.equal(f.receipts(),phase==='reviewing' ? 3 : 0)
  })
}

test('low memory renews ownership and resumes PR polling when memory recovers',async t=>{
  let bytes=512*1024**2-1
  const f=scheduler(t,'checks',false,()=>bytes)
  await f.tick(0)
  assert.deepEqual(f.reads,{authority:1,intake:1,claim:1,pr:0,checks:0})
  bytes++
  await f.tick(30)
  assert.deepEqual(f.reads,{authority:2,intake:2,claim:2,pr:1,checks:1})
})

test('rate-limited review diagnostics back off across ticks while the receipt and lease stay live',async t=>{
  const f=scheduler(t,'reviewing',true)
  for (let seconds=0;seconds<=360;seconds+=30) await f.tick(seconds)
  assert.deepEqual(f.reads,{authority:13,intake:13,claim:13,pr:3,checks:3})
  assert.equal(f.receipts(),13)
})

test('a released lease prevents the next CI observation',async t=>{
  const f=scheduler(t,'checks')
  await f.tick(0)
  f.revoke()
  await f.tick(30,'blocked')
  assert.equal(f.reads.checks,1)
  assert.equal(f.reads.pr,1)
})
