import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { Buffer } from 'node:buffer'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import { assert, test } from 'orca/testing'
import { createCollectionScheduler } from './collection-scheduler'
import { collectMergedBranches } from './repository-collector'
import { command } from './policy'
import { stopScope } from './interlock'

const scanInterval = 5 * 60_000
const serverStart = Date.UTC(2026, 11, 4, 12)
const head = 'a'.repeat(40)
const counts = {scanned:0, remoteDeleted:0, localDeleted:0, retained:0, partial:false}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(),'orca-collection-'))
  await command('git',['init','--quiet','-b','main',root])
  await command('git',['-C',root,'remote','add','origin','https://github.com/example/repo.git'])
  const row = {id:'p', path:root, name:'Example', kind:'git', hostId:'local', hidden:false}
  const store = new Map<string,unknown>()
  const state = {projects:[row], directoryReads:0, truncated:false, unreadable:false, unwritable:false,
    workspaces:[] as {kind:string; branch:string; hostId:string; projectId:string}[], workspacesPartial:false,
    presenceBranch:false, peerAt:Date.now()-1000, peerBranch:'peer/topic', unreadablePresence:false, wrongViewer:false,
    presenceQueries:[] as string[],
    viewer:'V_1', repoId:'R_1', permission:'WRITE', repo:'example/repo', partial:false, head,
    server:serverStart, local:serverStart-86_400_000, queries:[] as string[]}
  const orca = {
    grantedCapabilities:['workspace:read','storage:own','workspace:write'],
    host:{async call(method:string) {
      if (method==='workspace.list') return {workspaces:state.workspaces,truncated:state.workspacesPartial}
      assert.equal(method,'project.list')
      state.directoryReads++
      return {projects:state.projects, truncated:state.truncated}
    }},
    storage:{
      async get(key:string) {
        if (state.unreadable) throw new Error('private storage error')
        return store.get(key) ?? null
      },
      async set(key:string,value:unknown) {
        if (state.unwritable) throw new Error('private storage error')
        store.set(key,value)
      }
    }
  }
  async function gh(args:string[]) {
    const identity = args.includes('--include')
    const query = args.find(s=>s.startsWith('query=')) ?? ''
    // Exercise the read-only presence reader through its actual gh interface.
    if (args.some(s=>s==='repo='+state.repoId)) {
      state.presenceQueries.push(query)
      assert.ok(query.startsWith('query=query('))
      const id='f01a0f7e-6c79-4124-ae20-a90f572132a8', at=state.peerAt
      const blob=(data:unknown)=>{const text=JSON.stringify(data); return {__typename:'Blob',isTruncated:false,byteSize:Buffer.byteLength(text),text}}
      const reply=(data:unknown)=>JSON.stringify({data})
      if (args.includes('ref=refs/heads/autopilot/presence')) {
        return reply({viewer:{id:state.wrongViewer?'unexpected':state.viewer},node:{id:state.repoId,
          defaultBranchRef:{name:'main',target:{oid:head}},ref:state.presenceBranch ? {id:'presence-ref',target:{oid:head}} : null}})
      }
      if (args.some(s=>s.startsWith('names='))) return reply({node:{object:blob([{id,at,assigned:1}]),
        names:blob({repositoryId:state.repoId,reports:[{id,at,name:'Studio Two'}]}),legacy:null}})
      assert.ok(query.includes('b0:object'))
      if (state.unreadablePresence) throw new Error('Private presence read failed')
      return reply({node:{b0:blob({repositoryId:state.repoId,id,at,complete:true,branches:[{branch:state.peerBranch,provider:'Codex'}]})}})
    }
    const list = query.includes('query ListMerged')
    state.queries.push(identity ? (list ? 'combined' : 'authority') : 'collection')
    const repository = {id:state.repoId,nameWithOwner:state.repo,isFork:false,isArchived:false,
      viewerPermission:state.permission,defaultBranchRef:{name:'main',target:{oid:state.head}}}
    const data = {viewer:{id:state.viewer},repository}
    const headers = identity ? 'HTTP/2 200 OK\r\nDate: '+new Date(state.server).toUTCString()+'\r\n\r\n' : ''
    if (identity && !list) return headers+JSON.stringify({data})
    if (state.partial) throw new Error('private GitHub response')
    if (args[3].includes('/rules/branches/')) return '[]'
    if (args[3].includes('/compare/')) return JSON.stringify({status:'identical',merge_base_commit:{sha:state.head}})
    const nodes = [-60_000,0,1000].map((ms,index)=>({
      id:'PR_'+index, number:index+1, state:'MERGED', mergedAt:new Date(serverStart+ms).toISOString(),
      headRefName:'topic-'+index, headRefOid:state.head, baseRefName:'main', isCrossRepository:false,
      headRepository:{id:state.repoId}, baseRepository:{id:state.repoId}, mergeCommit:{oid:state.head},
      author:{id:state.viewer}, headRef:null
    }))
    if (args.some(a=>a.includes('query VerifyMerged'))) {
      assert.ok(args.includes('branch=topic-2'))
      const pr = {...nodes[2],commits:{nodes:[{commit:{oid:state.head}}]},
        timelineItems:{nodes:[],pageInfo:{hasNextPage:false,hasPreviousPage:false}}}
      return JSON.stringify({data:{...data,repository:{...repository,pullRequest:pr,ref:null,
        asBase:{totalCount:0},history:{totalCount:1,nodes:[{id:pr.id}]},
        branchProtectionRules:{nodes:[],pageInfo:{hasNextPage:false}}}}})
    }
    assert.ok(args.some(a=>a.includes('query ListMerged')))
    return headers+JSON.stringify({data:{...data,repository:{...repository,pullRequests:{nodes,pageInfo:{hasNextPage:false}}}}})
  }
  const api = orca as unknown as OrcaWorkerApi
  const options = {now:()=>state.local, gh}
  const start = () => createCollectionScheduler(api,options)
  return {root, row, orca, api, state, store, options, start, advance(ms = scanInterval) {
    state.local += ms
    state.server += ms
  }, async clean() { await rm(root,{recursive:true,force:true}) }}
}

