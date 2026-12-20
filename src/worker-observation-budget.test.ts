import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as workerModule from './worker'
import { GitHub } from './github'
import { readTeamProgress } from './team-progress'
import { readLedger } from './worker-observability'
import { readRepositoryActivity } from './repository-activity'
import { syncPresence } from './presence'
import { ObservationBudget, passiveGitHubFailure, beforePassiveGitHubCommand } from './observation-budget'
import { readConfig } from './config'
import type { JsonValue } from 'orca/worker'

const sha='a'.repeat(40)
const projects=Array.from({length:8},(_,i)=>({id:'p'+i,path:'team/p'+i,name:'P'+i,kind:'git',hostId:'local'}))
const empty={nodes:[],pageInfo:{hasNextPage:false}}
async function desktop(viewer:string, linkedBranch=false) {
  const requests:string[]=[]
  let account=viewer,denied=false,limited=false
  let issueTitle=''
  let repositoryId='Rp0',permission='WRITE',visibility='PRIVATE',baseHead=sha,updatedAt='2026-12-01T00:00:00Z'
  let stationHead:string|null=null,mergedPull=false,openPull=false,checkState='PENDING'
  let hold:Promise<void>|undefined
  let started:(()=>void)|undefined
  const gh=async (args:string[])=>{
    const query=args.find(a=>a.startsWith('query=')) ?? ''
    const name=args.find(a=>a.startsWith('name='))?.slice(5)
    const api=args[3]
    const repo=name ? 'team/'+name : args[0]==='repo' ? args[2].slice(11) : api.split('/').slice(1,3).join('/')
    const id=repo==='team/p0' ? repositoryId : 'R'+repo.split('/')[1]
    requests.push(query.includes('ObservationIdentity') ? 'identity:'+repo : query.includes('query RepositoryActivity') ? 'activity:'+repo : query || api)
    // Resolve after a microtask like the subprocess runner; permit overlapping panel requests.
    await Promise.resolve()
    if (limited) throw new Error('gh operation failed (rate limit).')
    if (denied) throw new Error('GitHub account or repository access unavailable.')
    if (args[0]==='repo') return JSON.stringify({nameWithOwner:repo,defaultBranchRef:{name:'main'},viewerPermission:'WRITE',hasIssuesEnabled:true})
    if (api==='user') return JSON.stringify({login:account})
    if (query) {
      const repository={id,nameWithOwner:repo,visibility,isArchived:false,viewerPermission:permission,defaultBranchRef:{name:'main',target:{oid:baseHead}},
        updatedAt,issues:{totalCount:0,nodes:[]},pullRequests:{totalCount:Number(openPull || mergedPull),nodes:[]},
        open:{totalCount:Number(openPull)},merged:{totalCount:Number(mergedPull),nodes:mergedPull?[{number:12,mergedAt:'2026-12-01T00:00:00Z'}]:[]},
        coordination:null,stations:stationHead ? {target:{oid:stationHead}} : null,ref:null}
      if (query.includes('query RepositoryActivity')) {
        const viewerId=account
        const pull={number:12,title:'Build',updatedAt:'2026-12-01T00:00:00Z',author:{login:'alice'},headRefOid:sha,
          baseRefName:'main',isDraft:false,mergedAt:null,reviewDecision:'APPROVED',latestReviews:empty,latestOpinionatedReviews:empty,
          files:empty,closingIssuesReferences:empty,commits:{nodes:[{commit:{oid:sha,statusCheckRollup:{state:checkState,
            contexts:{...empty,totalCount:1,nodes:[{__typename:'StatusContext',state:checkState}]}}}}]}}
        const reply=JSON.stringify({data:{viewer:{id:viewerId},repository:{...repository,
          ...(linkedBranch && query.includes('forecastIssue101:') && {forecastIssue101:{number:101,
            createdAt:'2026-11-01T00:00:00Z',state:mergedPull?'CLOSED':'OPEN',stateReason:mergedPull?'COMPLETED':null,
            closedAt:mergedPull?new Date().toISOString():null,closedByPullRequestsReferences:{totalCount:0},
            issueDependenciesSummary:{blockedBy:0}},forecastHead0:{totalCount:Number(openPull)}}),
          issues:{...empty,totalCount:Number(!!issueTitle),edges:issueTitle?[{cursor:'i1'}]:[],nodes:issueTitle?[{
            number:1,title:issueTitle,updatedAt,labels:empty,assignees:empty,issueDependenciesSummary:{blockedBy:0},
            subIssuesSummary:{completed:0,total:0}}]:[]},closedIssues:empty,closedPulls:empty,open:{...empty,totalCount:Number(openPull),nodes:openPull ? [pull] : []},
          merged:{...empty,totalCount:Number(mergedPull),edges:mergedPull?[{cursor:'m12'}]:[],nodes:mergedPull?[{...pull,mergedAt:'2026-12-01T00:00:00Z'}]:[]}}}})
        if (repo==='team/p0' && hold) {
          const gate=hold
          hold=undefined
          started?.()
          await gate
        }
        return reply
      }
      if (query.includes('node(id:$repo)')) return JSON.stringify({data:{viewer:{id:account},node:{id:args.find(a=>a.startsWith('repo='))!.slice(5),defaultBranchRef:{name:'main'},ref:null}}})
      return JSON.stringify({data:{viewer:{id:account},repository}})
    }
    if (api.includes('/actions/workflows')) return '[{"workflows":[]}]'
    if (api.includes('/git/commits/')) return JSON.stringify({sha,tree:{sha}})
    if (api.includes('/git/trees/')) return JSON.stringify({sha,truncated:false,tree:[]})
    if (api.includes('/commits/')) return JSON.stringify({sha})
    if (api.includes('/branches/main') && !api.includes('/rules/')) return '{"protected":true}'
    if (api.includes('/labels?')) return '[[{"name":"ai:ready"}]]'
    if (api.includes('/issues?')) return '[[]]'
    if (api.endsWith('/contents/') || api.includes('/rules/')) return '[]'
    throw new Error('Unexpected mock request '+api)
  }
  const host=mockHost({capabilities:['storage:own','workspace:read',...(linkedBranch ? ['agent:read' as const] : [])],results:{'project.list':{projects,truncated:false},
    ...(linkedBranch && {'workspace.list':{workspaces:[{id:'w',name:'Work',path:'local',kind:'worktree',projectId:'p0',hostId:'local',branch:'refs/heads/feature'}],truncated:false},
      'agents.list':{agents:[{state:'working',agent:'codex',terminalId:'term',title:null,stateStartedAt:1}]}})},
    storage:{'dashboard.v1':{schemaVersion:3,revision:1,selected:'p0',profiles:projects.map(p=>({
      project:p.id,consent:p.path,status:'Idle',mode:'assisted',audit:[]
    }))} as JsonValue}})
  const unused=()=>{throw new Error('Unexpected mutation or execution')}
  let runtime!:ReturnType<typeof workerModule.register>
  const worker=await mountWorker({default(orca){runtime=workerModule.register(orca,{
    origin:async path=>path,observationIdentity:repo=>workerModule.readObservationIdentity(repo,gh),
    ...(linkedBranch && {readLinks:async()=>()=>({repository:'team/p0',number:101})}),
    repositoryActivity:(repo,tracking)=>readRepositoryActivity(repo,gh,tracking),
    github:repo=>new GitHub(repo,gh),
    async policy(repo,base) {
      const read=async <T>(r:string,path:string):Promise<T>=>JSON.parse(await gh(['api','--hostname','github.com','repos/'+r+'/'+path]))
      const {sha}=await read<{sha:string}>(repo,'commits/'+base)
      const policy=await readConfig(repo,sha,read)
      return {...policy,preferredAgent:policy.agent,guardedQueue:!!policy.guardedQueue}
    },
    ledger:repo=>readLedger(repo,gh),sharedProgress:repo=>readTeamProgress(repo,gh),
    presenceIdentity:async repo=>{
      const reply=JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query=query($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner}}',
        '-f','owner=team','-f','name='+repo.split('/')[1]]))
      return {account:reply.data.viewer.id,nodeId:reply.data.repository.id,writable:true,visibility:'PRIVATE'}
    },
    presence:(id,own,viewerId)=>syncPresence(gh,id,own,viewerId),cliAgents:async()=>['codex'],
    identity:async repo=>{requests.push('repository:'+repo);return 'R'+repo.split('/')[1]},
    engine:()=>({tasks:async()=>[],action:unused,start:unused,tick:unused,retryMergedCleanup:unused,pause:unused,stop:unused}),
    createIssue:unused,prepare:unused,designate:unused,verify:unused
  })},deactivate:()=>runtime.close()},{host})
  return {worker,runtime,requests,account:(id:string)=>{account=id},deny:(value:boolean)=>{denied=value},
    issue:(title:string)=>{issueTitle=title},
    replace:()=>{repositoryId='Rreplacement'},downgrade:()=>{permission='READ'},makePublic:()=>{visibility='PUBLIC'},
    advanceBase:()=>{baseHead='b'.repeat(40)},update:()=>{updatedAt='2026-12-02T00:00:00Z'},
    presenceHead:(value:string|null)=>{stationHead=value},activity:(state:string)=>{openPull=true;checkState=state},
    merge:()=>{openPull=false;mergedPull=true},limit:(value:boolean)=>{limited=value},hold:(value:Promise<void>,onStart:()=>void)=>{hold=value;started=onStart}}
}

