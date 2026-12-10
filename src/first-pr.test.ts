import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from './policy.ts'
import { register } from './worker.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import { readProjectInventory } from './project-inventory.ts'
import { firstPrCheckout, readFirstPrHeads } from './first-pr-source.ts'
import { FirstPrTracker } from './first-pr-tracker.ts'
import { applyFirstPrObservation, firstPrForecast, readFirstPrEpisodes, horizon, minute, type FirstPrEpisode } from './first-pr-episodes.ts'

const start=Date.parse('2026-12-09T12:00:00Z')
const repo='studio/example'
const repositoryId='repo1'
const viewerId='viewer1'
const ref={root:'a'.repeat(64), token:'b'.repeat(64), born:start-minute, oid:'c'.repeat(40)}
const episode=(branch:string, started:number):FirstPrEpisode=>({branch,ref:{...ref},repo,repositoryId,viewerId,
  started,localAt:started, confirmed:started+minute})

test('conditional first-PR forecasts account for zero-event exposure and may abstain after the early events',()=>{
  const target=episode('now',start)
  const history=Array.from({length:4},(_,i)=>{
    const peer=episode('done-'+i,start-24*60*minute)
    return {...peer,end:'opened' as const,outcome:{id:'pr'+i,at:peer.started+(i+2)*minute,state:'MERGED' as const}}
  })
  const censored=episode('idle',start-24*60*minute)
  censored.confirmed=censored.started+20*minute
  censored.end='censored'
  const rows=[...history,censored,target]
  const active=firstPrForecast(target,rows,start+minute)
  assert.deepEqual(active,{
    forecast:{branch:'now',observedAt:start+minute,eta:start+4*minute,samples:5},
    baselineEta:start+3.5*minute
  })
  assert.equal(firstPrForecast(target,rows,start+3*minute),undefined)
  const longSurvivors=Array.from({length:5},(_,i)=>({...censored,branch:'idle-'+i}))
  assert.equal(firstPrForecast(target,[...rows,...longSurvivors],start+minute),undefined)
  assert.equal(firstPrForecast(target,rows.map(row=>({...row,viewerId:'other'})),start+minute),undefined)
})

test('first-PR source batches exact heads and checks all states, repositories, completeness and alias errors',async()=>{
  const branch='feature'
  const opened=(id:string,state:string)=>({id,state,createdAt:new Date(start).toISOString(),headRefName:branch,
    repository:{id:repositoryId},headRepository:{id:repositoryId,nameWithOwner:repo},isCrossRepository:false})
  const nodes=[opened('closed','CLOSED'),opened('merged','MERGED'),opened('open','OPEN'),
    {...opened('fork','OPEN'),isCrossRepository:true,headRepository:{id:'fork'}}]
  const response=(head0:unknown, errors?:unknown)=>JSON.stringify({data:{viewer:{id:viewerId},repository:{
    id:repositoryId,nameWithOwner:repo,defaultBranchRef:{name:'main'},head0,head1:{totalCount:0,pageInfo:{hasNextPage:false},nodes:[]}
  }},...(errors ? {errors} : {})})
  const complete={nodes,totalCount:4,pageInfo:{hasNextPage:false}}
  const heads=await readFirstPrHeads(repo,[branch,'zero'],async args=>{
    assert.ok(args.some(a=>a.includes('states:[OPEN,CLOSED,MERGED],headRefName:"feature"')))
    return response(complete)
  })
  assert.deepEqual(heads.heads.get(branch)?.map(o=>o.state),['CLOSED','MERGED','OPEN'])
  assert.deepEqual(heads.heads.get('zero'),[])
  for (const partial of [{...complete,totalCount:5},{...complete,pageInfo:{hasNextPage:true}},
      {...complete,nodes:[...nodes.slice(0,3),{...nodes[3],repository:{id:'other'}}]}]) {
    const result=await readFirstPrHeads(repo,[branch,'zero'],async()=>response(partial))
    assert.equal(result.heads.has(branch),false)
    assert.deepEqual(result.heads.get('zero'),[])
  }
  const failed=await readFirstPrHeads(repo,[branch,'zero'],async()=>response(complete,[{path:['repository','head0','nodes']}]))
  assert.equal(failed.heads.has(branch),false)
  assert.deepEqual(failed.heads.get('zero'),[])
})