test('a repository-scoped coordinator stop survives between scans and fences mutations in progress',async()=>{
  const f=await fixture()
  try {
    let allowed=true,attempts=0
    const collector=createCollectionScheduler(f.api,{...f.options,coordinatorAllows:async()=>allowed,
      async collect(_input,guard) {
        attempts++
        assert.equal(await guard!.isEnabled!(),true)
        allowed=false
        assert.equal(await guard!.isEnabled!(),false)
        return counts
      }})
    await collector.poll()
    f.advance()
    await collector.poll()
    f.advance(10*60_000)
    await collector.poll()
    assert.equal(attempts,1)
    assert.equal(collector.lastResults().at(-1)?.status,'stopped')
    await collector.close()
  } finally {await f.clean()}
})

test('fresh installation automatically establishes a server-time cutoff then runs the production collector after restart',async()=>{
  const f = await fixture()
  try {
    const git = (...args:string[]) => command('git',['-C',f.root,...args])
    await git('-c','core.hooksPath='+devNull,'-c','commit.gpgSign=false','-c','user.name=Test',
      '-c','user.email=test@example.test','commit','--quiet','--allow-empty','-m','fixture')
    f.state.head = await git('rev-parse','HEAD')
    for (const branch of ['topic-0','topic-1','topic-2']) {
      await git('branch',branch)
      await git('config','branch.'+branch+'.remote','origin')
      await git('config','branch.'+branch+'.merge','refs/heads/'+branch)
    }
    const refs = () => git('for-each-ref','--format=%(refname:short)','refs/heads/topic-*')
    const first = f.start()
    await first.poll()
    assert.deepEqual((await refs()).split(/\r?\n/),['topic-0','topic-1','topic-2'])
    assert.deepEqual(first.lastResults().map(r=>r.status),['enrolled'])
    assert.deepEqual(f.state.queries,['authority'])
    const saved = [...f.store.values()][0] as {enabledAt:number}
    assert.equal(saved.enabledAt,serverStart+999)
    assert.equal(f.store.size,2)
    await first.close()
    f.advance()
    const restored = f.start()
    await restored.poll()
    const [receipt] = restored.lastResults()
    assert.equal(receipt.status,'complete')
    assert.equal(receipt.scanned,1)
    assert.equal(receipt.localDeleted,1)
    assert.equal(receipt.remoteDeleted,0)
    assert.deepEqual((await refs()).split(/\r?\n/),['topic-0','topic-1'])
    assert.ok(!JSON.stringify([receipt,saved]).includes(f.root))
    await restored.close()
  } finally { await f.clean() }
})