test('worker binds a pre-PR estimate to the active project and reconciles it after merge',async()=>{
  const desktopView=await desktop('viewer',true)
  const {worker}=desktopView
  try {
    const first=await worker.request('dashboard.repositoryActivity',{projectId:'p0'})
    assert.equal(first.prePrPredictions?.[0].branch,'feature')
    assert.equal(first.prePrAccuracy?.pending,1)
    const all=await worker.request('dashboard.overview')
    assert.deepEqual(all.projects.find(p=>p.projectId==='p0')?.repositoryActivity?.prePrPredictions,first.prePrPredictions)
    assert.equal(all.projects.find(p=>p.projectId==='p1')?.repositoryActivity?.prePrPredictions,undefined)
    desktopView.activity('SUCCESS')
    const pr=await worker.request('dashboard.repositoryActivity',{projectId:'p0',refresh:true})
    assert.equal(pr.prePrPredictions,undefined)
    assert.equal(pr.prePrAccuracy?.pending,1)
    desktopView.merge()
    const final=await worker.request('dashboard.repositoryActivity',{projectId:'p0',refresh:true})
    assert.equal(final.prePrAccuracy?.latest?.eta,first.prePrPredictions?.[0].eta)
    assert.equal(final.prePrAccuracy?.completed,1)
  } finally {await worker.deactivate()}
})