test('a PR already opened at entry never becomes a training event and a full cutoff retains zero follow-up',()=>{
  const old=episode('old',start)
  applyFirstPrObservation(old,[{id:'oldPR',state:'MERGED',at:start-minute},
    {id:'nextPR',state:'OPEN',at:start+minute}],start+2*minute,start+2*minute)
  assert.equal(old.end,'existing')
  assert.equal(old.outcome?.id,'oldPR')
  assert.equal(old.errorMs,undefined)

  const zero=episode('zero',start)
  applyFirstPrObservation(zero,[{id:'afterCutoff',state:'CLOSED',at:start+horizon+minute}],
    start+horizon+2*minute,start+horizon+2*minute)
  assert.equal(zero.end,'censored')
  assert.equal(zero.confirmed,start+horizon)
  assert.equal(zero.outcome,undefined)
})

test('a first-seen reused ref ignores a closed PR before birth and still considers an earlier open PR',()=>{
  const closed={id:'beforeBirth',state:'CLOSED' as const,at:ref.born-minute}
  const row=episode('reused',start)
  applyFirstPrObservation(row,[closed],start+minute,start+minute)
  assert.equal(row.end,undefined)
  assert.equal(row.confirmed,start+minute)
  const blocked=episode('openEarlier',start)
  applyFirstPrObservation(blocked,[closed,{...closed,id:'stillOpen',state:'OPEN'}],start+minute,start+minute)
  assert.equal(blocked.end,'existing')
  assert.equal(blocked.outcome?.id,'stillOpen')
})

