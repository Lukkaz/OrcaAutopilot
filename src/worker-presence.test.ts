import { createHash } from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { Station } from './protocol'
import { register } from './worker'

type Board=Map<string,Station[]>
const stationName='Studio 2'
const installation='aa967513-e2e5-4000-b106-b106a41c0bab'

type InventoryFixture = {projects?:string[]; access?:Record<string,{visibility:string; writable:boolean}>; extraBranches?:string[]; singleAgent?:'working'|'waiting'|'blocked'|'done'; issues?:Record<string,number>}

async function desktop(board:Board,storage:Record<string,JsonValue>={},inventory:InventoryFixture={}) {
  const host=mockHost({capabilities:['workspace:read','agent:read','storage:own'],storage,results:{
    'project.list':{projects:(inventory.projects ?? ['a','b']).map(id=>({id,path:id,name:id,hostId:'local',kind:'git'})),truncated:false},
    'workspace.list':{workspaces:[
      {id:'a-local',projectId:'a',branch:'refs/heads/feature/a',hostId:'local'},
      {id:'a-remote',projectId:'a',branch:'feature/remote',hostId:'ssh:studio'},
      {id:'b-local',projectId:'b',branch:'feature/b',hostId:'local'},
      ...(inventory.extraBranches ?? []).map((branch,i)=>({id:'extra-'+i,projectId:'a',branch,hostId:'local'}))
    ].map(w=>({...w,kind:'worktree',path:'private',name:'worktree'})),truncated:false},
    'agents.list':{agents:(inventory.singleAgent ? [{terminalId:'one',agent:'codex',state:inventory.singleAgent}] : [
      {terminalId:'one',state:'working',agent:'codex'},
      {terminalId:'two',state:'working',agent:'codex'},
      {terminalId:'three',state:'waiting',agent:'claude'},
      {terminalId:'four',state:'done',agent:'gemini'}
    ]).map(agent=>({...agent,title:null,stateStartedAt:1}))}
  }})
  const origins:Record<string,string>={a:'team/a',b:'team/b'}
  const identityReads:string[]=[]
  let account='viewer'
  let nodePrefix='node-'
  let name=stationName
  let refuseWrites=false
  let nextRead:(()=>Promise<void>)|undefined
  const calls:{node:string;own?:Station;account?:string}[]=[]
  let runtime!:ReturnType<typeof register>
  const unused=()=>{throw new Error('Unavailable scheduler configuration')}
  const worker=await mountWorker({default(orca){
    runtime=register(orca,{
      origin:async path=>origins[path],localName:async()=>name,
      readLinks:async()=>workspace=>{
        const number=inventory.issues?.[workspace.id]
        if (number) return {repository:'team/a',number}
      },
      presenceIdentity:async repo=>{
        identityReads.push(repo)
        return {account,nodeId:nodePrefix+repo,...(inventory.access?.[repo] ?? {visibility:repo==='team/a' ? 'PRIVATE' : 'PUBLIC',writable:true})}
      },
      presence:async (node,own,viewer)=>{
        calls.push({node,own,account:viewer})
        assert.equal(viewer,account)
        if (!own && nextRead) {
          const wait=nextRead
          nextRead=undefined
          await wait()
        }
        if (own) {
          if (refuseWrites) throw new Error('Backpressure')
          board.set(node,[own])
        }
        return board.get(node) ?? []
      },
      identity:unused,engine:unused,policy:unused,github:unused,cliAgents:unused,prepare:unused,designate:unused,
      ledger:unused,createIssue:unused,verify:unused
    })
  },deactivate:()=>runtime.close()},{host})
  async function select(id:string) {
    await worker.request('dashboard.action',{type:'selectRepository',repositoryId:id})
    await runtime.discoverySettled()
    return worker.request('dashboard.get')
  }
  return {worker,host,runtime,select,origins,calls,identityReads,holdRead:(wait:()=>Promise<void>)=>{nextRead=wait},storage:()=>host.data().storage as Record<string,JsonValue>,setAccount:(v:string)=>{account=v},setName:(v:string)=>{name=v},
    setNode:(v:string)=>{nodePrefix=v},setBackpressure:(v:boolean)=>{refuseWrites=v}}
}

test('a workstation stays visible during refresh until its replacement arrives',async()=>{
  const station={id:installation,name:'Before refresh',at:Date.now(),assigned:1}
  const board:Board=new Map([['node-team/a',[station]]])
  const reader=await desktop(board)
  let release!:()=>void,started!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const entered=new Promise<void>(resolve=>{started=resolve})
  try {
    assert.equal((await reader.select('a')).presence?.rows[0]?.name,station.name)
    reader.holdRead(()=>{started();return gate})
    const refresh=reader.worker.request('dashboard.get',{refresh:true})
    await entered
    assert.equal((await reader.worker.request('dashboard.get')).presence?.rows[0]?.name,station.name)
    board.set('node-team/a',[{...station,name:'After refresh'}])
    release()
    assert.equal((await refresh).presence?.rows[0]?.name,'After refresh')
  } finally {release();await reader.worker.deactivate()}
})