test('eight managed projects share passive source reads within each developer worker',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const machines=await Promise.all(['developerA','developerB'].map(viewer=>desktop(viewer)))
  try {
    for (const {worker,runtime,requests} of machines) {
      const activity=()=>worker.request('dashboard.repositoryActivity',{projectId:'p0'})
      const all=()=>worker.request('dashboard.overview')
      const round=async ()=>{
        const before=requests.length
        const [a,b,report,second]=await Promise.all([activity(),activity(),all(),all(),worker.request('dashboard.get')])
        await runtime.discoverySettled()
        assert.deepEqual(a,b)
        assert.deepEqual(report,second)
        assert.equal(report.projects.length,8)
        assert.equal(report.partial,false)
        return requests.length-before
      }
      const counts=[await round()]
      now+=30_000
      counts.push(await round())
      now+=30_000
      counts.push(await round())
      console.log('Eight-project duplicate-panel gh requests (cold, +30s, +60s)',counts)
      // Baseline 857c494 used 135, 120 and 122 calls per developer for the same rounds.
      assert.ok(counts[0]<=120 && counts[1]<=19 && counts[2]<=19)
      assert.equal(requests.filter(s=>s.startsWith('activity:')).length,8)
      const before=requests.length
      const scoped=await worker.request('dashboard.overview',{projectId:'p7',refresh:true})
      assert.deepEqual(scoped.projects.map(p=>p.projectId),['p7'])
      assert.ok(requests.slice(before).every(s=>!s.startsWith('activity:') && !s.endsWith('/p0')))
      await activity()
      await worker.request('dashboard.repositoryActivity',{projectId:'p0',refresh:true})
      assert.equal(requests.filter(s=>s==='activity:team/p0').length,2)
    }
  } finally {Date.now=clock;await Promise.all(machines.map(m=>m.worker.deactivate()))}
})

