import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { NativeSession } from './protocol'
import { nativeObservation, NativeTurnHistory } from './native-forecast'

const base = 1_700_000_000_000
function memory() {
  let saved: JsonValue = null
  return {get: async () => structuredClone(saved), set: async (_: string, value: JsonValue) => { saved = structuredClone(value) }}
}
function snapshot(state: NativeSession['state'], start: number, at: number, session = 'session', provider = 'Codex') {
  const row: NativeSession = {state, projectId: 'p', workspaceId: 'w', workspaceName: 'W', local: true,
    provider, title: null, terminalId: 'terminal'}
  return nativeObservation(row, session, provider, base + start, base + at)!
}
async function seed(history: NativeTurnHistory,durations=[10_000,20_000,30_000,40_000,50_000]) {
  let start = 0
  for (const duration of durations) {
    const end = start + duration
    await history.observe([snapshot('working', start, end)], () => base + end)
    await history.observe([snapshot('done', end + 1000, end + 1500)], () => base + end + 1500)
    start = end + 2000
  }
  return start
}

test('only measured same-provider turns supply conditional forecasts after restart', async () => {
  const store = memory()
  const history = new NativeTurnHistory(store)
  const cold = snapshot('working', 0, 1000)
  await history.observe([cold], () => base + 1000)
  assert.equal(cold.row.forecastUnavailable, 'insufficient-history')
  assert.equal(cold.row.forecast, undefined)
  const start = await seed(history)
  const restarted = new NativeTurnHistory(store)
  const at = start + 21_000
  const current = snapshot('working', start, at)
  const other = snapshot('working', start, at, 'another', 'Claude')
  await restarted.observe([current, other], () => base + at)
  assert.deepEqual(current.row.forecast, {samples: 3, observedAt: base + at, finishAt: base + start + 40_000, percentRemaining: 48})
  assert.equal(current.row.forecastRange,undefined)
  assert.equal(other.row.forecastUnavailable, 'insufficient-history')
  const tail = snapshot('working', start, start + 50_000)
  await restarted.observe([tail], () => tail.observedAt)
  assert.equal(tail.row.forecast, undefined)
  assert.equal(tail.row.forecastUnavailable, 'insufficient-tail')
  for (const state of ['waiting', 'blocked', 'done'] as const) {
    const idle = snapshot(state, start + 55_000, start + 56_000)
    await restarted.observe([idle], () => idle.observedAt)
    assert.equal(idle.row.forecast, undefined)
    assert.equal(idle.row.forecastUnavailable, undefined)
  }
})

test('only a sufficiently large surviving sample supplies empirical bounds outside the peer timer',async()=>{
  const history=new NativeTurnHistory(memory())
  const start=await seed(history,Array.from({length:12},(_,index)=>(index+1)*10_000))
  const current=snapshot('working',start,start+25_000)
  await history.observe([current],()=>current.observedAt)
  assert.deepEqual(current.row.forecast,{samples:10,observedAt:base+start+25_000,finishAt:base+start+75_000,percentRemaining:67})
  assert.deepEqual(current.row.forecastRange,{etaLow:base+start+40_000,etaHigh:base+start+100_000})
})

test('break continuity on missing observations, stale data, ambiguous endpoints and session replacement', async () => {
  const working = snapshot('working', 1000, 12_000)
  const done = snapshot('done', 13_000, 15_000)
  const clock = () => base + 15_000
  for (const middle of [[], [snapshot('blocked', 12_100, 12_200)], [snapshot('waiting', 12_100, 12_200)],
    [snapshot('working', 950, 11_500)]]) {
    const store = memory()
    const history = new NativeTurnHistory(store)
    await history.observe([working], clock)
    await history.observe(middle, clock)
    await history.observe([done], clock)
    assert.equal(await store.get(), null)
  }
  for (const end of [snapshot('done', 13_000, 14_000, 'replacement'), snapshot('done', 13_000, 14_000, 'session', 'Claude'),
    snapshot('done', 11_000, 15_000), snapshot('done', 16_000, 16_001), snapshot('done', 13_000, 100_000)]) {
    const store = memory()
    const history = new NativeTurnHistory(store)
    await history.observe([working], clock)
    await history.observe([end], () => end.observedAt)
    assert.equal(await store.get(), null)
  }
  const store = memory()
  const history = new NativeTurnHistory(store)
  await seed(history)
  const stale = snapshot('working', 200_000, 204_000)
  await history.observe([stale], () => stale.observedAt + 80_000)
  assert.equal(stale.row.forecast, undefined)
})

test('bounded history ages out, retries a failed save and cannot learn a duplicate interval', async () => {
  const store = memory()
  let fail = true
  const history = new NativeTurnHistory({get: store.get, set: async (key, value) => {
    if (fail) throw Error('temporarily unavailable')
    await store.set(key, value)
  }})
  let start = 0
  for (let i = 0; i < 60; i++) {
    const end = start + 4000
    await history.observe([snapshot('working', start, end)], () => base + end)
    await history.observe([snapshot('done', end + 1, end + 4)], () => base + end + 4)
    start = end + 5
  }
  assert.equal(await store.get(), null)
  fail = false
  await history.observe([], () => base + start)
  const saved = await store.get()
  assert.ok(Array.isArray(saved))
  assert.equal(saved.length, 48)
  assert.ok(!JSON.stringify(saved).includes('session'))
  const replay = new NativeTurnHistory(store)
  const last = start - 4005
  await replay.observe([snapshot('working', last, last + 4000)], () => base + start)
  await replay.observe([snapshot('done', last + 4001, last + 4004)], () => base + start)
  assert.deepEqual(await store.get(), saved)
  const old = start + 31 * 24 * 60 * 60_000
  const next = snapshot('working', old, old)
  await replay.observe([next], () => next.observedAt)
  assert.equal(next.row.forecastUnavailable, 'insufficient-history')
  assert.deepEqual(await store.get(), [])
})

test('unreadable storage is retried and malformed stored history cannot bootstrap an estimate', async () => {
  let readable = false
  const store = memory()
  await store.set('', [{provider: 'codex', duration: 123}])
  const history = new NativeTurnHistory({set: store.set, get: async () => {
    if (!readable) throw Error('offline')
    return store.get()
  }})
  const read = snapshot('working', 0, 100)
  await history.observe([read], () => read.observedAt)
  assert.equal(read.row.forecastUnavailable, undefined)
  readable = true
  await history.observe([read], () => read.observedAt)
  assert.equal(read.row.forecastUnavailable, 'insufficient-history')
  assert.equal(read.row.forecast, undefined)
  await seed(history)
  const persisted = await store.get()
  assert.ok(Array.isArray(persisted))
  assert.equal(persisted.length, 5)
})