test('inventory enrolls once, persists zero events, scores the prior issued point after restart, and separates a recreated ref',async()=>{
  const clock=Date.now
  let now=start, working=true, inaccessible=false, truncated=false
  let current={...ref}
  let heads=new Map<string,{id:string;state:'CLOSED';at:number}[]>()
  let requests=0
  const projects=[{id:'p',hostId:'local',kind:'git',name:'Studio',path:'project'}]
  const workspaces=['one','two'].map(id=>({id,projectId:'p',hostId:'local',kind:'worktree',path:id,name:id,branch:'refs/heads/feature'}))
  const orca={host:{call:async (method:string)=>method==='project.list' ? {projects,truncated:false} :
    method==='workspace.list' ? {workspaces,truncated} : {agents:[{state:working?'working':'waiting',agent:'codex',sessionId:'same'}]}
  }} as unknown as OrcaWorkerApi
  const getInventory=()=>readProjectInventory(orca,undefined,undefined,true)
  const copy=<T,>(value:T):T=>JSON.parse(JSON.stringify(value))
  let saved:FirstPrEpisode[]=Array.from({length:4},(_,i)=>{
    const peer=episode('prior-'+i,start-24*60*minute)
    return {...peer,end:'opened',outcome:{id:'prior'+i,at:peer.started+(i+3)*minute,state:'CLOSED'}}
  })
  const storage={get:async()=>copy(saved),save:async (_key:string,rows:FirstPrEpisode[])=>{saved=copy(rows)}}
  const lookup=async ()=>{
    requests++
    if (inaccessible) throw new Error('unavailable')
    return {repositoryId,viewerId,base:'main',heads}
  }
  const checkout:typeof firstPrCheckout=async()=>({repo,root:current.root,ref:async()=>current})
  const create=()=>new FirstPrTracker(storage,lookup,checkout,()=>now)
  Date.now=()=>now
  try {
    let tracker=create()
    const rows=()=>readFirstPrEpisodes(saved).filter(r=>r.branch==='feature')
    await tracker.observe(await getInventory())
    assert.equal(rows().length,1)
    assert.equal(rows()[0].started,start)
    assert.equal(rows()[0].confirmed,undefined)
    assert.equal(rows()[0].issued,undefined)

    // One complete zero-event result is usable for training even after the agent stops.
    current={...ref,oid:'d'.repeat(40)}
    heads=new Map([['feature',[]]])
    now+=minute
    await tracker.observe(await getInventory())
    assert.equal(rows()[0].confirmed,now)
    const issuance=rows()[0].issued!
    assert.equal(issuance.samples,4)
    assert.equal(rows()[0].baselineEta,start+4.5*minute)
    assert.deepEqual(tracker.forecasts(repo,repositoryId,viewerId,['p']),[{...issuance,projectId:'p',startedAt:start}])
    assert.deepEqual(await tracker.forecasts(repo,repositoryId,viewerId,['other']),[])
    assert.deepEqual(await tracker.forecasts(repo,repositoryId,'other',['p']),[])

    // A newly verified older episode changes the cohort for revisions.
    const late=episode('previously-unresolved',start-24*60*minute)
    saved.push({...late,end:'opened',outcome:{id:'latePeer',at:late.started+20*minute,state:'MERGED'}})
    now+=minute
    tracker=create()
    await tracker.observe(await getInventory())
    assert.equal(rows()[0].confirmed,now)
    assert.equal(rows()[0].issued?.eta,issuance.eta)
    assert.equal(rows()[0].latest?.samples,5)
    assert.equal(tracker.forecasts(repo,repositoryId,viewerId,['p'])[0]?.startedAt,start)
    assert.equal(rows()[0].baselineEta,start+4.5*minute)
    working=false
    const negative=now
    truncated=true
    now+=minute
    await tracker.observe(await getInventory())
    assert.equal(rows()[0].confirmed,negative)
    truncated=false
    inaccessible=true
    now+=minute
    await tracker.observe(await getInventory())
    assert.equal(rows()[0].confirmed,negative)

    // A missed poll can later establish the earliest opening from an all-state result.
    inaccessible=false
    now+=minute
    const openedAt=start+4*minute
    heads.set('feature',[{id:'later',state:'CLOSED',at:now},{id:'earliest',state:'CLOSED',at:openedAt}])
    await tracker.observe(await getInventory())
    assert.deepEqual(rows()[0].outcome,{id:'earliest',state:'CLOSED',at:openedAt})
    assert.equal(rows()[0].errorMs,Math.abs(issuance.eta-openedAt))

    working=true
    now+=minute
    current={...ref,token:'e'.repeat(64),born:now}
    await tracker.observe(await getInventory())
    assert.equal(rows().length,2)
    assert.equal(rows()[1].after,now)
    assert.equal(rows()[1].confirmed,now)
    const newNegative=now
    inaccessible=true
    now+=horizon+61*minute
    await tracker.observe(await getInventory())
    assert.equal(rows()[1].end,'censored')
    assert.equal(rows()[1].confirmed,newNegative)
    assert.ok(requests>=6)
  } finally {Date.now=clock}
})