test('a late activity read cannot cross an account change, revocation or rate-limit cooldown',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const m=await desktop('first')
  try {
    const read=(refresh=false)=>m.worker.request('dashboard.repositoryActivity',{projectId:'p0',refresh})
    let release!:()=>void
    const start=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
    const old=read()
    await start
    m.account('second')
    const current=read()
    assert.equal((await current).issuePage?.viewerId,'second')
    release()
    await assert.rejects(old,/changed/)
    m.deny(true)
    await assert.rejects(read())
    m.deny(false)
    assert.equal((await read(true)).issuePage?.viewerId,'second')
    m.limit(true)
    await assert.rejects(read(true),/rate limit/)
    const count=m.requests.length
    m.limit(false)
    await assert.rejects(read(true),/rate limit/)
    assert.equal(m.requests.length,count)
    now+=5*60_000
    assert.equal((await read(true)).issuePage?.viewerId,'second')
  } finally {Date.now=clock;await m.worker.deactivate()}
})

test('a pipeline read survives repository activity and the next read picks up the new revision',async()=>{
  for (const change of ['update','advanceBase','merge'] as const) {
    const m=await desktop('developer')
    m.activity('SUCCESS')
    try {
      let release!:()=>void
      const started=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
      const first=m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
      await started
      m[change]()
      release()
      assert.equal((await first).openPullTotal,1,change)
      const next=await m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
      assert.equal(next.openPullTotal,change==='merge' ? 0 : 1)
      assert.equal(m.requests.filter(s=>s==='activity:team/p0').length,2)
    } finally {await m.worker.deactivate()}
  }
})

test('All retains a verified repository when a merge lands during the scan',async()=>{
  const m=await desktop('developer')
  m.activity('SUCCESS')
  try {
    let release!:()=>void
    const started=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
    const pending=m.worker.request('dashboard.overview')
    await started
    m.merge()
    release()
    const row=(await pending).projects.find(p=>p.projectId==='p0')
    assert.equal(row?.repository,'team/p0')
    assert.equal(row?.repositoryActivity?.openPullTotal,1)
    assert.equal((await m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})).mergedPullTotal,1)
  } finally {await m.worker.deactivate()}
})

test('switching the coordinator to a project while its pipeline loads preserves its verified read',async()=>{
  const m=await desktop('developer')
  const select=(repositoryId:string)=>m.worker.request('dashboard.action',{type:'selectRepository',repositoryId})
  let release!:()=>void
  try {
    await select('p1')
    const started=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
    const pending=m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
    await started
    await select('p0')
    release()
    assert.equal((await pending).repository,'team/p0')
    await m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
    assert.equal(m.requests.filter(s=>s==='activity:team/p0').length,2)
  } finally {release?.();await m.worker.deactivate()}
})

test('in-flight pipeline rows cannot cross a replacement repository or a change in access',async()=>{
  for (const change of ['replace','downgrade','makePublic'] as const) {
    const m=await desktop('developer')
    try {
      let release!:()=>void
      const started=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
      const first=m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
      await started
      m[change]()
      release()
      await assert.rejects(first,/changed/)
      const fresh=await m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
      assert.equal(fresh.issuePage?.repositoryId,change==='replace' ? 'Rreplacement' : 'Rp0')
    } finally {await m.worker.deactivate()}
  }
})