test('account, repository ID, origin and checkout changes each establish a fresh cutoff',async()=>{
  const f = await fixture()
  try {
    const scheduler = f.start()
    const cutoffs:number[] = []
    async function enroll() {
      await scheduler.poll()
      assert.equal(scheduler.lastResults().at(-1)?.status,'enrolled')
      cutoffs.push(([...f.store.values()][0] as {enabledAt:number}).enabledAt)
      f.advance()
    }
    await enroll()
    f.state.viewer = 'V_2'
    await enroll()
    f.state.repoId = 'R_2'
    await enroll()
    await command('git',['-C',f.root,'remote','set-url','origin','https://github.com/example/new.git'])
    f.state.repo = 'example/new'
    await enroll()
    const nested = join(f.root,'replacement')
    await command('git',['init','--quiet',nested])
    await command('git',['-C',nested,'remote','add','origin','https://github.com/example/new.git'])
    f.row.path = nested
    await enroll()
    assert.equal(new Set(cutoffs).size,5)
    assert.deepEqual(f.state.queries,['authority','combined','combined','combined','combined'])
    await scheduler.close()
  } finally { await f.clean() }
})

test('rotation advances through failed checkouts and empty projects, excluding hidden, remote and folder registrations',async()=>{
  const f = await fixture()
  try {
    const nested = join(f.root,'missing-root')
    await mkdir(nested)
    f.state.projects = [
      {...f.row,id:'a',path:nested}, {...f.row,id:'b'}, {...f.row,id:'c'}, {...f.row,id:'d',hidden:true},
      {...f.row,id:'e',hostId:'ssh:remote'}, {...f.row,id:'f',kind:'folder'}
    ]
    const visited:string[] = []
    const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(input) {
      visited.push(input.projectId)
      return {...counts,partial:input.projectId==='b'}
    }})
    for (let i=0;i<6;i++) { await scheduler.poll(); f.advance() }
    assert.deepEqual(scheduler.lastResults().map(r=>r.status),['unavailable','enrolled','enrolled','unavailable','partial','complete'])
    assert.deepEqual(visited,['b','c'])
    assert.ok(!JSON.stringify(scheduler.lastResults()).includes(nested))
    await scheduler.close()
  } finally { await f.clean() }
})

test('twelve enrolled projects share an hourly idle budget across worker restart',async()=>{
  const f = await fixture()
  try {
    const visits = new Map<string,number>()
    f.state.projects = await Promise.all(Array.from({length:12},async (_,i)=>{
      const path = join(f.root,'project-'+i)
      await command('git',['init','-q','-b','main',path])
      await command('git',['-C',path,'remote','add','origin','https://github.com/example/repo.git'])
      return {...f.row,id:'project-'+i,path}
    }))
    const start = ()=>createCollectionScheduler(f.api,{...f.options,async collect(input,controls) {
      visits.set(input.projectId,(visits.get(input.projectId) ?? 0)+1)
      return collectMergedBranches(input,controls)
    }})
    let scheduler = start()
    for (let tick=0;tick<12;tick++) { await scheduler.poll(); f.advance(30_000) }
    assert.equal(f.state.queries.length,12)
    f.state.queries.length = 0
    for (let tick=0;tick<120;tick++) {
      if (tick===60) { await scheduler.close(); scheduler=start() }
      await scheduler.poll()
      f.advance(30_000)
    }
    // Before #32 these same 120 ticks issued 120 authority + 120 list calls.
    assert.deepEqual([...visits.values()],Array(12).fill(3))
    assert.deepEqual(f.state.queries,Array(36).fill('combined'))
    await scheduler.close()
  } finally { await f.clean() }
})

test('an unchanged protected merge is retried at bounded intervals and collected once protection clears',async()=>{
  const f = await fixture()
  try {
    const git = (...args:string[])=>command('git',['-C',f.root,...args])
    await git('-c','core.hooksPath='+devNull,'-c','commit.gpgSign=false','-c','user.name=Test',
      '-c','user.email=test@example.test','commit','--quiet','--allow-empty','-m','fixture')
    f.state.head = await git('rev-parse','HEAD')
    await git('branch','topic-2')
    await git('config','branch.topic-2.remote','origin')
    await git('config','branch.topic-2.merge','refs/heads/topic-2')
    let protectedBranch = true, calls = 0
    const start = ()=>createCollectionScheduler(f.api,{...f.options,async gh(args) {
      calls++
      if (protectedBranch && args[3].includes('/rules/branches/')) return '[{"type":"deletion"}]'
      return f.options.gh(args)
    }})
    let scheduler = start()
    await scheduler.poll()
    calls=0
    for (let tick=1;tick<=12;tick++) {
      f.advance()
      if (tick===6) { await scheduler.close(); scheduler=start() }
      await scheduler.poll()
    }
    assert.equal(calls,9)
    assert.equal(await git('rev-parse','topic-2'),f.state.head)
    protectedBranch = false
    f.advance(60*60_000)
    await scheduler.poll()
    assert.equal(scheduler.lastResults().at(-1)?.localDeleted,1)
    await scheduler.close()
  } finally { await f.clean() }
})