test('fresh desktops exchange consented working branches while scheduler discovery is unavailable',async()=>{
  const board:Board=new Map()
  const producer=await desktop(board)
  const reader=await desktop(board)
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  try {
    const fresh=await producer.select('a')
    assert.equal(fresh.onboarded,false)
    assert.equal(fresh.issueRepository,undefined)
    const repository=fresh.presence!.target
    assert.deepEqual(repository,{fullName:'team/a',projectId:'a',nodeId:'node-team/a'})
    const join={type:'setPresence' as const,repository,enabled:true,shareName:stationName,shareBranches:true}
    const result=await producer.worker.request('dashboard.action',join)
    assert.equal(result.presence?.shareBranches,true)
    assert.equal(result.onboarded,false)
    assert.equal(result.status,'Idle')
    assert.deepEqual(result.presence?.rows[0].branches,[{branch:'feature/a',provider:'codex'}])
    assert.equal(result.presence?.rows[0].workingAgents,2)
    assert.equal(result.localInstallation,result.presence?.rows[0].id)
    const connected=await reader.select('a')
    assert.equal(connected.presence?.enabled,false)
    assert.deepEqual(connected.presence?.rows,result.presence?.rows)
    assert.equal(reader.calls.some(c=>c.own),false)
    await producer.select('b')
    now+=11*60_000
    await Promise.all([producer.runtime.poll(),producer.runtime.poll()])
    const writes=producer.calls.filter(c=>c.own)
    assert.deepEqual(writes.map(c=>c.node),['node-team/a','node-team/a'])
    assert.deepEqual(writes[1].own?.branches,[{branch:'feature/a',provider:'codex'}])
    assert.equal(writes[1].own?.workingAgents,2)
    assert.equal(writes[1].account,'viewer')
    const dashboard=producer.host.data().storage['dashboard.v1'] as {profiles:{consent:string}[]}
    assert.ok(dashboard.profiles.every(p=>p.consent===''))
    await assert.rejects(producer.worker.request('dashboard.action',join))
    await producer.select('a')
    await producer.worker.request('dashboard.action',{type:'setPresence',enabled:false,repository})
    now+=11*60_000
    await producer.runtime.poll()
    assert.equal(producer.calls.filter(c=>c.own).length,2)
  } finally {Date.now=clock;await producer.worker.deactivate();await reader.worker.deactivate()}
})

test('a workstation reports incomplete coverage when the seventeenth active branch is omitted',async()=>{
  const producer=await desktop(new Map(),{},{extraBranches:Array.from({length:16},(_,i)=>'extra/'+i),singleAgent:'working'})
  try {
    const repository=(await producer.select('a')).presence!.target
    await producer.worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:stationName,shareBranches:true})
    const sample=producer.calls.find(call=>call.own)?.own
    assert.equal(sample?.branches?.length,16)
    assert.equal(sample?.branchesPartial,true)
  } finally {await producer.worker.deactivate()}
})

test('a suspended session without a unique issue keeps its peer branch inventory incomplete',async()=>{
  const cases:{inventory:InventoryFixture; partial:boolean}[]=[
    {inventory:{singleAgent:'waiting'},partial:true},
    {inventory:{singleAgent:'blocked'},partial:true},
    {inventory:{singleAgent:'waiting',extraBranches:['feature/a'],issues:{'a-local':4,'extra-0':7}},partial:true},
    {inventory:{singleAgent:'done'},partial:false}
  ]
  for (const {inventory,partial} of cases) {
    const machine=await desktop(new Map(),{},inventory)
    try {
      const repository=(await machine.select('a')).presence!.target
      await machine.worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:stationName,shareBranches:true})
      const report=machine.calls.find(call=>call.own)?.own
      assert.deepEqual(report?.branches,[])
      assert.equal(report?.branchesPartial,partial || undefined)
    } finally {await machine.worker.deactivate()}
  }
})

