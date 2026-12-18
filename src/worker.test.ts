import {createHash} from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OperatorIntent, OperatorKind, Station, TaskRepository } from './protocol'
import * as workerModule from './worker'
import { githubOrigin, register } from './worker'
import { createSharedProjectReader } from './shared-project-directory'

test('the worker groups proven native runtime and paired checkouts and preserves both route IDs',async()=>{
  const path='/private/studio/atlas'
  const runtimeId='abcd1234-0000-4000-8000-000000000000'
  const repo={displayName:'Atlas',kind:'git',path}
  const shared=createSharedProjectReader(async args=>({ok:true,_meta:{runtimeId},result:args[0]==='environment' ?
    {environments:[{id:'north',name:'North',runtimeId}]} : args[0]==='status' ?
    {target:{kind:'environment',environment:'north'},runtime:{runtimeId,reachable:true}} : args[0]==='worktree' ?
    {hostScope:{hostIds:['local']},worktrees:[{hostId:'local',repoId:'repo',branch:'refs/heads/test'}]} : {repos:[
      {...repo,id:'repo'}, {...repo,id:'copy',displayName:'Copy'}, {...repo,id:'different',displayName:'Other',path:'/other/studio/atlas'},
      {...repo,id:'nested',displayName:'Nested',executionHostId:'ssh:north'}, {...repo,id:'folder',displayName:'Folder',kind:'folder'},
      {...repo,id:'visible',displayName:'Visible',path:'/private/hidden'}
    ]}}))
  const paired=new Map((await shared()).projects.map(p=>[p.name,p.id]))
  const base={name:'Atlas',kind:'git' as const,path}
  const native=[
    {...base,id:'native',hostId:'runtime:north'}, {...base,id:'native-alias',hostId:'runtime:north'},
    {...base,id:'ssh',hostId:'ssh:north'}, {...base,id:'another',hostId:'runtime:south'},
    {...base,id:'duplicate',name:'Repeated',hostId:'local',path:'/first/local'}, {...base,id:'duplicate',name:'Repeated',hostId:'runtime:north',path:'/distinct'},
    {...base,id:paired.get('Atlas')!,hostId:'local'}, {...base,id:'hidden',hidden:true,hostId:'runtime:north',path:'/private/hidden'}
  ]
  const host=mockHost({capabilities:['workspace:read','storage:own'],results:{
    'project.list':{projects:native,truncated:false}, 'workspace.list':{workspaces:[
      {id:'focused',name:'Atlas',kind:'worktree',hostId:'runtime:north',projectId:'native-alias',path,branch:null},
      {id:'ambiguous',name:'Atlas',kind:'worktree',hostId:'local',projectId:'duplicate',path,branch:null}
    ],truncated:false},'agents.list':{agents:[]}
  }})
  let missingPrimary=false
  let runtime:ReturnType<typeof register>
  const worker=await mountWorker({default(orca){
    runtime=register(orca,{sharedProjectReader:()=>async fresh=>{
      const directory=await shared(fresh)
      if (!missingPrimary) return directory
      return {projects:[{...directory.projects[0],pickerAliasOf:'absent'}],partial:true}
    }} as Parameters<typeof register>[1])
  },deactivate:()=>runtime.close()},{host})
  try {
    const view=await worker.request('dashboard.inventory')
    const groups=new Map(view.projects.map(p=>[p.id,p.pickerAliasOf ?? p.id]))
    assert.equal(view.directoryPartial,true)
    assert.equal(groups.has('duplicate'),false)
    const repeated=view.projects.filter(p=>p.name==='Repeated')
    assert.equal(repeated.length,2)
    assert.equal(new Set(repeated.map(p=>p.id)).size,2)
    assert.ok(repeated.every(p=>p.readOnly && p.working===null && !p.pickerAliasOf))
    assert.equal(groups.get('native-alias'),'native')
    assert.equal(groups.get(paired.get('Atlas')!),'native')
    assert.deepEqual(await worker.request('dashboard.sharedWorkspaces',{projectId:paired.get('Atlas')!}),{count:1,branches:['test']})
    assert.equal(await worker.request('dashboard.sharedWorkspaces',{projectId:'native'}),null)
    assert.equal(await worker.request('dashboard.sharedWorkspaces',{projectId:paired.get('Nested')!}),null)
    assert.equal(groups.get(paired.get('Copy')!),'native')
    assert.equal(groups.get('hidden'),paired.get('Visible'))
    for (const id of ['ssh','another',...['Other','Nested','Folder'].map(name=>paired.get(name)!)]) assert.equal(groups.get(id),id)
    assert.equal(await worker.request('dashboard.workspaceProject',{workspaceId:'focused'}),'native-alias')
    assert.equal(await worker.request('dashboard.workspaceProject',{workspaceId:'ambiguous'}),null)
    for (const id of ['duplicate',paired.get('Atlas')!,'native',...view.projects.filter(p=>p.readOnly).map(p=>p.id)]) {
      await assert.rejects(worker.request('dashboard.action',{type:'selectRepository',repositoryId:id}),/Unknown local Git repository/)
    }
    assert.ok(!JSON.stringify(view).includes('/private'))
    const cached=await shared()
    assert.ok(cached.projects.every(p=>p.pickerAliasOf!=='native'))

    const remoteFirst={...base,id:'reused',hostId:'ssh:first'}
    const laterLocal={...remoteFirst,hostId:'local'}
    host.respond('project.list',{projects:[remoteFirst,remoteFirst],truncated:false})
    host.respond('workspace.list',{workspaces:[],truncated:false})
    const first=await worker.request('dashboard.inventory')
    assert.deepEqual(first.projects.filter(p=>!p.sharedServer).map(p=>p.id),['reused'])
    host.respond('project.list',{projects:[remoteFirst,laterLocal],truncated:false})
    const conflict=await worker.request('dashboard.inventory')
    const localId=conflict.projects.find(p=>p.local)!.id
    assert.notEqual(localId,'reused')
    host.respond('project.list',{projects:[laterLocal],truncated:false})
    const survivor=(await worker.request('dashboard.inventory')).projects.find(p=>p.local)!
    assert.equal(survivor.id,localId)
    assert.equal(survivor.readOnly,true)
    await assert.rejects(worker.request('dashboard.action',{type:'selectRepository',repositoryId:'reused'}),/Unknown local Git repository/)
    missingPrimary=true
    const partial=await worker.request('dashboard.inventory')
    assert.equal(partial.projects.find(p=>p.sharedServer)?.pickerAliasOf,undefined)
  } finally { await worker.deactivate() }
})

