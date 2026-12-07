import {assert, test} from 'orca/testing'
import {createSharedProjectReader} from './shared-project-directory'

const ok = (result: object) => ({ok: true, result})
const env = (id: string, name = id) => ({id, name})
const orchard = {id: 'orchard-id', displayName: 'Orchard', kind: 'git', path: '/private/checkout'}

test('paired registrations expose host-scoped picker identities and directory information only', async () => {
  const calls: string[][] = []
  const read = createSharedProjectReader(async args => {
    calls.push(args)
    if (args[0] === 'environment') return ok({environments: [
      {...env('one', 'North'), endpoints: ['private endpoint']}, env('two', 'Studio')
    ]})
    return ok({repos: [orchard, {...orchard, id: 'hidden', hiddenAt: 10}]})
  })
  const result = await read()
  assert.deepEqual(calls, [['environment','list'], ['repo','list','--environment','one'], ['repo','list','--environment','two']])
  assert.equal(result.partial, false)
  assert.deepEqual(result.projects, [['one','North'],['two','Studio']].map(([id, sharedServer]) => ({
    id: 'paired:'+id+':orchard-id', name: 'Orchard', sharedServer, kind: 'git', local: false, folderLabel:'checkout',
    hidden: false, workspaces: null, working: null, waiting: null, partial: true
  })))
})

test('same-folder aliases on a paired server stay separate from its SSH registrations and other servers',async()=>{
  const local={...orchard,id:'a',displayName:'Atlas',path:'/private/work/atlas'}
  const alias={...local,id:'b',displayName:'atlas',path:local.path+'/'}
  const ssh={...local,id:'c',connectionId:'machine'}
  const read=createSharedProjectReader(async args=>args[0]==='environment' ? ok({environments:[env('one'),env('two')]}) :
    ok({repos:[alias,ssh,local]}))
  const {projects}=await read()
  for (const server of ['one','two']) {
    const [duplicate,other,first]=projects.filter(p=>p.sharedServer===server)
    assert.equal(duplicate.pickerAliasOf,first.id)
    assert.equal(other.pickerAliasOf,undefined)
    assert.equal(first.folderLabel,'atlas')
  }
  assert.ok(!JSON.stringify(projects).includes('/private'))
})

test('shared discovery coalesces requests, tolerates an offline host and expires removed registrations', async () => {
  let clock = 0, calls = 0
  const read = createSharedProjectReader(async args => {
    calls++
    if (args[0] === 'environment') return ok({environments: clock ? [] : [env('offline'), env('online')]})
    if (args[3] === 'offline') throw new Error('offline')
    return ok({repos: [orchard]})
  }, () => clock)
  const [first, second] = await Promise.all([read(), read()])
  assert.deepEqual(first, second)
  assert.equal(first.partial, true)
  assert.equal(first.projects[0].name, 'Orchard')
  await read()
  assert.equal(calls, 3)
  clock = 1
  const refreshed = await Promise.all([read(true), read()])
  assert.deepEqual(refreshed, [{projects: [], partial: false}, {projects: [], partial: false}])
  assert.equal(calls, 4)
  clock = 61_000
  assert.deepEqual(await read(), {projects: [], partial: false})
  assert.equal(calls, 5)
})

test('malformed replies, truncated lists and oversized projections report incomplete discovery', async () => {
  const unavailable = await createSharedProjectReader(async () => ({ok: false}))()
  assert.deepEqual(unavailable, {projects: [], partial: true})
  for (const result of [{environments: [env('one')], truncated: true}, {environments: [env('one'), env('--invalid')]}]) {
    const value = await createSharedProjectReader(async args => args[0] === 'environment'
      ? ok(result) : ok({repos:[orchard]}))()
    assert.equal(value.projects.length, 1)
    assert.equal(value.partial, true)
  }
  const many = Array.from({length: 650}, (_, i) => ({...orchard, id: 'project-' + i}))
  const bounded = await createSharedProjectReader(async args =>
    ok(args[0] === 'environment' ? {environments: [env('one')]} : {repos: many}))()
  assert.equal(bounded.partial, true)
  assert.ok(bounded.projects.length > 0 && bounded.projects.length < many.length)
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.projects)) <= 48 * 1024)
})

