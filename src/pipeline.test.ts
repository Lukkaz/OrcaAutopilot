import { assert, test } from 'orca/testing'
import { PipelineController, RetryableRead, safeRead } from './pipeline'
import { engineFor, externalCompletion } from './engine'
import { stageSample, taskProgress } from './shared-stage'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Claim } from './github'
import type { PipelineExecution, PipelineGithub, PipelineRun, PipelineStore } from './pipeline'

const first = 'a'.repeat(40), second = 'b'.repeat(40)
const config = {id: 'local-test', repository: 'owner/repo', projectId: 'p', base: 'main', agent: 'codex', maxRemediations: 1}
const issue = {number: 1, title: 'Implement', dependsOn: []}

test('resource pressure renews ownership without launching, then permits all eligible work', async () => {
  const f=fixture(), controller=f.controller()
  await controller.start(config,[issue,{...issue,number:2}])
  await controller.tick()
  await controller.tick(true)
  assert.equal(f.events.filter(e=>e==='implement').length,0)
  assert.equal(f.events.filter(e=>e==='claim1').length,2)
  await controller.tick()
  assert.deepEqual((await controller.get())?.tasks.map(t=>t.phase),['working','working'])
})
test('startup persists the story ref and reopening the controller retains the exact name',async()=>{
  const f=fixture()
  const run=await f.controller().start({...config,branchPrefix:'story/'},[issue])
  assert.equal(run.tasks[0].branch,'story/1-implement-local-test')
  assert.equal((await f.controller().get())!.tasks[0].branch,run.tasks[0].branch)
})
test('migration resumes independent tasks from an older full run without retrying blocked work', async () => {
  const f=fixture(), controller=f.controller()
  const run=await controller.start({...config},[issue,{...issue,number:2},{...issue,number:3,dependsOn:[1]}])
  Object.assign(run.config,{concurrency:1,providerCaps:{codex:1}})
  run.status='blocked'
  run.tasks[0].phase='blocked'
  run.tasks[0].pending='implement'
  await f.store.save(run)
  await controller.tick()
  const migrated=(await controller.get())!
  assert.deepEqual(migrated.tasks.map(t=>t.phase),['blocked','implement','queued'])
  assert.equal(migrated.tasks[0].pending,'implement')
  assert.ok(!('concurrency' in migrated.config) && !('providerCaps' in migrated.config))
})
function fixture() {
  let saved: PipelineRun | null = null
  let terminal = 0
  const events: string[] = []
  const remote = {head: first, checks: 'passed' as 'passed' | 'failed' | 'pending', merged: false}
  const store: PipelineStore = {
    async load() {return structuredClone(saved)},
    async save(r) {saved = structuredClone(r)}
  }
  const execution: PipelineExecution = {
    async create(_c, t) {events.push('create' + t.number); return {workspace:'w', branch:t.branch!}},
    async launch(_c,_t,role) {events.push(role); return 'terminal-' + ++terminal},
    async poll(t) {return {state:'done', approved:true, head:t.head, detail:'Reviewed tests'}},
    async cleanup() {events.push('cleanup')}
  }
  const github: PipelineGithub = {
    async claim(_c,t) {events.push('claim' + t.number)},
    async release() {events.push('release')},
    async pull() {return {number:3, url:'https://example.test/3', head:remote.head}},
    async inspect() {return remote},
    async merge(_c,_t,head) {assert.equal(head, remote.head); events.push('merge'); remote.merged = true}
  }
  const controller = () => new PipelineController(store, execution, github)
  const tick = async (n: number) => {
    for (let i=0; i<n; i++) await controller().tick()
    return (await controller().get())!
  }
  return {controller, store, tick, events, remote, github, execution}
}
test('agent effort updates and failures are observational and a new assignment cannot reuse an old reading',async()=>{
  const f=fixture()
  const id='40a0f02d-d58b-4ca1-987e-e75ae0d99534', newer='12341234-1234-4234-8234-123412341234'
  const startedAt=Date.now()
  const checkpoint={assignment:id,completedUnits:3,remainingUnits:1,percentRemaining:25,observedAt:startedAt}
  const run=await f.controller().start(config,[issue])
  Object.assign(run.tasks[0],{phase:'working',workspace:'w',
    assignment:{id,workspace:'w',startHead:first,role:'author',startedAt,deadline:startedAt+600000}})
  await f.store.save(run)
  f.execution.poll=async()=>({state:'waiting',activeSince:startedAt})
  f.execution.readEffort=async()=>checkpoint
  assert.deepEqual((await f.tick(1)).tasks[0].effort,checkpoint)
  f.execution.readEffort=async()=>{throw Error('transient read')}
  const absent=(await f.tick(1)).tasks[0]
  assert.equal(absent.phase,'working')
  assert.deepEqual(absent.effort,checkpoint)
  assert.equal(absent.effortHistory,undefined)
  const changed=(await f.controller().get())!
  changed.tasks[0].assignment!.id=newer
  await f.store.save(changed)
  f.execution.readEffort=async()=>checkpoint
  assert.equal((await f.tick(1)).tasks[0].effort,undefined)
  f.execution.readEffort=async()=>({...checkpoint,assignment:newer})
  assert.equal((await f.tick(1)).tasks[0].effort?.assignment,newer)
  f.execution.poll=async()=>({state:'done',head:first})
  const completed=(await f.tick(1)).tasks[0]
  assert.equal(completed.phase,'pull')
  assert.equal(completed.effort,undefined)
})