test('a throttled credential cools down across projects and restarts, then rotation recovers',async()=>{
  const f = await fixture()
  try {
    f.state.projects = Array.from({length:12},(_,i)=>({...f.row,id:'project-'+i}))
    let calls = 0, limited = true
    const start = ()=>createCollectionScheduler(f.api,{...f.options,async gh(args) {
      calls++
      if (limited) throw new Error('gh operation failed (rate limit).')
      return f.options.gh(args)
    }})
    let scheduler = start()
    for (let tick=0;tick<120;tick++) {
      if (tick===60) { await scheduler.close(); scheduler=start() }
      await scheduler.poll()
      f.advance(30_000)
    }
    assert.equal(calls,4)
    limited=false
    f.advance(60*60_000)
    for (let tick=0;tick<12;tick++) { await scheduler.poll(); f.advance(30_000) }
    assert.equal(scheduler.lastResults().filter(r=>r.status==='enrolled').length,12)
    await scheduler.close()
  } finally { await f.clean() }
})

test('a zero remaining budget waits for server reset despite workstation clock skew and restart',async()=>{
  const f = await fixture()
  try {
    let calls = 0
    const start = ()=>createCollectionScheduler(f.api,{...f.options,async gh(args) {
      calls++
      const response = await f.options.gh(args)
      if (calls!==1) return response
      const reset = (f.state.server+45*60_000)/1000
      return response.replace('Date:', 'X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: '+reset+'\r\nDate:')
    }})
    const first = start()
    await first.poll()
    assert.equal(first.lastResults().at(-1)?.status,'unavailable')
    await first.close()
    f.advance(44*60_000)
    const second = start()
    await second.poll()
    assert.equal(calls,1)
    f.advance(61_000)
    await second.poll()
    assert.equal(second.lastResults().at(-1)?.status,'enrolled')
    await second.close()
  } finally { await f.clean() }
})

test('an enrolled project retains its failed merge-list retry schedule through restart',async()=>{
  const f = await fixture()
  try {
    let scheduler = f.start()
    await scheduler.poll()
    f.state.queries.length=0
    f.state.partial=true
    for (let tick=1;tick<=120;tick++) {
      f.advance(30_000)
      if (tick===60) { await scheduler.close(); scheduler=f.start() }
      await scheduler.poll()
    }
    assert.deepEqual(f.state.queries,Array(4).fill('combined'))
    f.state.partial=false
    f.advance(20*60_000)
    await scheduler.poll()
    assert.equal(scheduler.lastResults().at(-1)?.status,'complete')
    await scheduler.close()
  } finally { await f.clean() }
})

test('frequent worker restart still limits enrollment to one project per directory interval',async()=>{
  const f = await fixture()
  try {
    f.state.projects = Array.from({length:5},(_,i)=>({...f.row,id:'project-'+i}))
    for (let tick=0;tick<15;tick++) {
      const scheduler=f.start()
      await scheduler.poll()
      await scheduler.close()
      f.advance(10_000)
    }
    assert.deepEqual(f.state.queries,Array(5).fill('authority'))
  } finally { await f.clean() }
})