test('a sleeping tracker makes one final bounded read per eligible episode and rejects a replacement during the read',async()=>{
  const clock=Date.now
  let now=start+horizon+120*minute
  Date.now=()=>now
  try {
    const projects=[{id:'p',hostId:'local',kind:'git',name:'Studio',path:'project'}]
    const orca={host:{call:async (method:string)=>method==='project.list' ? {projects,truncated:false} :
      {workspaces:[],truncated:false}}} as unknown as OrcaWorkerApi
    let saved=['opened','replaced','partial'].map(branch=>episode(branch,start))
    const proof=saved[0].confirmed
    const replacement={...ref,token:'f'.repeat(64)}
    let refChanged=false, queries=0
    const tracker=new FirstPrTracker({
      get:async()=>structuredClone(saved),
      save:async (_key,rows)=>{saved=structuredClone(rows)}
    },async (_repo,branches)=>{
      queries++
      assert.deepEqual(branches,['opened','replaced','partial'])
      refChanged=true
      const event={id:'duringSleep',at:start+2*minute,state:'MERGED' as const}
      return {repositoryId,viewerId,base:'main',heads:new Map([['opened',[event]],['replaced',[event]]])}
    },async()=>({repo,root:ref.root,ref:async branch=>refChanged && branch==='replaced' ? replacement : ref}),()=>now)
    await tracker.observe(await readProjectInventory(orca,undefined,undefined,true))
    assert.equal(saved[0].outcome?.id,'duringSleep')
    assert.deepEqual(saved.slice(1).map(r=>[r.end,r.confirmed,r.outcome]),[
      ['censored',proof,undefined],['censored',proof,undefined]
    ])
    now+=minute
    await tracker.observe(await readProjectInventory(orca,undefined,undefined,true))
    assert.equal(queries,1)
  } finally {Date.now=clock}
})

test('a held lookup coalesces newer inventories and prevents projection from the superseded scan',async()=>{
  let snapshots=0, storageReads=0
  const branches=['feature','discarded','latest']
  const projects=[{id:'p',hostId:'local',kind:'git',name:'Studio',path:'project'}]
  const orca={host:{call:async (method:string)=>method==='project.list' ? {projects,truncated:false} :
    method==='workspace.list' ? {workspaces:[{id:'w',projectId:'p',hostId:'local',kind:'worktree',path:'workspace',name:'Work',
      branch:branches[snapshots++]}],truncated:false} : {agents:[{state:'working',agent:'codex',sessionId:'agent'}]}}} as unknown as OrcaWorkerApi
  let saved:FirstPrEpisode[]=[]
  let release!:()=>void
  const hold=new Promise<void>(resolve=>{release=resolve})
  let entered!:()=>void
  const enteredLookup=new Promise<void>(resolve=>{entered=resolve})
  const requests:string[][]=[]
  const tracker=new FirstPrTracker({
    get:async()=>{storageReads++;return structuredClone(saved)},
    save:async (_key,rows)=>{saved=structuredClone(rows)}
  },async (_repo,names)=>{
    requests.push([...names])
    entered()
    await hold
    return {repositoryId,viewerId,base:'main',heads:new Map(names.map(name=>[name,[]]))}
  },async()=>({repo,root:ref.root,ref:async()=>ref}))
  try {
    void tracker.observe(await readProjectInventory(orca,undefined,undefined,true))
    await enteredLookup
    void tracker.observe(await readProjectInventory(orca,undefined,undefined,true))
    void tracker.observe(await readProjectInventory(orca,undefined,undefined,true))
    assert.equal(storageReads,1)
    assert.deepEqual(tracker.forecasts(repo,repositoryId,viewerId,['p']),[])
  } finally {release(); await tracker.settled()}
  assert.equal(storageReads,2)
  assert.deepEqual(requests,[['feature'],['latest']])
  assert.deepEqual(saved.map(r=>r.branch),['feature','latest'])
})

