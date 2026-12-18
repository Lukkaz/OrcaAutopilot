import {assert, test} from 'orca/testing'
import {createSharedProjectReader, readSharedWorkspaces, sharedProjectRoutes} from './shared-project-directory'

const ok = (result: object) => ({ok: true, result})
const env = (id: string, name = id) => ({id, name})
const orchard = {id: 'orchard-id', displayName: 'Orchard', kind: 'git', path: '/private/checkout'}
const runtimeA = '95ea6d70-ce57-4039-8620-dbd30e638fbb'
const runtimeB = '4293e9af-a794-4f5c-b9f1-284e76fa1502'

test('workspace previews require the same runtime, checkout and server-local worktrees',async()=>{
  const calls:string[][]=[]
  const row={repoId:orchard.id,hostId:'local',path:'/private/worktree',branch:'refs/heads/review'}
  let runtimeId=runtimeA, repo=orchard, truncated=false, worktree=row
  const read=createSharedProjectReader(async args=>{
    calls.push(args)
    const result=args[0]==='environment' ? {environments:[env('studio')]} :
      args[0]==='repo' ? {repos:[repo]} : args[0]==='status' ?
      {target:{kind:'environment',environment:'studio'},runtime:{runtimeId,reachable:true}} :
      {hostScope:{hostIds:['local']},truncated,worktrees:[worktree,{...row,isArchived:true,branch:'archive'}]}
    return {...ok(result),_meta:{runtimeId}}
  })
  const directory=await read()
  const id=directory.projects[0].id
  calls.length=0
  assert.equal(await readSharedWorkspaces(directory,orchard.id),null)
  assert.equal(await readSharedWorkspaces(JSON.parse(JSON.stringify(directory)),id),null)
  assert.equal(calls.length,0)
  assert.deepEqual(await readSharedWorkspaces(directory,id),{count:1,branches:['review']})
  assert.deepEqual(calls[0],['worktree','list','--environment','studio','--repo','id:'+orchard.id,'--limit','40'])
  truncated=true
  assert.deepEqual(await readSharedWorkspaces(directory,id),{count:null,branches:['review']})
  worktree={...row,hostId:'ssh:other'}
  assert.equal(await readSharedWorkspaces(directory,id),null)
  worktree={...row,repoId:'other'}
  assert.equal(await readSharedWorkspaces(directory,id),null)
  worktree=row
  repo={...orchard,path:'/another/checkout'}
  assert.equal(await readSharedWorkspaces(directory,id),null)
  repo=orchard
  runtimeId=runtimeB
  assert.equal(await readSharedWorkspaces(directory,id),null)
})

test('selecting a paired registration survives collisions and never transfers to a replacement checkout', async () => {
  const local = {...orchard, displayName: 'Local'}
  const ssh = {...orchard, displayName: 'SSH', path: '/other/atlas', executionHostId: 'ssh:private'}
  let repos: object[] = [local]
  let runtimeId = runtimeA
  const read = createSharedProjectReader(async args => ({
    ...ok(args[0] === 'environment' ? {environments: [{...env('studio'), runtimeId}]} :
      args[0] === 'repo' ? {repos} : {
        target: {kind: 'environment', environment: 'studio'}, runtime: {reachable: true, runtimeId}
      }), _meta: {runtimeId}
  }))
  const selected = (await read()).projects[0].id
  repos = [ssh, local]
  const both = await read(true)
  assert.equal(both.projects[1].id, selected)
  const sshId = both.projects[0].id
  assert.ok(sshId !== selected)
  repos = [ssh]
  assert.equal((await read(true)).projects[0].id, sshId)
  repos = [{...ssh, path: '/replacement/atlas'}]
  const replacement = (await read(true)).projects[0].id
  assert.ok(replacement !== sshId && replacement !== selected)
  runtimeId = runtimeB
  assert.ok((await read(true)).projects[0].id !== replacement)
  repos = [{...local, path: null}, {...local, path: null}]
  const ambiguous = (await read(true)).projects
  assert.equal(new Set(ambiguous.map(p => p.id)).size, 2)
  repos = [local]
  assert.ok(ambiguous.every(p => p.id !== selected && p.id !== replacement))
  const restored = (await read(true)).projects[0].id
  assert.ok(ambiguous.every(p => p.id !== restored))
})