test('only advancing checkpoints in one registered active interval can forecast assignment completion',async()=>{
  const f=fixture(), start=Date.now()-12*60_000
  let now=start
  const controller=new PipelineController(f.store,f.execution,f.github,{now:()=>now,random:()=>0})
  const run=await controller.start(config,[issue])
  const id='40a0f02d-d58b-4ca1-987e-e75ae0d99534'
  Object.assign(run.tasks[0],{phase:'working',author:'writer',head:first,workspace:'w',
    assignment:{id,workspace:'w',startHead:first,role:'author',startedAt:start,deadline:start+3600_000}})
  await f.store.save(run)
  let activeSince:number|undefined=start
  f.execution.poll=async()=>({state:'waiting',activeSince})
  async function sample(seconds:number, completed:number, remaining:number, written=seconds) {
    now=start+seconds*1000
    f.execution.readEffort=async()=>({assignment:id,completedUnits:completed,remainingUnits:remaining,
      observedAt:start+written*1000,percentRemaining:Math.round(100*remaining/(completed+remaining))})
    const task=(await controller.tick()).tasks[0]
    assert.equal(task.phase,'working')
    return taskProgress(task,now)
  }
  assert.equal((await sample(0,1,9)).eta,undefined)
  assert.equal((await sample(1,2,8)).eta,undefined)
  assert.ok((await sample(60,3,7)).eta!>now)
  assert.equal((await sample(61,3,8)).eta,undefined) // Replanned total.
  assert.ok((await sample(121,4,7)).eta!>now)
  assert.equal((await sample(181,4,7)).eta,undefined) // Explicit stall.
  assert.ok((await sample(241,5,6)).eta!>now)
  const delayed=await sample(242,3,8,61)
  assert.equal(delayed.effort?.completedUnits,5)
  assert.equal(delayed.eta,undefined)
  await sample(250,6,5)
  await controller.pause()
  now+=100_000
  await controller.resume()
  assert.equal((await sample(355,6,5,250)).eta,undefined)
  assert.equal((await sample(360,7,4)).eta,undefined)
  assert.ok((await sample(420,8,3)).eta!>now)
  activeSince=undefined // Missing registration or an idle terminal waiting for its receipt.
  const stopped=await sample(425,10,1)
  assert.equal(stopped.effort?.observedAt,start+420_000)
  assert.equal(stopped.effort?.completedUnits,8)
  assert.equal(stopped.effortState,'last-known')
  assert.equal(stopped.eta,undefined)
  const idlePeer=stageSample(config,(await controller.get())!.tasks[0])
  assert.equal(idlePeer.effortState,'last-known')
  assert.equal(idlePeer.eta,undefined)
  activeSince=start+430_000
  assert.equal((await sample(430,8,3,420)).effortState,'last-known')
  assert.equal((await sample(430,8,3)).eta,undefined)
  assert.equal((await sample(490,11,0)).eta,undefined)
  const persisted=(await controller.get())!.tasks[0]
  assert.equal(persisted.phase,'working')
  assert.ok(!JSON.stringify(stageSample(config,persisted)).includes(id))
})

