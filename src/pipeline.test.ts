import { assert, test } from 'orca/testing'
import { PipelineController } from './pipeline'
import type { PipelineExecution, PipelineGithub, PipelineRun, PipelineStore } from './pipeline'

const first = 'a'.repeat(40), second = 'b'.repeat(40)
const config = {id: 'local-test', repository: 'owner/repo', projectId: 'p', base: 'main', agent: 'codex', maxRemediations: 1}
const issue = {number: 1, title: 'Implement', dependsOn: []}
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

test('30 simulated authors and 30 independent reviewers resume through verified merge and cleanup', async () => {
  const f = fixture()
  const issues = Array.from({length:30},(_,i) => ({...issue,number:i+1}))
  const head = (n: number) => n.toString(16).padStart(40,'0')
  const merged = new Set<number>()
  f.github.pull = async (_c,t) => ({number:100+t.number,url:'https://example.test/' + t.number,head:head(t.number)})
  f.github.inspect = async (_c,t) => ({head:head(t.number),merged:merged.has(t.number),checks:'passed'})
  f.github.merge = async (_c,t,expected) => {assert.equal(expected,head(t.number)); merged.add(t.number)}
  await f.controller().start({...config,concurrency:30,assisted:false},issues)
  const authors = await f.tick(2)
  assert.equal(authors.tasks.filter(t => t.phase === 'working').length,30)
  const reviews = await f.tick(3)
  assert.equal(new Set(reviews.tasks.flatMap(t => t.terminals)).size,60)
  const result = await f.tick(5)
  assert.equal(result.status,'complete')
  assert.equal(merged.size,30)
  assert.equal(f.events.filter(e => e === 'cleanup').length,30)
  assert.equal(f.events.filter(e => e === 'release').length,30)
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