test('stable authenticated pairing survives a runtime restart and rotates on re-pair and removal', async () => {
  let listed = true, truncated = false, generation = 200, runtimeId = runtimeA, statusOk = true, device: string | null = 'private-device'
  const read = createSharedProjectReader(async args => ({
    ...ok(args[0] === 'environment' ? {truncated, environments: listed ? [{
      ...env('studio'), runtimeId, createdAt: 100, pairingRevision: generation, pairedDeviceId: device
    }] : []} : args[0] === 'repo' ? {repos: [orchard]} : {
      target: {kind: 'environment', environment: 'studio'}, runtime: {reachable: statusOk, runtimeId}
    }), _meta: {runtimeId}
  }))
  const selected = (await read()).projects[0].id
  runtimeId = runtimeB
  assert.equal((await read(true)).projects[0].id, selected)
  generation++
  const rebound = (await read(true)).projects[0].id
  assert.ok(rebound !== selected)
  listed = false
  truncated = true
  assert.deepEqual(await read(true), {projects: [], partial: true})
  listed = true
  truncated = false
  assert.equal((await read(true)).projects[0].id, rebound)
  statusOk = false
  assert.ok((await read(true)).projects[0].id !== rebound)
  listed = false
  assert.equal((await read(true)).projects.length, 0)
  statusOk = listed = true
  const readded = (await read(true)).projects[0].id
  assert.ok(readded !== selected && readded !== rebound)
  device = null
  const incomplete = (await read(true)).projects[0].id
  generation++
  assert.ok((await read(true)).projects[0].id !== incomplete)
})

test('paired folder labels distinguish projects across equivalent server and project names', async () => {
  const records = [
    {id:'one', name:'Studio', title:'Atlas', path:'/sensitive/north/atlas', runtimeId: runtimeA},
    {id:'two', name:'Stúdio', title:'ÁTLAS', path:'/sensitive/south/atlas', runtimeId: runtimeB},
    {id:'three', name:'East', title:'Atlas', path:'/sensitive/elsewhere/atlas', runtimeId: runtimeA},
    {id:'four', name:'studio', title:'Mirror', path:'/sensitive/elsewhere/atlas', runtimeId: runtimeB}
  ]
  const read = createSharedProjectReader(async args => {
    if (args[0] === 'environment') return ok({environments: records.map(r=>env(r.id,r.name))})
    const row = records.find(r=>r.id===args[args.length-1])!
    return {...ok(args[0]==='repo' ? {repos:[{...orchard, displayName:row.title, path:row.path}]} : {
      target:{kind:'environment',environment:row.id}, runtime:{reachable:true,runtimeId:row.runtimeId}
    }), _meta:{runtimeId:row.runtimeId}}
  })
  const result = await read()
  assert.deepEqual(result.projects.map(p=>p.folderLabel), ['north/atlas', 'south/atlas', 'atlas', 'atlas'])
  assert.ok(result.projects.every(p=>!p.pickerAliasOf))
  assert.ok(!JSON.stringify(result).includes('sensitive'))
})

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
  assert.equal(new Set(result.projects.map(p=>p.id)).size, 2)
  assert.ok(result.projects.every(p=>p.id.startsWith('paired:v2:')))
  assert.deepEqual(result.projects.map(({id, ...fields})=>fields), ['North','Studio'].map(sharedServer => ({
    name: 'Orchard', sharedServer, kind: 'git', local: false, folderLabel:'checkout',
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
    assert.equal(duplicate.folderLabel,first.folderLabel)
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
  const distinctProjects = result.projects.filter(p => !p.pickerAliasOf)
  assert.deepEqual(distinctProjects.map(p => p.name), ['Atlas', 'Atlas', 'Atlas'])
  const retained = result.projects.filter(p => p.pickerAliasOf)
  assert.ok(retained.length > 0 && retained.length < aliases.length)
  assert.ok(retained.every(p => p.pickerAliasOf === distinctProjects[0].id))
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
  assert.equal(new Set(result.projects.map(p=>p.id)).size, repos.length)
  const [legacy, explicit] = result.projects.slice(3, 5)
  assert.equal(legacy.pickerAliasOf ?? legacy.id, explicit.pickerAliasOf ?? explicit.id)
  assert.equal(result.projects.filter(p=>p.pickerAliasOf).length, 1)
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
    id: result.projects[0].id, name: 'Orchard', kind: 'git', sharedServer: 'good',
    local: false, hidden: false, workspaces: null, working: null, waiting: null, partial: true, folderLabel: 'checkout'
  }]})
})