test('task and scheduler pause keep only the dated, scoped percentage, including after restart',async()=>{
  const f=fixture(), start=Date.now()-90_000
  let now=start
  const controller=()=>new PipelineController(f.store,f.execution,f.github,{now:()=>now,random:()=>0})
  const id='40a0f02d-d58b-4ca1-987e-e75ae0d99534'
  const run=await controller().start(config,[issue])
  Object.assign(run.tasks[0],{phase:'working',workspace:'w',head:first,author:'t',
    assignment:{id,role:'author',workspace:'w',startHead:first,startedAt:start,deadline:start+3600_000}})
  await f.store.save(run)
  f.execution.poll=async()=>({state:'waiting',activeSince:start})
  const firstReport={assignment:id,completedUnits:1,remainingUnits:3,percentRemaining:75,observedAt:start}
  f.execution.readEffort=async()=>firstReport
  await controller().tick()
  now+=60_000
  const latest={...firstReport,completedUnits:2,remainingUnits:2,percentRemaining:50,observedAt:now}
  f.execution.readEffort=async()=>latest
  await controller().tick()
  const snapshot=async()=>{
    const saved=(await controller().get())!
    return taskProgress(saved.tasks[0],now,saved.status==='paused')
  }
  const orca={storage:{get:async(key:string)=>key.endsWith('.run') ? f.store.load() : null}} as unknown as OrcaWorkerApi
  const engine=engineFor(orca,config.projectId,config.repository,()=>{throw Error('unexpected GitHub read')})
  assert.equal((await snapshot()).eta,now+120_000)
  for (const pauseRun of [false,true]) {
    if (pauseRun) await controller().pause()
    else await controller().action(1,'pause')
    now+=1
    const paused=await snapshot()
    assert.equal(paused.effortState,'paused')
    assert.equal(paused.effort?.observedAt,latest.observedAt)
    assert.equal(paused.eta,undefined)
    const [displayed]=await engine.tasks({readOnly:true})
    assert.equal(displayed.effortState,'paused')
    assert.equal(displayed.effort?.percentRemaining,50)
    assert.equal(displayed.eta,undefined)
    if (pauseRun) await controller().resume()
    else await controller().action(1,'resume')
    assert.equal((await snapshot()).effortState,'last-known')
    assert.equal((await snapshot()).eta,undefined)
  }
  f.execution.poll=async()=>({state:'waiting'})
  const retained=await controller().tick()
  assert.equal(taskProgress(retained.tasks[0],now).effortState,'last-known')
  const wrong=structuredClone(retained)
  wrong.tasks[0].assignment!.id='12341234-1234-4234-8234-123412341234'
  await f.store.save(wrong)
  assert.equal((await controller().tick()).tasks[0].effort,undefined)
  await f.store.save(retained)
  now=latest.observedAt+15*60_000
  assert.deepEqual(taskProgress((await controller().tick()).tasks[0],now),{})
  assert.equal((await controller().get())!.tasks[0].effort,undefined)
})
test('pause persists for a blocked run so the operator can resume after reconciliation',async()=>{
  const f=fixture(), c=f.controller()
  const run=await c.start(config,[issue])
  run.status='blocked'
  run.tasks[0].phase='blocked'
  await f.store.save(run)
  assert.equal((await c.pause()).status,'paused')
  assert.equal((await c.resume()).tasks[0].phase,'blocked')
})
test('recovery rejects a stored claim for another run before contacting GitHub or Orca',async()=>{
  const f=fixture(), run=await f.controller().start(config,[issue])
  run.status='blocked'
  Object.assign(run.tasks[0],{phase:'blocked',pending:'queued'})
  const records:Record<string,unknown>={
    run,context:{runId:config.id,installation:'local',viewer:'dev',repositoryId:'repo-id',viewerId:'dev-id'},
    'intake.clock':{next:Number.MAX_SAFE_INTEGER},
    'claim.1':{issue:1,repository:config.repository,execution:'previous-run-1',branch:run.tasks[0].branch,
      installation:'local',developer:'dev',generation:1}
  }
  const prefix='engine.v1.p.owner.repo.'
  const orca={storage:{
    get:async(key:string)=>records[key.slice(prefix.length)] ?? null,
    set:async(key:string,value:unknown)=>{ records[key.slice(prefix.length)]=structuredClone(value) }
  }} as unknown as OrcaWorkerApi
  const engine=engineFor(orca,config.projectId,config.repository,()=>{throw new Error('Unexpected GitHub call')})
  await assert.rejects(engine.tick(),/Local task claim identity changed/)
})