test('accepts GitHub remote forms and rejects ambiguous origins', () => {
  for (const url of ['https://github.com/Example/Repo.git', 'git@github.com:Example/Repo', 'ssh://git@github.com/Example/Repo.git']) {
    assert.equal(githubOrigin(url), 'example/repo')
  }
  for (const url of ['https://github.com.evil.test/o/r', 'https://token@github.com/o/r', 'https://github.com/o/..', 'git@github.com:o/r?x', '/local/repo']) {
    assert.throws(() => githubOrigin(url))
  }
})

const scenarios = [
  { guardedQueue: false, mode: 'assisted' }, { guardedQueue: true, mode: 'automatic' },
  { guardedQueue: true, mode: 'assisted' }, { guardedQueue: true, mode: 'observe' }
] as const
for (const { guardedQueue, mode } of scenarios) test('runs ' + mode + ' with guarded queue ' + guardedQueue, async () => {
  const disabledPresence='presence.v2.'+createHash('sha256').update(JSON.stringify(['p','','consent'])).digest('hex')
  const host = mockHost({ storage:{[disabledPresence]:false}, capabilities: ['workspace:write', 'workspace:read', 'workspace:create', 'agent:read', 'agent:launch', 'terminal:send', 'storage:own'], results: { 'project.list': { projects: [
    { id: 'p', name: 'Local', kind: 'git', hostId: 'local', path: 'fake' },
    { id: 'other', name: 'Remote', kind: 'git', hostId: 'ssh:one', path: 'fake' }
  ], truncated: false }, 'workspace.list': { workspaces: [{ id: 'ws', kind: 'worktree', name: 'Task', path: 'fake', branch: 'branch', hostId: 'local', projectId: 'p' }], truncated: false }, 'workspace.open': { opened: true } } })
  let runtime!: ReturnType<typeof register>
  let origin = 'example/repo'
  const digest = 'c'.repeat(64)
  let issueBody = '## Outcome\n\nFix parsing'
  const previewIssue = async (repository:string,issueNumber:number,readyLabel:string) => ({
    repository, issueNumber, title:'Issue title', body:issueBody, digest, readyLabel, maintainer:'developer', alreadyDesignated:false
  })
  const samples: (Station | undefined)[] = []
  const calls: string[] = []
  let tracking = false
  let completed = false
  let inspections = 0
  let activityReads = 0
  let issueRevision=0
  let redirectDuringRead = false
  let unavailable = false
  let checks = ['tests']
  let installed = ['codex']
  let localName='Studio 2'
  const worker = await mountWorker({ default(orca) {
    runtime = register(orca, {
      sharedProjectReader:()=>async()=>({partial:true,projects:[{id:'paired:north:orchard',name:'Orchard',kind:'git',
        sharedServer:'North',local:false,hidden:false,partial:true,workspaces:null,working:null,waiting:null}]}),
      revealOperatorPanel:async ()=>{},
      hostNames: async()=>new Map([['local',localName]]),
      repositoryActivity: async repo=>{
        activityReads++
        if (redirectDuringRead) origin='wrong/checkout'
        return {repository:repo,base:'main',observedAt:Date.now(),partial:false,issues:[],pulls:[]}
      },
      presenceIdentity:async repo=>({account:'viewer-node',nodeId:'node-'+repo,visibility:'PRIVATE',writable:true,updated:String(issueRevision)}),
      mergedPage:async input=>{
        if (redirectDuringRead) origin='wrong/checkout'
        return {repository:input.repository,mergedPage:{total:39,after:null,viewerId:'viewer-node',repositoryId:'node-'+input.repository},pulls:[]}
      },
      issuePage:async input=>{
        if (redirectDuringRead) origin='wrong/checkout'
        return {repository:input.repository,issuePage:{total:94,after:null,viewerId:'V1',repositoryId:'R1'},issues:[]}
      },
      presence: async (_node,own) => { samples.push(own); return own ? [own] : [] },
      ledger: async () => ({ claims: [], partial: false }), cliAgents: async () => installed,
      sharedProgress: async () => ({partial:false,tasks:unavailable ? [{id:'3',issue:'#3',title:'Peer task',stage:'review',
        state:'REVIEWING',validation:'Peer observation',retries:0,dependencies:[],activity:[],actions:[]}] : []}),
      origin: async () => origin,
      prepare: previewIssue,
      designate: async (repo,n,label,expected) => {
        assert.equal(expected,digest)
        calls.push('designate')
        return {...await previewIssue(repo,n,label), alreadyDesignated:true}
      },
      identity: async repo => 'node-' + repo,
      createIssue: async (node, title, body) => {
        assert.deepEqual([node, title, body], ['node-example/repo','New task','Description'])
        calls.push('createIssue')
        return 14
      },
      policy: async () => ({ readyLabel: 'team:ready', requiredChecks:checks, preferredAgent:'codex', guardedQueue }),
      github: () => ({
        async inspect() {
          inspections++
          if (origin === 'another/repo') throw new Error('GitHub temporarily unavailable')
          return {
          repo: { nameWithOwner: origin, defaultBranchRef: { name: 'main' }, viewerPermission: 'WRITE',
            isArchived: false, hasIssuesEnabled: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false },
          viewer: 'developer', labels: { available: true, value: ['team:ready'] },
          protection: { available: true, value: true }, rules: { available: true, value: [{ type: 'merge_queue' }] },
          workflows: { available: true, value: [] }, instructions: { available: true, value: [] }
        } },
        async readyIssues(label) {
          if (unavailable) throw new Error('ready issue source unavailable')
          calls.push('issues')
          assert.equal(label, 'team:ready')
          return mode === 'observe' ? [] : [{ number: 1, title: issueRevision?'Updated issue':'Example issue', body: '', url: '', labels: [] }]
        }
      }),
      verify: async () => { calls.push('verify') },
      engine: () => ({
        retryMergedCleanup:async()=>{},
        start: async options => { assert.deepEqual(options, { autonomous: mode === 'automatic', supervised: mode === 'assisted' && guardedQueue }); calls.push('start') }, tick: async () => { calls.push('tick') },
        pause: async () => { calls.push('pause') }, stop: async () => { calls.push('stop') },
        action: async (number, action, head) => { if (action === 'approve') assert.equal(head, 'b'.repeat(40)); calls.push(action + number) },
        tasks: async options => {
          if (unavailable) { assert.deepEqual(options,{readOnly:true}); throw new Error('journal unavailable') }
          return tracking ? [{ id: '1', issue: '#1', title: 'Example issue', workspace: 'ws', state: 'Queued',
          stage: completed ? 'complete' : 'queue', validation: 'Verified', retries: 0, dependencies: [], activity: [], head: 'b'.repeat(40), actions: mode === 'assisted' && guardedQueue ? ['pause','approve'] : ['pause'] }] : [] }
      })
    })
  }, deactivate: () => runtime.close() }, { host })
  const panel = {panel:'autopilot'}
  async function openForm(kind:OperatorKind,repository:TaskRepository) {
    await worker.request('operator.selection',{binding:'selected',repository},panel)
    const index = worker.posts.length
    const command = worker.command('operator.'+kind)
    const delivered = async () => {
      for (let attempt=0; attempt<100; attempt++) {
        const post = worker.posts.slice(index).find(item=>item.event==='operator.open')
        if (post) {
          const intent = post.payload as OperatorIntent
          assert.equal(await worker.request('operator.accept',intent,panel),true)
          return intent
        }
        await new Promise(resolve=>setTimeout(resolve,1))
      }
      throw new Error('No operator form received')
    }
    const [,intent] = await Promise.all([command,delivered()])
    return intent
  }
  try {
    await assert.rejects(worker.request('dashboard.repositoryActivity',{projectId:'other'}),/visible local Git project/)
    origin='initial/repo'
    redirectDuringRead=true
    await assert.rejects(worker.request('dashboard.repositoryActivity',{projectId:'p'}),/origin changed/)
    origin='example/repo'
    redirectDuringRead=false
    const [first, second] = await Promise.all([1,2].map(()=>worker.request('dashboard.repositoryActivity',{projectId:'p'})))
    assert.equal(first.repository,origin)
    assert.deepEqual(second,first)
    assert.equal(activityReads,2)
    const requestedPage={projectId:'p',repository:origin,after:'next',viewerId:'V1',repositoryId:'R1'}
    assert.equal((await worker.request('dashboard.issuePage',requestedPage)).issuePage.total,94)
    await assert.rejects(worker.request('dashboard.issuePage',{...requestedPage,projectId:'other'}),/visible local Git project/)
    await assert.rejects(worker.request('dashboard.issuePage',{...requestedPage,repository:'wrong/repo'}),/origin changed/)
    await assert.rejects(worker.request('dashboard.issuePage',{...requestedPage,viewerId:'prior-viewer'}),/account or repository changed/)
    const mergedRequest={...requestedPage,viewerId:'viewer-node',repositoryId:'node-'+requestedPage.repository}
    assert.equal((await worker.request('dashboard.mergedPage',mergedRequest)).mergedPage.total,39)
    await assert.rejects(worker.request('dashboard.mergedPage',{...mergedRequest,viewerId:'former'}),/account or repository changed/)
    redirectDuringRead=true
    await assert.rejects(worker.request('dashboard.mergedPage',mergedRequest),/origin changed/)
    origin='example/repo'
    await assert.rejects(worker.request('dashboard.issuePage',requestedPage),/origin changed/)
    origin='example/repo'
    redirectDuringRead=false
    const passive = await worker.request('dashboard.overview')
    assert.deepEqual(passive.projects.map(row=>row.projectId),['p'])
    assert.equal(passive.projects[0].observationOnly,true)
    assert.equal(passive.projects[0].repositoryActivity?.repository,origin)
    assert.equal(passive.partial,false)
    assert.equal(activityReads,2)
    assert.equal(calls.length,0)
    await assert.rejects(worker.request('dashboard.tick'), /running scheduler/)
    const fresh = await worker.request('dashboard.get')
    assert.deepEqual(fresh.repositories, [{ id: 'p', name: 'Local' }])
    await worker.request('dashboard.action', { type: 'selectRepository', repositoryId: 'p' })
    await runtime.discoverySettled()
    assert.equal(calls.length, 0)
    await assert.rejects(worker.request('dashboard.action', { type: 'start' }))
    const setupTarget = (await worker.request('dashboard.get')).operatorRepository!
    const setupIntent = await openForm('finishOnboarding',setupTarget)
    assert.equal((await worker.request('operator.confirm',{intent:setupIntent},panel)).onboarded,true)
    await runtime.discoverySettled()
    const onboarded = await worker.request('dashboard.get')
    if (mode==='automatic') {
      assert.ok(onboarded.tasks.some(t=>t.title==='Example issue'))
      issueRevision++
      const updated=await worker.request('dashboard.get')
      assert.ok(updated.tasks.some(t=>t.title==='Updated issue'))
      assert.deepEqual(updated.issueRepository,onboarded.issueRepository)
    }
    if (mode === 'observe') {
      assert.equal(samples.filter(sample=>sample!==undefined).length,0)
      const inventory=await worker.request('dashboard.inventory')
      assert.deepEqual(inventory.projects.map(p=>p.name),['Local','Remote','Orchard'])
      assert.equal(inventory.directoryPartial,true)
      await assert.rejects(worker.request('dashboard.action',{type:'selectRepository',repositoryId:'paired:north:orchard'}),/Unknown local Git repository/)
      assert.equal(inventory.localStation?.name,localName)
      assert.ok(inventory.localStation!.at<=Date.now())
      const repository = onboarded.issueRepository!
      await runtime.poll()
      assert.ok(samples.length>0)
      assert.equal(samples.filter(sample=>sample!==undefined).length,0)
      const passiveReads=samples.length
      await assert.rejects(worker.request('dashboard.action',{type:'setPresence',repository:{...repository,nodeId:'changed'},enabled:true}))
      await worker.request('dashboard.action',{type:'setPresence',repository,enabled:true})
      await runtime.poll()
      await runtime.poll()
      assert.equal(samples.length,passiveReads+1)
      assert.equal(samples[passiveReads]?.assigned,0)
      assert.equal(samples[passiveReads]?.name,undefined)
      const station = samples[passiveReads]?.id
      assert.ok(station)
      await worker.request('dashboard.action',{type:'setPresence',repository,enabled:false})
      await runtime.poll()
      assert.equal(samples[passiveReads+1],undefined)
      await worker.request('dashboard.action',{type:'setPresence',repository,enabled:true})
      await runtime.poll()
      assert.equal(samples[passiveReads+2]?.id,station)
      assert.equal(samples[passiveReads+2]?.name,undefined)
      await assert.rejects(worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:'other'}))
      const enabled=await worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:localName})
      assert.equal(enabled.presence?.shareName,true)
      await runtime.poll()
      assert.equal(samples[passiveReads+3]?.name,localName)
      await worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:localName})
      localName='Changed'
      await runtime.poll()
      assert.equal(samples.length,passiveReads+4) // Repeating the same consent respects the heartbeat interval.
    }
    if (mode === 'observe') assert.deepEqual(onboarded.tasks, [])
    else assert.equal(onboarded.tasks[0].stage, 'queue')
    assert.deepEqual(onboarded.modes, guardedQueue ? ['observe', 'assisted', 'automatic'] : ['observe', 'assisted'])
    if (!guardedQueue) await assert.rejects(worker.request('dashboard.action', { type: 'setMode', mode: 'automatic' }))
    const manual = await worker.request('dashboard.action', { type: 'setMode', mode: 'observe' })
    assert.equal(manual.controls.includes('start'), true)
    const selection = { repository: manual.issueRepository!, issueNumber: 14 }
    const designateForm = () => openForm('designate',selection.repository)
    await assert.rejects(worker.request('dashboard.confirmReady',{...selection,digest},panel),/Reopen/)
    const wrongDigest = await designateForm()
    const preview = await worker.request('dashboard.previewIssue',selection,panel)
    assert.equal(preview.body,issueBody)
    assert.equal(calls.includes('designate'),false)
    await assert.rejects(worker.request('dashboard.confirmReady',{...selection,digest:'b'.repeat(64),intent:wrongDigest},panel),/Preview/)
    const wrongTarget = await designateForm()
    await worker.request('dashboard.previewIssue',selection,panel)
    await assert.rejects(worker.request('dashboard.confirmReady',{...selection,digest,intent:wrongTarget,repository:{...selection.repository,nodeId:'wrong'}},panel))
    issueBody = 'a'.repeat(4001)
    await assert.rejects(worker.request('dashboard.previewIssue',selection,panel),/CLI inspect/)
    issueBody = 'Full description'
    const approved = {...selection,digest,intent:await designateForm()}
    await worker.request('dashboard.previewIssue',selection,panel)
    assert.deepEqual(await worker.request('dashboard.confirmReady',approved,panel),{issueNumber:14})
    await assert.rejects(worker.request('dashboard.confirmReady',approved,panel))
    assert.equal(calls.filter(c=>c==='designate').length,1)
    await worker.request('dashboard.get')
    await runtime.discoverySettled()
    const create = { repository: manual.issueRepository!, title: ' New task ', body: 'Description' }
    const createForm = () => openForm('createIssue',create.repository)
    await assert.rejects(worker.request('dashboard.createIssue',create,panel),/Reopen/)
    await assert.rejects(worker.request('dashboard.createIssue', { ...create, intent:await createForm(), title: ' ' },panel),/title/)
    await assert.rejects(worker.request('dashboard.createIssue', { ...create, intent:await createForm(), repository: { ...create.repository, nodeId: 'stale' } },panel))
    assert.deepEqual(await worker.request('dashboard.createIssue', {...create,intent:await createForm()},panel), { number: 14 })
    assert.equal(calls.filter(c => c === 'createIssue').length, 1)
    await worker.request('dashboard.action', { type: 'setMode', mode })
    host.respond('project.list', {projects:['p','q'].map(id=>({id,name:id,kind:'git',hostId:'local',path:'fake'})),truncated:false})
    const oldTask = (await worker.request('dashboard.get')).tasks[0]?.id
    checks = []
    installed = []
    const other = await worker.request('dashboard.action', { type: 'selectRepository', repositoryId: 'q' })
    assert.equal(other.onboarded, false)
    assert.ok(!other.audit.some(line=>line.endsWith(' · selectRepository')))
    assert.equal(other.mode, 'assisted')
    await runtime.discoverySettled()
    await worker.request('dashboard.action', { type: 'finishOnboarding' })
    await runtime.discoverySettled()
    const unconfigured = await worker.request('dashboard.get')
    assert.equal(unconfigured.controls.includes('start'),false)
    assert.ok(unconfigured.readiness.some(item => item.label === 'Required CI checks' && !item.ready))
    assert.ok(unconfigured.readiness.some(item => item.label === 'Configured agents' && !item.ready))
    checks = ['tests']
    installed = ['codex']
    if (oldTask) {
      tracking = true
      await assert.rejects(worker.request('dashboard.action', { type:'task', taskId:oldTask, action:'pause' }))
      tracking = false
    }
    const restored = await worker.request('dashboard.action', { type: 'selectRepository', repositoryId: 'p' })
    assert.equal(restored.onboarded, true)
    assert.equal(restored.mode, mode)
    await runtime.discoverySettled()
    await Promise.all([
      worker.request('dashboard.action', { type: 'start' }),
      worker.request('dashboard.action', { type: 'pause' })
    ])
    await assert.rejects(worker.request('dashboard.action', {type:'selectRepository',repositoryId:'q'}), /Stop the current run/)
    await runtime.poll()
    assert.deepEqual(calls.filter(c => ['start','pause','tick'].includes(c)), ['start','pause'])
    const hidden = await openForm('start',selection.repository)
    host.respond('project.list', {projects:[{id:'p',name:'p',kind:'git',hostId:'local',path:'fake',hidden:true}],truncated:false})
    await assert.rejects(worker.request('operator.confirm',{intent:hidden},panel))
    assert.deepEqual(calls.filter(c=>c==='start'),['start'])
    host.respond('project.list', {projects:['p','q'].map(id=>({id,name:id,kind:'git',hostId:'local',path:'fake'})),truncated:false})
    const start = await openForm('start',selection.repository)
    await worker.request('operator.confirm',{intent:start},panel)
    await assert.rejects(worker.request('operator.confirm',{intent:start},panel),/Reopen/)
    tracking = true
    const active = await worker.request('dashboard.get')
    assert.equal(active.status, 'Running')
    assert.deepEqual(await worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: active.tasks[0].id }), { opened: true })
    await assert.rejects(worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: 'unknown' }))
    host.respond('workspace.list',{workspaces:['local','runtime:north'].map(hostId=>({
      id:'ws',kind:'worktree',name:'Task',path:'fake',branch:'branch',hostId,projectId:'p'
    })),truncated:false})
    await assert.rejects(worker.request('dashboard.openWorkspace',{repository:active.issueRepository!,taskId:active.tasks[0].id}),/unambiguously/)
    host.respond('workspace.list', { workspaces: [{ id: 'ws', kind: 'worktree', name: 'Task', path: 'fake', branch: 'branch', hostId: 'local', projectId: 'different' }], truncated: false })
    await assert.rejects(worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: active.tasks[0].id }))
    assert.equal(host.callsOf('workspace.open').length, 1)
    assert.equal(active.settingsEditable, false)
    assert.ok(active.tasks[0].actions.includes('pause'))
    await worker.request('dashboard.action', { type: 'task', taskId: active.tasks[0].id, action: 'pause' })
    assert.ok(calls.includes('pause1'))
    const approve = { type: 'task', taskId: active.tasks[0].id, action: 'approve', repository: active.issueRepository! } as const
    await assert.rejects(worker.request('dashboard.action', { ...approve, expectedHead: 'a'.repeat(40) }))
    if (mode === 'assisted' && guardedQueue) {
      await worker.request('dashboard.action', { ...approve, expectedHead: 'b'.repeat(40) })
      assert.ok(calls.includes('approve1'))
    }
    assert.equal(calls.filter(entry => entry === 'issues').length, 4+issueRevision)
    const storedBeforeOverview = JSON.stringify(host.data().storage)
    const overview = await worker.request('dashboard.overview')
    assert.equal(JSON.stringify(host.data().storage),storedBeforeOverview)
    const selectedRows = overview.projects.find(project=>project.projectId==='p')!
    assert.deepEqual(selectedRows.tasks[0].actions,[])
    assert.equal(selectedRows.tasks[0].workspace,'ws')
    assert.equal(calls.filter(entry=>entry==='tick').length,0)
    completed = true
    const synced = await worker.request('dashboard.tick')
    assert.equal(synced.status, 'Running')
    origin = 'another/repo'
    await runtime.poll()
    const changed = await worker.request('dashboard.get')
    assert.equal(changed.status, 'Blocked')
    assert.equal(changed.onboarded, false)
    await runtime.discoverySettled()
    const before = inspections
    const failed = await worker.request('dashboard.get')
    await worker.request('dashboard.get')
    assert.equal(inspections, before)
    assert.ok(failed.readiness.some(r => r.detail.includes('Next retry')))
    assert.equal(calls.filter(entry => entry === 'tick').length, 1)
    origin = 'example/repo'
    const stopped = await worker.request('dashboard.action', {type:'emergencyStop'})
    assert.equal(stopped.repositoryId, 'p')
    assert.equal(stopped.status, 'Stopped')
    assert.equal(calls.filter(c=>c==='stop').length, 1)
    unavailable=true
    const otherRestored = await worker.request('dashboard.action', {type:'selectRepository',repositoryId:'q'})
    assert.equal(otherRestored.status, 'Idle')
    assert.equal(otherRestored.totals,undefined)
    await runtime.discoverySettled()
    const partial=await worker.request('dashboard.get')
    assert.equal(partial.tasks[0].state,'REVIEWING')
    assert.ok(partial.readiness.some(item=>item.label==='Local tasks' && item.detail==='journal unavailable'))
    assert.ok(partial.readiness.some(item=>item.label==='Ready issues' && !item.ready))
    assert.equal(partial.controls.includes('start'),false)
    assert.equal(partial.totals,undefined)
    assert.equal(partial.resources,undefined)
    assert.deepEqual(worker.refusals, [])
  } finally { await worker.deactivate() }
})