test('mounted worker exposes the learned first-PR point on the project and compact All paths',async()=>{
  const path=await mkdtemp(join(tmpdir(),'autopilot-first-pr-'))
  const git=(...args:string[])=>command('git',['-C',path,...args])
  try {
    await git('init','-b','main')
    await git('-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-m','init')
    await git('remote','add','origin','https://github.com/'+repo+'.git')
    const originalDate=process.env.GIT_COMMITTER_DATE
    try {
      process.env.GIT_COMMITTER_DATE=new Date(Math.floor(Date.now()/1000)*1000).toISOString()
      const branch=(...args:string[])=>git('-c','user.name=Test','-c','user.email=test@example.com','branch',...args)
      await branch('reused')
      const root=await firstPrCheckout(path)
      const original=await root?.ref('reused')
      assert.ok(original)
      const reflog=join(path,'.git','logs','refs','heads','reused')
      const line=await readFile(reflog,'utf8')
      await branch('-D','reused')
      await branch('reused')
      const recreated=await root?.ref('reused')
      assert.equal(await readFile(reflog,'utf8'),line)
      assert.equal(recreated?.born,original?.born)
      assert.equal(recreated?.oid,original?.oid)
      assert.notEqual(recreated?.token,original?.token)
    } finally {
      if (originalDate===undefined) delete process.env.GIT_COMMITTER_DATE
      else process.env.GIT_COMMITTER_DATE=originalDate
    }
    await git('checkout','-b','feature')
    const root=await firstPrCheckout(path,'feature')
    const generation=await root?.ref('feature')
    assert.ok(generation)
    await git('-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-m','ordinary change')
    const committed=await root?.ref('feature')
    assert.equal(committed?.token,generation!.token)
    assert.ok(committed?.oid!==generation!.oid)

    const now=Date.now()
    const rows:FirstPrEpisode[]=Array.from({length:4},(_,i)=>{
      const prior=episode('prior-'+i,now-24*60*minute)
      return {...prior,end:'opened',outcome:{id:'pr'+i,at:prior.started+(i+30)*minute,state:'MERGED'}}
    })
    const project={id:'p',name:'Example',path,hostId:'local',kind:'git' as const,hidden:false}
    const unused=()=>{throw new Error('Unexpected mutation')}
    const host=mockHost({capabilities:['workspace:read','agent:read','storage:own'],
      storage:{'first-pr.episodes.v1':rows},results:{
        'project.list':{projects:[project],truncated:false},
        'workspace.list':{workspaces:[{id:'w',name:'Feature',path,kind:'worktree',projectId:'p',hostId:'local',branch:'refs/heads/feature'}],truncated:false},
        'agents.list':{agents:[{state:'working',agent:'codex',terminalId:'term',title:null,stateStartedAt:now}]}
      }})
    let runtime!:ReturnType<typeof register>
    let release!:()=>void
    const hold=new Promise<void>(resolve=>{release=resolve})
    const worker=await mountWorker({default(orca){ runtime=register(orca,{
      async origin(){return repo},
      async observationIdentity(){return {nodeId:repositoryId,account:viewerId,visibility:'PRIVATE',writable:true}},
      async firstPrHeads(_repo,branches){
        assert.deepEqual(branches,['feature'])
        await hold
        return {repositoryId,viewerId,base:'main',heads:new Map([['feature',[]]])}
      },
      async repositoryActivity(){return {repository:repo,base:'main',observedAt:Date.now(),partial:false,issues:[],pulls:[]}},
      github:unused,policy:unused,ledger:unused,cliAgents:async()=>[],identity:unused,
      prepare:unused,designate:unused,createIssue:unused,verify:unused,engine:unused
    })},deactivate(){return runtime.close()}},{host})
    try {
      const before=await worker.request('dashboard.repositoryActivity',{projectId:'p'})
      assert.equal(before.firstPrForecasts,undefined)
      assert.equal((await worker.request('dashboard.inventory'))?.nativeSessions?.[0]?.branch,'feature')
      release()
      await runtime.discoverySettled()
      const observed=await worker.request('dashboard.repositoryActivity',{projectId:'p'})
      assert.equal(observed.firstPrForecasts?.[0]?.branch,'feature')
      assert.equal(observed.firstPrForecasts?.[0]?.samples,4)
      assert.equal(observed.firstPrForecasts?.[0]?.projectId,'p')
      assert.ok((observed.firstPrForecasts?.[0]?.startedAt ?? 0)>=now)
      const all=await worker.request('dashboard.overview')
      assert.deepEqual(all.projects.find(p=>p.projectId==='p')?.repositoryActivity?.firstPrForecasts,observed.firstPrForecasts)
    } finally {release(); await worker.deactivate()}
  } finally {await rm(path,{recursive:true,force:true})}
})