test('heartbeat verifies origin, repository node and account after switching and backs off failed writes',async()=>{
  const desktopA=await desktop(new Map())
  const {worker,runtime,calls}=desktopA
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  try {
    const repository=(await desktopA.select('a')).presence!.target
    const join={type:'setPresence' as const,repository,enabled:true,shareName:stationName,shareBranches:true}
    desktopA.setAccount('different')
    await assert.rejects(worker.request('dashboard.action',join),/account or repository changed/)
    desktopA.setAccount('viewer')
    await worker.request('dashboard.get')
    await runtime.discoverySettled()
    await worker.request('dashboard.action',join)
    await desktopA.select('b')
    desktopA.origins.a='team/b'
    now+=11*60_000
    await runtime.poll()
    desktopA.origins.a='team/a'
    desktopA.setNode('recreated-')
    now+=11*60_000
    await runtime.poll()
    desktopA.setNode('node-')
    desktopA.setAccount('different')
    now+=11*60_000
    await runtime.poll()
    assert.equal(calls.filter(c=>c.own).length,1)
    desktopA.setAccount('viewer')
    desktopA.setBackpressure(true)
    now+=11*60_000
    await runtime.poll()
    await runtime.poll()
    assert.equal(calls.filter(c=>c.own).length,2)
    desktopA.setName('Renamed')
    desktopA.setBackpressure(false)
    now+=31*60_000
    await runtime.poll()
    const samples=calls.flatMap(c=>c.own ? [c.own] : [])
    assert.equal(samples.length,3)
    assert.equal(samples[2].name,undefined)
    assert.equal(samples[2].branches,undefined)
  } finally {Date.now=clock;await worker.deactivate()}
})

test('a refused publication keeps passive team reads available during write backoff',async()=>{
  const peer={id:installation,name:'Peer',assigned:0,at:Date.now()}
  const machine=await desktop(new Map([['node-team/a',[peer]]]))
  try {
    const repository=(await machine.select('a')).presence!.target
    machine.setBackpressure(true)
    const join={type:'setPresence' as const,repository,enabled:true,shareName:stationName,shareBranches:true}
    await machine.worker.request('dashboard.action',join)
    await machine.runtime.discoverySettled()
    const state=await machine.worker.request('dashboard.get')
    assert.equal(state.presence?.status,'unavailable')
    assert.deepEqual(state.presence?.rows,[peer])
    await machine.worker.request('dashboard.action',join)
    await machine.runtime.poll()
    assert.equal(machine.calls.filter(c=>c.own).length,1)
  } finally {await machine.worker.deactivate()}
})

test('a restarted worker retains legacy name consent without publishing branches',async()=>{
  const key=createHash('sha256').update(JSON.stringify(['a','team/a','consent'])).digest('hex')
  const storage:Record<string,JsonValue>={'engine.v1.a.team.a.installation':installation,
    ['presence.v1.'+key]:{installation,nodeId:'node-team/a',name:stationName},
    'dashboard.v1':{schemaVersion:3,revision:1,selected:'',profiles:[
      {project:'a',consent:'team/a',status:'Idle',audit:[],mode:'assisted'}
    ]}}
  const {worker,runtime,calls}=await desktop(new Map(),storage)
  try {
    await runtime.poll()
    assert.equal(calls.length,1)
    assert.equal(calls[0].own?.name,stationName)
    assert.equal(calls[0].own?.branches,undefined)
  } finally {await worker.deactivate()}
})

test('first poll discovers visible writable private and internal projects without selecting or onboarding',async()=>{
  const access={'team/a':{visibility:'PRIVATE',writable:true},'team/b':{visibility:'INTERNAL',writable:true}}
  const machine=await desktop(new Map(),{'engine.v1.a.team.a.installation':installation},{access})
  try {
    await machine.runtime.poll()
    assert.deepEqual(machine.calls.map(call=>[call.node,call.own?.name,call.own?.branches]),[
      ['node-team/a',stationName,[{branch:'feature/a',provider:'codex'}]],
      ['node-team/b',stationName,[{branch:'feature/b',provider:'codex'}]]
    ])
    assert.equal(machine.calls[0].own?.id,installation)
    await machine.runtime.poll()
    assert.equal(machine.calls.length,2)
    assert.equal(machine.identityReads.length,2)
    const view=await machine.select('a')
    assert.equal(view.onboarded,false)
    assert.equal(view.presence?.enabled,true)
    await machine.worker.request('dashboard.action',{type:'setPresence',enabled:false,repository:view.presence!.target})
    const restarted=await desktop(new Map(),machine.storage(),{access})
    try {
      await restarted.runtime.poll()
      assert.deepEqual(restarted.calls.filter(c=>c.own).map(c=>c.node),['node-team/b'])
    } finally {await restarted.worker.deactivate()}
  } finally {await machine.worker.deactivate()}
})