test('migrates a running legacy profile once while retaining emergency stop ownership', async () => {
  const host = mockHost({storage:{'dashboard.v1':{project:'legacy',consent:'team/repo',revision:19,
    status:'Running',audit:['original audit']}}, results:{'project.list':{projects:[],truncated:false}}})
  const worker = await mountWorker(workerModule,{host})
  try {
    const [a,b] = await Promise.all([worker.request('dashboard.get'),worker.request('dashboard.get')])
    assert.equal(a.status,'Running')
    assert.equal(b.repositoryId,'legacy')
    assert.deepEqual(host.data().storage['dashboard.v1'],{schemaVersion:3,revision:19,selected:'legacy',
      profiles:[{project:'legacy',consent:'team/repo',status:'Running',audit:['original audit'],mode:'assisted'}]})
    await assert.rejects(worker.request('dashboard.action',{type:'selectRepository',repositoryId:'other'}),/Stop the current run/)
  } finally { await worker.deactivate() }
})

test('rejects unknown versions and inconsistent coordinator ownership without modifying storage', async () => {
  const base={project:'a',consent:'team/repo',mode:'assisted',status:'Running',maxConcurrency:3,audit:[]}
  for (const raw of [{schemaVersion:4,revision:1,selected:'a',profiles:[base]},
    {schemaVersion:2,revision:1,selected:'a',profiles:[base,{...base,project:'b',status:'Paused'}]}]) {
    const host=mockHost({storage:{'dashboard.v1':raw}})
    const worker=await mountWorker(workerModule,{host})
    try {
      await assert.rejects(worker.request('dashboard.get'))
      await assert.rejects(worker.request('dashboard.tick'))
      assert.deepEqual(host.data().storage['dashboard.v1'],raw)
    } finally { await worker.deactivate() }
  }
})