test('resumes from storage, waits for manual merge and releases ownership before starting dependents', async () => {
  const f = fixture()
  await f.controller().start(config, [{...issue, number:2, dependsOn:[1]}, issue])
  let run = await f.tick(7)
  assert.deepEqual(run.tasks.map(t => t.phase), ['approval','queued'])
  assert.notEqual(run.tasks[0].author, run.tasks[0].reviewer)
  assert.deepEqual(f.events.slice(0,2), ['claim1','create1'])
  assert.ok(!f.events.includes('merge'))
  f.remote.merged = true
  run = await f.tick(2)
  assert.deepEqual(run.tasks.map(t => t.phase), ['complete','implement'])
  assert.deepEqual(f.events.slice(-4), ['cleanup','release','claim2','create2'])
})

test('concurrent ticks serialize and a changed head invalidates approval before merge', async () => {
  const f = fixture()
  const controller = f.controller()
  await controller.start({...config, assisted:false}, [issue])
  await Promise.all([controller.tick(), controller.tick()])
  assert.deepEqual(f.events, ['claim1','create1','claim1','implement'])
  await f.tick(5)
  f.remote.head = second
  const run = await f.tick(1)
  assert.equal(run.tasks[0].phase, 'review')
  assert.equal(run.tasks[0].approvedHead, undefined)
  assert.ok(!f.events.includes('merge'))
})

test('failed CI gets one new implementation and review before exhaustion', async () => {
  const f = fixture()
  f.remote.checks = 'failed'
  await f.controller().start(config, [issue])
  await f.tick(7)
  f.remote.head = second
  const run = await f.tick(6)
  assert.equal(run.tasks[0].phase, 'blocked')
  assert.equal(run.tasks[0].attempts, 1)
  assert.match(run.tasks[0].reason!, /limit/)
  assert.equal(f.events.filter(e => e === 'review').length, 2)
})

test('ambiguous launch and stale ownership never replay a side effect', async () => {
  const f = fixture()
  await f.controller().start(config, [issue])
  f.github.claim = async () => {throw new Error('competing owner')}
  const denied = await f.tick(1)
  assert.equal(denied.tasks[0].phase, 'blocked')
  assert.deepEqual(f.events, [])
  f.github.claim = async () => {}
  await f.controller().action(1, 'retry')
  await f.tick(1)
  f.execution.launch = async () => {throw new Error('lost receipt')}
  const interrupted = await f.tick(1)
  assert.equal(interrupted.tasks[0].pending, 'implement')
  await assert.rejects(() => f.controller().action(1,'retry'), /reconciliation/)
})