test('public choices require the displayed account, survive restart and do not authorize another viewer',async()=>{
  const access={'team/a':{visibility:'PUBLIC',writable:true}}
  const board:Board=new Map()
  const machine=await desktop(board,{},{access})
  try {
    await machine.runtime.poll()
    const view=await machine.select('a')
    const repository=view.presence!.target
    assert.deepEqual(view.presence?.publicDecision,{account:'viewer',pending:true})
    const action={type:'setPresence' as const,repository,enabled:true,shareName:stationName,shareBranches:true}
    await assert.rejects(machine.worker.request('dashboard.action',action))
    await assert.rejects(machine.worker.request('dashboard.action',{...action,publicAccount:'another'}))
    assert.ok(!machine.calls.some(c=>c.own))
    const declined=await machine.worker.request('dashboard.action',{...action,enabled:false,publicAccount:'viewer'})
    assert.equal(declined.presence?.publicDecision?.pending,false)
    const restart=await desktop(board,machine.storage(),{access})
    try {
      await restart.runtime.poll()
      assert.equal((await restart.select('a')).presence?.publicDecision?.pending,false)
      assert.ok(!restart.calls.some(c=>c.own))
      await restart.worker.request('dashboard.action',{...action,publicAccount:'viewer'})
      const storage=restart.storage()
      for (const viewer of ['viewer','new']) {
        const other=await desktop(board,storage,{access})
        try {
          other.setAccount(viewer)
          await other.runtime.poll()
          const result=await other.select('a')
          assert.equal(result.presence?.enabled,viewer==='viewer')
          assert.equal(result.presence?.publicDecision?.pending,viewer!=='viewer')
          assert.equal(other.calls.some(c=>c.own),viewer==='viewer')
        } finally {await other.worker.deactivate()}
      }
    } finally {await restart.worker.deactivate()}
  } finally {await machine.worker.deactivate()}
})

test('private grants stop on a public transition and unknown or read-only repositories never enroll',async()=>{
  const access={'team/a':{visibility:'PRIVATE',writable:true},'team/b':{visibility:'PRIVATE',writable:false}}
  const machine=await desktop(new Map(),{},{access})
  try {
    await machine.runtime.poll()
    assert.equal(machine.calls.filter(c=>c.own).length,1)
    access['team/a'].visibility='PUBLIC'
    access['team/b']={visibility:'UNKNOWN',writable:true}
    const restart=await desktop(new Map(),machine.storage(),{access})
    try {
      await restart.runtime.poll()
      assert.ok(!restart.calls.some(c=>c.own))
      assert.equal((await restart.select('a')).presence?.publicDecision?.pending,true)
      const view=await restart.select('b')
      await assert.rejects(restart.worker.request('dashboard.action',{type:'setPresence',enabled:true,repository:view.presence!.target}))
    } finally {await restart.worker.deactivate()}
  } finally {await machine.worker.deactivate()}
})

test('discovery rotates through two new projects per tick and coalesces duplicate clone publications',async()=>{
  const machine=await desktop(new Map(),{},{projects:['a','b','c','d']})
  Object.assign(machine.origins,{b:'team/a',c:'team/c',d:'team/d'})
  try {
    await machine.runtime.poll()
    assert.ok(machine.identityReads.length<=2)
    assert.deepEqual(machine.calls.filter(c=>c.own).map(c=>c.node),['node-team/a'])
    await machine.runtime.poll()
    assert.deepEqual(machine.identityReads.slice(-2),['team/c','team/d'])
    const count=machine.identityReads.length
    await machine.runtime.poll()
    assert.equal(machine.identityReads.length,count)
  } finally {await machine.worker.deactivate()}
})

test('legacy anonymous and disabled records retain their disclosure after automatic discovery',async()=>{
  for (const legacy of [false,'node-team/a'] as const) {
    const key=createHash('sha256').update(JSON.stringify(['a','team/a','consent'])).digest('hex')
    const machine=await desktop(new Map(),{['presence.v1.'+key]:legacy,'engine.v1.a.team.a.installation':installation})
    try {
      await machine.runtime.poll()
      const samples=machine.calls.flatMap(c=>c.own ? [c.own] : [])
      assert.equal(samples.length,legacy ? 1 : 0)
      if (legacy) assert.deepEqual(samples[0],{id:installation,assigned:0,at:samples[0].at})
    } finally {await machine.worker.deactivate()}
  }
})

test('active projects refresh after one minute while idle projects retain their ten-minute heartbeat',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  try {
    for (const singleAgent of ['working','done'] as const) {
      const machine=await desktop(new Map(),{},{singleAgent})
      try {
        await machine.runtime.poll()
        now+=59_999
        await machine.runtime.poll()
        assert.equal(machine.calls.filter(c=>c.own).length,1)
        now+=1
        await machine.runtime.poll()
        assert.equal(machine.calls.filter(c=>c.own).length,singleAgent==='working' ? 2 : 1)
        now+=10*60_000
        await machine.runtime.poll()
        assert.equal(machine.calls.filter(c=>c.own).length,singleAgent==='working' ? 3 : 2)
      } finally {await machine.worker.deactivate()}
    }
  } finally {Date.now=clock}
})