test('permissions, broken storage, partial directory and non-writable identity fail closed with bounded retry',async()=>{
  const f = await fixture()
  try {
    const scheduler = f.start()
    f.orca.grantedCapabilities.pop()
    await scheduler.poll()
    assert.equal(f.state.directoryReads,0)
    f.orca.grantedCapabilities.push('workspace:write')
    f.advance()
    f.state.truncated = true
    await scheduler.poll()
    f.state.truncated = false
    f.advance()
    f.state.unreadable = true
    await scheduler.poll()
    f.state.unreadable = false
    const reads = f.state.directoryReads
    await scheduler.poll()
    assert.equal(f.state.directoryReads,reads)
    assert.deepEqual(f.state.queries,[])
    f.advance()
    f.state.permission = 'READ'
    await scheduler.poll()
    f.state.permission = 'WRITE'
    f.state.unwritable = true
    f.advance()
    await scheduler.poll()
    assert.ok(![...f.store.keys()].some(key=>key.startsWith('collection.baseline.')))
    f.state.unwritable = false
    f.advance(10*60_000)
    await scheduler.poll()
    assert.deepEqual(scheduler.lastResults().map(r=>r.status),['permissionRequired','unavailable','unavailable','unavailable','unavailable','enrolled'])
    const retry = f.start()
    f.state.partial = true
    f.advance()
    await retry.poll()
    assert.equal(retry.lastResults().at(-1)?.status,'unavailable')
    assert.ok(!JSON.stringify(retry.lastResults()).includes('private'))
    f.advance(4*60_000)
    await retry.poll()
    assert.equal(retry.lastResults().length,1)
    f.advance(60_000)
    await retry.poll()
    assert.equal(retry.lastResults().length,2)
    f.advance(60_000)
    await retry.poll()
    assert.equal(retry.lastResults().length,2)
    await scheduler.close()
    await retry.close()
  } finally { await f.clean() }
})

test('a second visible clone protects its checked-out branch even without an open Orca workspace',async()=>{
  const f = await fixture()
  try {
    const peer = join(f.root,'other-clone')
    await command('git',['init','--quiet','-b','topic',peer])
    await command('git',['-C',peer,'remote','add','origin','https://github.com/example/repo.git'])
    f.state.projects.push({...f.row,id:'z',path:peer})
    const answers:boolean[] = []
    const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(_input,controls) {
      const busy = controls!.branchInUse!
      answers.push(await busy('topic'), await busy('free'))
      f.state.workspaces.push({kind:'worktree',branch:'native-topic',hostId:'local',projectId:'z'})
      answers.push(await busy('native-topic'))
      f.state.workspaces.push({kind:'worktree',branch:'refs/heads/feature/native-topic',hostId:'local',projectId:'z'})
      answers.push(await busy('feature/native-topic'))
      f.state.workspacesPartial = true
      answers.push(await busy('free'))
      f.state.workspacesPartial = false
      await command('git',['-C',peer,'remote','set-url','origin','https://github.com/example/other.git'])
      answers.push(await busy('topic'))
      return counts
    }})
    await scheduler.poll()
    f.advance()
    await scheduler.poll()
    f.advance()
    await scheduler.poll()
    assert.deepEqual(answers,[true,false,true,true,true,false])
    await scheduler.close()
  } finally { await f.clean() }
})

test('a detached bisect in a registered sibling clone protects the candidate until the operation ends',async()=>{
  const f = await fixture()
  try {
    const peer = join(f.root,'sibling')
    const linked = join(f.root,'linked')
    const git = (path:string,...args:string[]) => command('git',['-C',path,'-c','core.hooksPath='+devNull,
      '-c','commit.gpgSign=false','-c','user.name=Test','-c','user.email=test@example.test',...args])
    await git(f.root,'init','--quiet','-b','main',peer)
    await git(peer,'remote','add','origin','https://github.com/example/repo.git')
    for (let i=0;i<3;i++) await git(peer,'commit','--quiet','--allow-empty','-m','fixture '+i)
    await git(peer,'worktree','add','-q','-b','topic',linked)
    await git(linked,'bisect','start','HEAD','HEAD~2')
    assert.equal(await git(linked,'rev-parse','--abbrev-ref','HEAD'),'HEAD')
    assert.ok(!(await git(peer,'worktree','list','--porcelain','-z')).includes('branch refs/heads/topic\0'))
    f.state.projects.push({...f.row,id:'z',path:peer})
    const answers:boolean[] = []
    const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(_input,controls) {
      const busy = controls!.branchInUse!
      answers.push(await busy('topic'))
      await git(peer,'remote','set-url','origin','https://github.com/example/other.git')
      answers.push(await busy('topic'))
      await git(peer,'remote','set-url','origin','https://github.com/example/repo.git')
      await git(linked,'bisect','reset')
      answers.push(await busy('topic'),await busy('free'))
      await git(linked,'switch','--detach')
      answers.push(await busy('topic'))
      return counts
    }})
    await scheduler.poll()
    f.advance()
    await scheduler.poll()
    f.advance()
    await scheduler.poll()
    assert.deepEqual(answers,[true,false,true,false,false])
    await scheduler.close()
  } finally { await f.clean() }
})