test('dependency cycles cannot provision a workspace', async () => {
  const f = fixture()
  await assert.rejects(() => f.controller().start(config,[{...issue, dependsOn:[1]}]), /cyclic/)
  assert.equal(await f.controller().get(), null)
})

test('48 simulated authors and 48 independent reviewers resume through verified merge and cleanup', async () => {
  const f = fixture()
  const issues = Array.from({length:48},(_,i) => ({...issue,number:i+1}))
  const head = (n: number) => n.toString(16).padStart(40,'0')
  const merged = new Set<number>()
  f.github.pull = async (_c,t) => ({number:100+t.number,url:'https://example.test/' + t.number,head:head(t.number)})
  f.github.inspect = async (_c,t) => ({head:head(t.number),merged:merged.has(t.number),checks:'passed'})
  f.github.merge = async (_c,t,expected) => {assert.equal(expected,head(t.number)); merged.add(t.number)}
  await f.controller().start({...config,assisted:false},issues)
  const authors = await f.tick(2)
  assert.equal(authors.tasks.filter(t => t.phase === 'working').length,48)
  const reviews = await f.tick(3)
  assert.equal(new Set(reviews.tasks.flatMap(t => t.terminals)).size,96)
  const result = await f.tick(5)
  assert.equal(result.status,'complete')
  assert.equal(merged.size,48)
  assert.equal(f.events.filter(e => e === 'cleanup').length,48)
  assert.equal(f.events.filter(e => e === 'release').length,48)
})

test('polls an enqueued head across restarts without repeat submission or premature cleanup', async () => {
  const f = fixture()
  let submits = 0
  f.github.merge = async () => {submits++; return 'queued'}
  await f.controller().start({...config,assisted:false},[issue])
  const waiting = await f.tick(12)
  assert.equal(waiting.tasks[0].submittedHead,first)
  assert.equal(submits,1)
  assert.ok(!f.events.includes('cleanup'))
  await assert.rejects(() => f.controller().action(1,'approve'),/unavailable/)
  f.remote.merged = true
  assert.equal((await f.tick(2)).status,'complete')
  assert.equal(submits,1)
})

test('waiting for a human review keeps the approved head eligible for a later queue submission', async () => {
  const f = fixture()
  f.github.merge = async () => 'waiting'
  await f.controller().start({...config,assisted:false},[issue])
  const waiting = await f.tick(8)
  assert.equal(waiting.tasks[0].phase,'merge')
  assert.equal(waiting.tasks[0].submittedHead,undefined)
  assert.equal(waiting.tasks[0].pending,undefined)
  f.github.merge = async () => 'queued'
  assert.equal((await f.tick(1)).tasks[0].submittedHead,first)
})