test('manual refresh replaces an in-flight issue snapshot even at the same revision',async()=>{
  const m=await desktop('developer')
  const read=(refresh=false)=>m.worker.request('dashboard.repositoryActivity',{projectId:'p0',refresh})
  let release!:()=>void
  try {
    const captured=new Promise<void>(resolve=>m.hold(new Promise<void>(r=>{release=r}),resolve))
    m.issue('Before')
    const first=read()
    await captured
    m.issue('After')
    const refreshed=read(true)
    // Drain the mock host's microtasks while the first response is held.
    await new Promise(resolve=>setTimeout(resolve,0))
    release()
    assert.equal((await first).issues[0].title,'Before')
    assert.equal((await refreshed).issues[0].title,'After')
    assert.equal((await read()).issues[0].title,'After')
    assert.equal(m.requests.filter(s=>s==='activity:team/p0').length,2)
  } finally {release();await m.worker.deactivate()}
})

test('issue-only activity refreshes within a minute, isolates projects and honors explicit refresh',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const m=await desktop('developer')
  const read=(projectId='p0',refresh=false)=>m.worker.request('dashboard.repositoryActivity',{projectId,refresh})
  try {
    m.issue('First')
    assert.equal((await read()).issues[0].title,'First')
    m.issue('Second')
    assert.equal((await read('p1')).repository,'team/p1')
    assert.equal((await read()).issues[0].title,'First')
    now+=60_000
    assert.equal((await read()).issues[0].title,'Second')
    m.issue('Third')
    assert.equal((await read('p0',true)).issues[0].title,'Third')
  } finally {Date.now=clock;await m.worker.deactivate()}
})

test('active PR checks refresh within one minute even when the repository revisions do not change',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const m=await desktop('developer')
  const read=()=>m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
  try {
    m.activity('PENDING')
    assert.equal((await read()).pulls[0].checks,'PENDING')
    m.activity('SUCCESS')
    now+=59_999
    assert.equal((await read()).pulls[0].checks,'PENDING')
    now++
    assert.equal((await read()).pulls[0].checks,'SUCCESS')
    assert.equal(m.requests.filter(s=>s==='activity:team/p0').length,2)
    const overview=()=>m.worker.request('dashboard.overview',{projectId:'p0'})
    const presenceReads=()=>m.requests.filter(s=>s.includes('node(id:$repo)')).length
    m.presenceHead(sha)
    await overview()
    assert.equal(presenceReads(),1)
    await overview()
    assert.equal(presenceReads(),1)
    m.presenceHead('b'.repeat(40))
    await overview()
    assert.equal(presenceReads(),2)
  } finally {Date.now=clock;await m.worker.deactivate()}
})

test('a caught gh throttle honors the advertised reset without affecting an active command',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  try {
    const budget=new ObservationBudget()
    await assert.rejects(budget.run(async ()=>{
      passiveGitHubFailure(new Error('gh operation failed (rate limit).'),{stderr:'Retry-After: 600'})
      return []
    }),/rate limit/)
    beforePassiveGitHubCommand()
    now+=599_999
    await assert.rejects(budget.run(async()=>true),/rate limit/)
    now++
    assert.equal(await budget.run(async()=>true),true)
  } finally {Date.now=clock}
})

test('an open PR merging invalidates the first window with identical all-PR count and latest update',async()=>{
  const m=await desktop('developer')
  const read=()=>m.worker.request('dashboard.repositoryActivity',{projectId:'p0'})
  try {
    m.activity('SUCCESS')
    const first=await read()
    assert.deepEqual([first.openPullTotal,first.mergedPullTotal],[1,0])
    m.merge()
    const next=await read()
    assert.deepEqual([next.openPullTotal,next.mergedPullTotal,next.pulls[0].merged],[0,1,true])
    assert.equal(m.requests.filter(s=>s==='activity:team/p0').length,2)
  } finally { await m.worker.deactivate() }
})