test('remote deletion guard reads exact recent shared branches on demand and a missing presence ref stays absent',async()=>{
  const f = await fixture()
  try {
    f.state.local = Date.now()
    f.state.presenceBranch = true
    const answers:boolean[][] = []
    const refreshed:boolean[] = []
    const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(_input,controls) {
      const busy = controls!.branchInUse!
      answers.push([await busy('peer/topic'),await busy('peer/Topic'),await busy('other')])
      if (answers.length === 1) {
        f.state.peerBranch = 'other'
        refreshed.push(await busy('other'))
        f.advance(5_000)
        refreshed.push(await busy('other'))
      }
      return counts
    }})
    await scheduler.poll()
    assert.equal(f.state.presenceQueries.length,0)
    f.advance()
    await scheduler.poll()
    assert.deepEqual(answers,[[true,false,false]])
    assert.deepEqual(refreshed,[true,true])
    assert.equal(f.state.presenceQueries.length,15)
    f.state.presenceBranch = false
    f.advance(10*60_000)
    await scheduler.poll()
    assert.deepEqual(answers[1],[false,false,false])
    assert.equal(f.state.presenceQueries.length,18)
    f.state.presenceBranch = true
    f.state.peerAt = Date.now()-31*60_000
    f.advance(20*60_000)
    await scheduler.poll()
    assert.deepEqual(answers[2],[false,false,false])
    assert.ok(f.state.presenceQueries.every(q=>q.startsWith('query=query(')))
    await scheduler.close()
  } finally { await f.clean() }
})

test('a failed presence detail read or a viewer mismatch holds remote refs for this pass',async()=>{
  const f = await fixture()
  try {
    f.state.local = Date.now()
    f.state.presenceBranch = true
    f.state.unreadablePresence = true
    let held = 0
    const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(_input,controls) {
      for (const branch of ['peer/topic','other']) {
        try { await controls!.branchInUse!(branch) } catch { held++ }
      }
      return counts
    }})
    await scheduler.poll()
    f.advance()
    await scheduler.poll()
    assert.equal(held,2)
    assert.equal(f.state.presenceQueries.length,3)
    f.state.unreadablePresence = false
    f.state.wrongViewer = true
    f.advance(10*60_000)
    await scheduler.poll()
    assert.equal(held,4)
    assert.equal(f.state.presenceQueries.length,4)
    f.state.wrongViewer = false
    f.advance(20*60_000)
    await scheduler.poll()
    assert.equal(held,4)
    assert.equal(f.state.presenceQueries.length,10)
    await scheduler.close()
  } finally { await f.clean() }
})

for (const change of ['close','emergency','persistedStop','hidden','baseline','permission'] as const)
  test('collector permission expires during an in-flight scan on '+change,async()=>{
    const f = await fixture()
    try {
      let stopped = false, actions = 0
      let entered!:()=>void, resume!:()=>void
      const collecting = new Promise<void>(r=>{ entered=r })
      const wait = new Promise<void>(r=>{ resume=r })
      const scheduler = createCollectionScheduler(f.api,{...f.options, async collect(_input,controls) {
        entered()
        await wait
        if (await controls?.isEnabled?.()) actions++
        return counts
      }})
      await scheduler.poll()
      f.advance()
      const pending = scheduler.poll(()=>stopped)
      await Promise.race([collecting, pending.then(()=>{ throw new Error('Collection did not start') }),
        delay(10_000,undefined,{ref:false}).then(()=>{ throw new Error('Collection start timed out') })])
      const duplicate = scheduler.poll()
      let closing:Promise<void>|undefined
      if (change==='close') closing=scheduler.close()
      if (change==='emergency') stopped=true
      if (change==='persistedStop') f.store.set(stopScope('p','example/repo'),true)
      if (change==='hidden') f.row.hidden=true
      if (change==='baseline') f.store.clear()
      if (change==='permission') f.orca.grantedCapabilities.pop()
      resume()
      await Promise.all([pending,duplicate,closing])
      assert.equal(actions,0)
      assert.equal(scheduler.lastResults().length,2)
      await scheduler.close()
      const reads=f.state.directoryReads
      f.advance()
      await scheduler.poll()
      assert.equal(f.state.directoryReads,reads)
    } finally { await f.clean() }
  })