test('automatic admission orders independent PRs then overlapping peers by age while renewing every owner',async()=>{
  const f=fixture()
  const run=await f.controller().start({...config,assisted:false},[
    {...issue,number:1},{...issue,number:2},{...issue,number:3},{...issue,number:4,dependsOn:[1]}])
  for (const t of run.tasks) Object.assign(t,{phase:'merge',pr:100+t.number,prCreatedAt:t.number===2 ? 1 : 20+t.number,
    head:first,approvedHead:first,admission:{head:first,ready:true,paths:[t.number===3 ? 'src/other.ts' : 'src/common.ts']}})
  run.tasks.reverse()
  await f.store.save(run)
  const admissions:number[]=[], inspections:number[]=[]
  f.github.merge=async (_c,t)=>{ admissions.push(t.number); return 'queued' }
  f.github.inspect=async (_c,t)=>{ inspections.push(t.number); return f.remote }
  const firstPass=await f.tick(1)
  assert.deepEqual(admissions,[3,2])
  assert.deepEqual(inspections,[3,2])
  assert.deepEqual(f.events.filter(s=>s.startsWith('claim')).sort(),['claim1','claim2','claim3','claim4'])
  assert.match(firstPass.tasks.find(t=>t.number===1)!.reason!,/PR #102/)
  assert.match(firstPass.tasks.find(t=>t.number===4)!.reason!,/dependency #1/)
  // Next tick rechecks the waiting PR and observes any intervening head change.
  f.remote.head=second
  const next=await f.tick(1)
  assert.equal(next.tasks.find(t=>t.number===1)!.phase,'review')
  assert.deepEqual(admissions,[3,2])
})

test('manual modes cannot submit a previously approved journal head, including via the old action',async()=>{
  for (const assisted of [true,undefined]) {
    const f=fixture()
    const run=await f.controller().start({...config,assisted},[issue])
    Object.assign(run.tasks[0],{phase:'merge',pr:22,head:first,approvedHead:first})
    await f.store.save(run)
    assert.equal((await f.tick(1)).tasks[0].phase,'approval')
    await assert.rejects(f.controller().action(1,'approve'),/unavailable/)
    await f.tick(2)
    assert.ok(f.events.includes('claim1'))
    assert.ok(!f.events.includes('merge'))
  }
})

test('native overlap waits survive a restart while leases renew and admission resumes from fresh checks',async()=>{
  const f=fixture()
  let now=10_000, attempts=0
  const controller=()=>new PipelineController(f.store,f.execution,f.github,{now:()=>now,random:()=>0})
  const run=await controller().start({...config,assisted:false},[issue])
  Object.assign(run.tasks[0],{phase:'merge',pr:22,head:first,approvedHead:first})
  await f.store.save(run)
  f.github.merge=async ()=>++attempts===1 ? 'queueBusy' : 'queued'
  let inspections=0
  f.github.inspect=async ()=>{ inspections++; return f.remote }
  await controller().tick()
  for (let i=1;i<6;i++) {now+=10_000; await controller().tick()}
  assert.equal(inspections,1)
  assert.equal(f.events.filter(s=>s==='claim1').length,6)
  now+=10_000
  await controller().tick()
  assert.equal(inspections,2)
  assert.equal((await controller().get())!.tasks[0].submittedHead,first)
})

test('read retries persist across controllers and obey jitter, pause and a bounded attempt limit', async () => {
  const f = fixture()
  let now = 1000, reads = 0
  const clock = { now:()=>now, random:()=>0.5 }
  const next = () => new PipelineController(f.store,f.execution,f.github,clock)
  f.github.claim = () => safeRead('Verify claim',async()=>{ reads++; throw new Error('HTTP 429 rate limit') })
  await next().start(config,[issue])
  await next().tick()
  let task = (await next().get())!.tasks[0]
  assert.equal(task.retryWait?.next,16000)
  assert.match(task.reason!,/GitHub rate limit/)
  await next().tick()
  assert.equal(reads,1)
  await next().action(1,'pause')
  now = 16000
  await next().tick()
  assert.equal(reads,1)
  await next().action(1,'resume')
  for (let i=0;i<6;i++) {
    await next().tick()
    task=(await next().get())!.tasks[0]
    if (task.retryWait) now=task.retryWait.next
  }
  assert.equal(task.phase,'blocked')
  assert.equal(reads,7)
  assert.deepEqual(f.events,[])
})

test('another owner or full repository waits without launching and a confirmed external completion unblocks dependents',async()=>{
  let now=0, checks=0
  const f=fixture()
  const clock={now:()=>now,random:()=>0.5}
  const c=new PipelineController(f.store,f.execution,f.github,clock)
  f.github.claim=async (_config,t) => {
    if(t.number!==1) return
    checks++
    if(checks<=2) throw new RetryableRead('Wait for ownership','Another execution owns the issue',true)
    return {completedPr:8,url:'https://github.com/owner/repo/pull/8'}
  }
  await c.start(config,[issue,{...issue,number:2,dependsOn:[1]}])
  await c.tick()
  await c.tick()
  assert.equal(checks,1)
  now=15000
  await c.tick()
  now=45000
  await c.tick()
  assert.deepEqual((await c.get())!.tasks.map(t=>t.phase),['complete','implement'])
  assert.deepEqual(f.events,['create2'])
})

test('network errors are deferred only inside explicitly read-only operations',async()=>{
  const f=fixture()
  let now=0, calls=0
  const c=new PipelineController(f.store,f.execution,f.github,{now:()=>now,random:()=>0})
  f.github.claim=()=>safeRead('Read claim',async()=>{ if(!calls++) throw new Error('ECONNRESET') })
  f.execution.create=async()=>{ throw new Error('ECONNRESET') }
  await c.start(config,[issue])
  await c.tick()
  assert.equal((await c.get())!.tasks[0].retryWait?.next,12000)
  now=12000
  await c.tick()
  const t=(await c.get())!.tasks[0]
  assert.equal(t.phase,'blocked')
  assert.equal(t.pending,'queued')
  for(const detail of ['HTTP 403 forbidden','invalid issue digest']) {
    await assert.rejects(safeRead('Verify',async()=>{throw new Error(detail)}),e=>!(e instanceof RetryableRead))
  }
})

test('external completion requires an exact released claim, a completed issue and its merged PR',async()=>{
  const claim:Claim={issue:1,repository:'owner/repo',installation:'other',developer:'maintainer',execution:'external',
    branch:'topic',generation:1,claimedAt:1,heartbeatAt:2,expiresAt:3,state:'released',pr:8}
  const row={number:1,state:'closed',state_reason:'completed'}
  const pr={number:8,isDraft:false,state:'MERGED' as const,headRefOid:first,url:'https://github.com/owner/repo/pull/8'}
  const verify=(state:Claim=claim,reason='completed',number=8)=>externalCompletion('owner/repo',1,state,'main',
    async()=>({...row,state_reason:reason}),async()=>({...pr,number}))
  assert.equal((await verify())?.completedPr,8)
  assert.equal(await verify({...claim,state:'active'}),undefined)
  assert.equal(await verify(claim,'not_planned'),undefined)
  await assert.rejects(verify(claim,'completed',9),/no confirmed merged PR/)
})

test('cancelling a queued task during claim backpressure fences all future rechecks',async()=>{
  const f=fixture()
  let now=0,calls=0
  f.github.claim=async()=>{ calls++; throw new RetryableRead('Acquire issue #1','Coordination head changed before acquisition',true) }
  const c=new PipelineController(f.store,f.execution,f.github,{now:()=>now,random:()=>1})
  await c.start(config,[issue])
  await c.tick()
  const pending=(await c.get())!.tasks[0]
  assert.equal(pending.retryWait?.next,18000)
  await c.action(1,'cancel')
  now=1000000
  await c.tick()
  assert.equal((await c.get())!.tasks[0].phase,'cancelled')
  assert.equal(calls,1)
})

test('lease renewals preserve journal activity and legacy tasks stay undated on read',async()=>{
  const f=fixture(),controller=f.controller()
  const run=await controller.start(config,[issue])
  run.tasks[0].phase='working'
  run.tasks[0].activityAt=1000
  await f.store.save(run)
  await controller.tick(true)
  assert.equal((await controller.get())?.tasks[0].activityAt,1000)
  delete run.tasks[0].activityAt
  await f.store.save(run)
  assert.equal((await controller.get())?.tasks[0].activityAt,undefined)
  await controller.action(1,'pause')
  assert.ok((await controller.get())!.tasks[0].activityAt!>1000)
})