test('two live routes to one Orca runtime share its folders; matching records from another runtime stay distinct', async () => {
  const first = 'f69ebc14-1eed-4f16-ba9c-ce2773918ec9'
  const second = '7ca961be-cc15-4c12-8f15-8b4b29b90c8f'
  const routes = ['alpha', 'beta', 'other', 'offline', 'forwarded', 'misrouted', 'missing', 'stale', 'marker']
  const repo = {...orchard, upstream: 'https://example.org/team/repo', gitRemoteIdentity: 'github:team/repo'}
  const read = createSharedProjectReader(async args => {
    if (args[0] === 'environment') return ok({environments: routes.map(id => ({
      ...env(id, 'Studio'), runtimeId: id === 'other' || id === 'stale' ? second : first,
      pairedDeviceId: 'private-device', endpoints: ['private-endpoint']
    }))})
    const id = args[args.length - 1]
    const envelope = {_meta: {runtimeId: id === 'other' ? second : id === 'marker' ? 'forwarded' : first}}
    if (args[0] === 'repo') return {...ok({repos: [repo, {...repo, id: 'ssh-copy', connectionId: 'private-ssh'}]}), ...envelope}
    if (id === 'offline') throw new Error('Status timed out')
    const runtimeId = id === 'other' || id === 'forwarded' ? second : id === 'missing' ? null : first
    const target = {kind: 'environment', environment: id === 'misrouted' ? 'alpha' : id}
    return {...ok({target, runtime: {runtimeId, reachable: true}}), ...envelope}
  })
  const result = await read()
  const aliases = result.projects.filter(p => p.pickerAliasOf)
  assert.equal(aliases.length, 2)
  const [aLocal,aSsh,bLocal,bSsh] = result.projects
  assert.equal(aLocal.pickerAliasOf ?? aLocal.id, bLocal.pickerAliasOf ?? bLocal.id)
  assert.equal(aSsh.pickerAliasOf ?? aSsh.id, bSsh.pickerAliasOf ?? bSsh.id)
  assert.equal(result.projects.length, routes.length * 2)
  assert.deepEqual([...sharedProjectRoutes(result).values()].map(r=>r.environmentId).sort(), ['alpha','beta','other'])
  for (const secret of [first, second, 'private', 'github:', 'example.org']) {
    assert.ok(!JSON.stringify(result).includes(secret))
  }
})

test('private route evidence follows the cached directory and expires with removed or re-paired routes', async () => {
  const first = '4ba36e2b-76b0-4aa1-ba37-25be627cd29f'
  const second = '1f4cbe06-c051-45d1-8dd3-02bff9aeee1f'
  let refreshed = false
  const read = createSharedProjectReader(async args => {
    const replacement = refreshed ? 'replacement' : 'old'
    if (args[0] === 'environment') return ok({environments: [env(replacement, 'Studio'), env('persistent')]})
    const id = args[args.length - 1]
    const runtimeId = refreshed && id === 'replacement' ? second : first
    const envelope = {_meta: {runtimeId}}
    if (args[0] === 'repo') return {...ok({repos: [orchard]}), ...envelope}
    // The persistent route restarts between repo.list and status on refresh.
    const statusId = refreshed ? second : first
    return {...ok({target: {kind: 'environment', environment: id}, runtime: {runtimeId: statusId, reachable: true}}),
      _meta: {runtimeId: statusId}}
  })
  const initial = await read()
  const routes = sharedProjectRoutes(initial)
  assert.deepEqual(routes.get(initial.projects[0].id), {environmentId: 'old', repoId: orchard.id, path: orchard.path})
  const [a,b] = initial.projects
  assert.equal(a.pickerAliasOf ?? a.id, b.pickerAliasOf ?? b.id)
  refreshed = true
  assert.equal(sharedProjectRoutes(await read()), routes)
  const latest = await read(true)
  assert.equal(latest.projects.length, 2)
  assert.ok(latest.projects.every(p=>!routes.has(p.id)))
  assert.ok(latest.projects.every(p => !p.pickerAliasOf))
  assert.deepEqual([...sharedProjectRoutes(latest).values()], [{environmentId:'replacement', repoId:orchard.id, path:orchard.path}])
  assert.equal(sharedProjectRoutes(JSON.parse(JSON.stringify(latest))).size, 0)
  assert.ok(!JSON.stringify(latest).includes('/private'))
})

test('only retained, unambiguous server-local registrations supply worker route evidence', async () => {
  const runtimeId = '3b2b78fc-7371-4fbe-9458-6bd456ebcb43'
  const rows = [
    {...orchard, id: 'relative', path: 'private/foo'}, {...orchard, id: 'parent', path: '/private/../foo'},
    {...orchard, id: 'ambiguous', path: '//srv/share/foo'}, {...orchard, id: 'nested', executionHostId: 'runtime:elsewhere'},
    {...orchard, id: 'ssh', connectionId: 'private-ssh'}, {...orchard, id: 'conflict', executionHostId: 'local', connectionId: 'ssh'},
    {...orchard, id: 'duplicate', displayName:'Colliding'}, {...orchard, id: 'duplicate', displayName:'Colliding', connectionId: 'ssh'},
    ...Array.from({length: 400}, (_, i) => ({...orchard, displayName:'Eligible', id: 'good-' + i, path: 'C:\\private\\' + i})),
  ]
  const result = await createSharedProjectReader(async args => ({
    ...ok(args[0] === 'environment' ? {environments: [env('only')]} : args[0] === 'repo' ? {repos: rows} : {
      target: {kind: 'environment', environment: 'only'}, runtime: {runtimeId, reachable: true}
    }), _meta: {runtimeId}
  }))()
  const good = result.projects.filter(p => p.name==='Eligible')
  const duplicate = result.projects.filter(p => p.name==='Colliding')
  assert.equal(new Set(duplicate.map(p => p.id)).size, 2)
  assert.ok(duplicate.every(p => !p.pickerAliasOf))
  assert.ok(good.length > 0 && good.length < 400)
  assert.deepEqual([...sharedProjectRoutes(result).keys()], good.map(p => p.id))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 48 * 1024)
})