test('inventory inspection leaves a running v2 coordinator intact and its upgrade removes only the old slot setting',async()=>{
  const profile={project:'a',consent:'team/repo',mode:'assisted',status:'Running',maxConcurrency:17,audit:['started']}
  const before={schemaVersion:2,revision:41,selected:'a',profiles:[profile]}
  const host=mockHost({storage:{'dashboard.v1':before},results:{
    'project.list':{projects:[{id:'other',kind:'folder',hostId:'local',name:'Folder',path:'unused'}],truncated:false},
    'workspace.list':{workspaces:[],truncated:false}
  }})
  const worker=await mountWorker(workerModule,{host})
  try {
    const aggregate=await worker.request('dashboard.overview')
    assert.equal(aggregate.partial,true)
    assert.equal(aggregate.projects[0].sources.tasks,'unavailable')
    assert.deepEqual(host.data().storage['dashboard.v1'],before)
    const seen=await worker.request('dashboard.inventory')
    assert.equal(seen.projects[0].name,'Folder')
    assert.deepEqual(host.data().storage['dashboard.v1'],before)
    const state=await worker.request('dashboard.get')
    assert.equal(state.status,'Running')
    const {maxConcurrency,...retained}=profile
    assert.deepEqual(host.data().storage['dashboard.v1'],{...before,schemaVersion:3,profiles:[retained]})
  } finally { await worker.deactivate() }
})