test('four timed-out servers leave time to list a fifth', async () => {
  let clock = 0
  const ids = ['a','b','c','d','online']
  const read = createSharedProjectReader(async (args,timeout) => {
    if (args[0] === 'environment') return ok({environments: ids.map(id=>env(id))})
    if (args[3] === 'online') return ok({repos: [orchard]})
    const end = clock + timeout
    await Promise.resolve()
    clock = Math.max(clock, end)
    throw new Error('Timed out')
  }, () => clock)
  const result = await read()
  assert.equal(result.partial,true)
  assert.deepEqual(result.projects.map(p=>p.sharedServer),['online'])
})

test('bounded shared inventory retains distinct projects and only aliases with a returned target', async () => {
  const aliases = Array.from({length: 400}, (_, i) => ({...orchard, id: 'copy-' + i, displayName: '園'.repeat(100)}))
  const canonical = {...orchard, id: 'first', displayName: 'Atlas'}
  const distinct = {...canonical, id: 'other', path: '/private/other/checkout'}
  const read = createSharedProjectReader(async args => args[0] === 'environment'
    ? ok({environments: [env('one', 'Studio'), env('two', 'Studio')]})
    : ok({repos: args[3] === 'one' ? [...aliases, canonical, distinct] : [canonical]}))
  const result = JSON.parse(JSON.stringify(await read())) as Awaited<ReturnType<typeof read>>
  assert.equal(result.partial, true)
  assert.deepEqual(result.projects.filter(p => !p.pickerAliasOf).map(p => p.id),
    ['paired:one:first', 'paired:one:other', 'paired:two:first'])
  const retained = result.projects.filter(p => p.pickerAliasOf)
  assert.ok(retained.length > 0 && retained.length < aliases.length)
  assert.ok(retained.every(p => p.pickerAliasOf === 'paired:one:first'))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 48 * 1024)
})

test('malformed host identities leave registrations selectable and preserve healthy rows', async () => {
  const repos = [
    {...orchard, id: 'a'},
    {...orchard, id: 'b', connectionId: 12},
    {...orchard, id: 'c', connectionId: '\ud800'},
    {...orchard, id: 'd', connectionId: 'machine'},
    {...orchard, id: 'e', executionHostId: 'ssh:machine'},
    {...orchard, id: 'f', kind: 'folder'},
    {...orchard, id: 'g', path: '/elsewhere/checkout'},
  ]
  const result = await createSharedProjectReader(async args => args[0] === 'environment'
    ? ok({environments: [env('one')]}) : ok({repos}))()
  assert.equal(result.partial, true)
  assert.deepEqual(result.projects.map(p => [p.id, p.pickerAliasOf ?? null]),
    repos.map(r => ['paired:one:' + r.id, r.id === 'e' ? 'paired:one:d' : null]))
})

test('shared JSON responses isolate failed hosts and carry only directory fields across the boundary', async () => {
  const replies: Record<string, unknown> = {
    broken: {ok: false, result: {repos: [orchard]}},
    malformed: ok({repos: {}}),
    good: ok({repos: [{...orchard, connectionId: 'private-host', upstream: 'private-url'}], totalCount: 2})
  }
  const result = await createSharedProjectReader(async args => args[0] === 'environment'
    ? ok({environments: Object.keys(replies).map(id => ({...env(id), endpoints: ['private-endpoint']}))})
    : replies[args[3]])()
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {partial: true, projects: [{
    id: 'paired:good:orchard-id', name: 'Orchard', kind: 'git', sharedServer: 'good',
    local: false, hidden: false, workspaces: null, working: null, waiting: null, partial: true, folderLabel: 'checkout'
  }]})
})
