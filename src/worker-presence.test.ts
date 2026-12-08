import { createHash } from 'node:crypto'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import type { Station } from './protocol'
import { maxPresenceAgents, presenceChangeInterval, presenceInterval } from './presence'
import { register } from './worker'

type Board=Map<string,Station[]>
const stationName='Studio 2'
const installation='aa967513-e2e5-4000-b106-b106a41c0bab'

type InventoryFixture = {projects?:string[]; access?:Record<string,{visibility:string; writable:boolean}>; extraBranches?:string[]; singleAgent?:'working'|'waiting'|'blocked'|'done'; issues?:Record<string,number>}

function agent(workspaceId:string,id:string,state:string,provider='codex') {
  return {terminalId:workspaceId+'-'+id,agent:provider,state,title:'Private prompt',stateStartedAt:1}
}

async function desktop(board:Board,storage:Record<string,JsonValue>={},inventory:InventoryFixture={}) {
  const projects=inventory.projects ?? ['a','b']
  const host=mockHost({capabilities:['workspace:read','agent:read','storage:own'],storage,results:{
    'project.list':{projects:projects.map(id=>({id,path:id,name:id,hostId:'local',kind:'git'})),truncated:false},
    'workspace.list':{workspaces:[
      {id:'a-local',projectId:'a',branch:'refs/heads/feature/a',hostId:'local'},
      {id:'a-remote',projectId:'a',branch:'feature/remote',hostId:'ssh:studio'},
      {id:'b-local',projectId:'b',branch:'feature/b',hostId:'local'},
      ...(inventory.extraBranches ?? []).map((branch,i)=>({id:'extra-'+i,projectId:'a',branch,hostId:'local'}))
    ].filter(w=>projects.includes(w.projectId)).map(w=>({...w,kind:'worktree',path:'private',name:'worktree'})),truncated:false},
    'agents.list':({workspaceId}:{workspaceId:string})=>({agents:inventory.singleAgent ? [agent(workspaceId,'one',inventory.singleAgent)] : [
      agent(workspaceId,'one','working'),
      agent(workspaceId,'two','working'),
      agent(workspaceId,'three','waiting','claude'),
      agent(workspaceId,'four','done','gemini')
    ]})
  }})
  const origins:Record<string,string>={a:'team/a',b:'team/b'}
  const identityReads:string[]=[]
  let account='viewer'
  let nodePrefix='node-'
  let name=stationName
  let refuseWrites=false
  let offline=false
  let nextRead:(()=>Promise<void>)|undefined
  const calls:{node:string;own?:Station;account?:string}[]=[]
  const withdrawals:{node:string;id:string;account:string;allowPublic:boolean}[]=[]
  let runtime!:ReturnType<typeof register>
  const unused=()=>{throw new Error('Unavailable scheduler configuration')}
  const worker=await mountWorker({default(orca){
    runtime=register(orca,{
      origin:async path=>origins[path],hostNames:async()=>new Map([['local',name]]),
      readLinks:async()=>workspace=>{
        const number=inventory.issues?.[workspace.id]
        if (number) return {repository:'team/a',number}
      },
      presenceIdentity:async repo=>{
        identityReads.push(repo)
        if (offline) throw new Error('Offline')
        return {account,nodeId:nodePrefix+repo,...(inventory.access?.[repo] ?? {visibility:repo==='team/a' ? 'PRIVATE' : 'PUBLIC',writable:true})}
      },
      presence:async (node,own,viewer)=>{
        calls.push({node,own,account:viewer})
        if (offline) throw new Error('Offline')
        assert.equal(viewer,account)
        if (!own && nextRead) {
          const wait=nextRead
          nextRead=undefined
          await wait()
        }
        if (own) {
          if (refuseWrites) throw new Error('Backpressure')
          board.set(node,[...(board.get(node) ?? []).filter(row=>row.id!==own.id),own])
        }
        return board.get(node) ?? []
      },
      async withdrawPresence(node,id,viewer,publication) {
        const repo=publication.repository
        withdrawals.push({node,id,account:viewer,allowPublic:publication.allowPublic})
        await publication.checkCheckout()
        if (offline || refuseWrites || account!==viewer || node!==nodePrefix+repo) throw new Error('Unavailable')
        if (inventory.access?.[repo]?.visibility==='PUBLIC' && !publication.allowPublic) throw new Error('Visibility changed')
        if (board.has(node)) board.set(node,board.get(node)!.filter(row=>row.id!==id))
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
  return {worker,host,runtime,select,origins,calls,withdrawals,identityReads,holdRead:(wait:()=>Promise<void>)=>{nextRead=wait},storage:()=>host.data().storage as Record<string,JsonValue>,setAccount:(v:string)=>{account=v},setName:(v:string)=>{name=v},
    setNode:(v:string)=>{nodePrefix=v},setBackpressure:(v:boolean)=>{refuseWrites=v},setOffline:(v:boolean)=>{offline=v}}
}

test('a sibling checkout’s old report cannot make a private workstation appear connected',async()=>{
  const now=Date.now()
  const peer='99999999-0000-4000-8000-000000000000'
  const ownB='bbbbbbbb-0000-4000-8000-000000000000'
  const board:Board=new Map([['node-team/a',[
    {id:installation,name:'Studio',at:now,assigned:0},
    {id:peer,name:'Studio',at:now,assigned:1}
  ]]])
  const reader=await desktop(board,{
    'engine.v1.a.team.a.installation':installation,
    'engine.v1.b.team.a.installation':ownB
  },{access:{'team/a':{visibility:'PUBLIC',writable:true}}})
  reader.origins.b='team/a'
  try {
    const data=await reader.select('b')
    assert.equal(data.presence?.enabled,false)
    assert.deepEqual(data.presence?.rows.map(station=>station.id),[peer])
    const overview=await reader.worker.request('dashboard.overview',{projectId:'b'})
    assert.deepEqual(overview.projects[0].stations.map(station=>station.id),[peer])
  } finally {await reader.worker.deactivate()}
})

test('a workstation stays visible during refresh until its replacement arrives',async()=>{
  const station={id:installation,name:'Before refresh',at:Date.now(),assigned:1}
  const board:Board=new Map([['node-team/a',[station]]])
  const reader=await desktop(board)
  let release!:()=>void,started!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  const entered=new Promise<void>(resolve=>{started=resolve})
  try {
    const initial=(await reader.select('a')).presence!
    assert.equal(initial.rows[0]?.name,station.name)
    assert.equal(initial.membership?.complete,true)
    const cached=await reader.worker.request('dashboard.overview',{projectId:'a'})
    assert.deepEqual(cached.projects[0].stationMembership,initial.membership)
    reader.holdRead(()=>{started();return gate})
    const refresh=reader.worker.request('dashboard.get',{refresh:true})
    await entered
    const pending=(await reader.worker.request('dashboard.get')).presence!
    assert.equal(pending.rows[0]?.name,station.name)
    assert.deepEqual(pending.membership,initial.membership)
    board.set('node-team/a',[{...station,name:'After refresh'}])
    release()
    assert.equal((await refresh).presence?.rows[0]?.name,'After refresh')
    board.set('node-team/a',[])
    const empty=(await reader.worker.request('dashboard.get',{refresh:true})).presence!
    assert.deepEqual(empty.rows,[])
    assert.equal(empty.membership?.complete,true)
    reader.holdRead(async()=>{throw new Error('Station read interrupted')})
    const unavailable=(await reader.worker.request('dashboard.get',{refresh:true})).presence!
    assert.equal(unavailable.status,'unavailable')
    assert.deepEqual(unavailable.membership,empty.membership)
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
    const branches=result.presence?.rows[0].branches
    assert.deepEqual(branches?.map(({agentKey,...row})=>row),[
      {branch:'feature/a',provider:'codex'},{branch:'feature/a',provider:'codex'},
      {branch:'feature/a',provider:'claude',state:'waiting'}
    ])
    assert.equal(new Set(branches?.map(row=>row.agentKey)).size,3)
    assert.ok(branches?.every(row=>/^[a-f0-9]{32}$/.test(row.agentKey ?? '')))
    assert.ok(!JSON.stringify(branches).includes('Private prompt'))
    assert.ok(!JSON.stringify(branches).includes('a-local'))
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
    assert.deepEqual(writes[1].own?.branches,branches)
    assert.equal(writes[1].own?.workingAgents,2)
    assert.equal(writes[1].account,'viewer')
    const dashboard=producer.host.data().storage['dashboard.v1'] as {profiles:{consent:string}[]}
    assert.ok(dashboard.profiles.every(p=>p.consent===''))
    await assert.rejects(producer.worker.request('dashboard.action',join))
    await producer.select('a')
    await producer.worker.request('dashboard.action',{type:'setPresence',enabled:false,repository})
    assert.equal(producer.withdrawals.length,1)
    assert.deepEqual((await reader.worker.request('dashboard.get',{refresh:true})).presence?.rows,[])
    await producer.worker.emit('agent.status.changed',{paneKey:'a-pane',workspaceId:'a-local',state:'working',receivedAt:now})
    now+=presenceChangeInterval
    await producer.runtime.poll()
    now+=11*60_000
    await producer.runtime.poll()
    assert.equal(producer.calls.filter(c=>c.own).length,2)
  } finally {Date.now=clock;await producer.worker.deactivate();await reader.worker.deactivate()}
})

test('stopping offline survives a restart and the last badge expires at thirty minutes',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const board:Board=new Map()
  const publisher=await desktop(board,{},{projects:['a']})
  const reader=await desktop(board)
  try {
    await publisher.runtime.poll()
    const repository=(await publisher.select('a')).presence!.target
    assert.equal((await reader.select('a')).presence?.rows[0]?.name,stationName)
    publisher.setOffline(true)
    const stopped=await publisher.worker.request('dashboard.action',{type:'setPresence',enabled:false,repository})
    assert.ok(!stopped.presence?.enabled)
    assert.equal(publisher.withdrawals.length,1)
    const restart=await desktop(board,publisher.storage(),{projects:['a']})
    try {
      now+=30*60_000-1
      await restart.runtime.poll()
      assert.equal((await reader.worker.request('dashboard.get',{refresh:true})).presence?.rows[0]?.name,stationName)
      now++
      const expired=await reader.worker.request('dashboard.get',{refresh:true})
      assert.ok(!expired.presence?.rows.some(row=>row.name || row.branches))
      assert.equal(restart.calls.some(c=>c.own),false)
      assert.deepEqual(restart.withdrawals,[])
    } finally {await restart.worker.deactivate()}
  } finally {Date.now=clock;await publisher.worker.deactivate();await reader.worker.deactivate()}
})

test('stopping never withdraws a report with another checkout, account, or installation',async()=>{
  const board:Board=new Map()
  const publisher=await desktop(board,{},{projects:['a']})
  try {
    await publisher.runtime.poll()
    const repository=(await publisher.select('a')).presence!.target
    const original=publisher.storage()
    for (const changed of ['checkout','account','installation']) {
      const storage={...original}
      if (changed==='installation') storage['engine.v1.a.team.a.installation']=installation
      const machine=await desktop(board,storage,{projects:['a']})
      try {
        await machine.select('a')
        if (changed==='checkout') machine.origins.a='team/b'
        if (changed==='account') machine.setAccount('new')
        await machine.worker.request('dashboard.action',{type:'setPresence',enabled:false,repository})
        assert.equal(machine.withdrawals.length,changed==='installation' ? 0 : 1)
        assert.equal(board.get('node-team/a')?.length,1)
      } finally {await machine.worker.deactivate()}
    }
  } finally {await publisher.worker.deactivate()}
})

test('a workstation reports all captured agents and indicates overflow beyond the inventory cap',async()=>{
  const producer=await desktop(new Map(),{},
    {projects:['a'],extraBranches:Array.from({length:maxPresenceAgents},(_,i)=>'extra/'+i),singleAgent:'working'})
  try {
    const repository=(await producer.select('a')).presence!.target
    await producer.worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:stationName,shareBranches:true})
    const sample=producer.calls.find(call=>call.own)?.own
    assert.equal(sample?.branches?.length,maxPresenceAgents)
    assert.equal(sample?.branchesPartial,true)
  } finally {await producer.worker.deactivate()}
})

test('two publishing workstations keep separate agents on the same repository branch',async()=>{
  const board:Board=new Map()
  const first=await desktop(board)
  const second=await desktop(board)
  try {
    await first.runtime.poll()
    await second.runtime.poll()
    const reports=board.get('node-team/a')!
    assert.equal(new Set(reports.map(row=>row.id)).size,2)
    assert.deepEqual(reports.map(row=>row.branches?.filter(b=>b.branch==='feature/a' && b.provider==='codex').length),[2,2])
    const view=await second.select('a')
    assert.equal(view.presence?.rows.length,2)
  } finally {await first.worker.deactivate();await second.worker.deactivate()}
})

test('a failed local scan marks only the affected repository report incomplete',async()=>{
  const access={'team/a':{visibility:'PRIVATE',writable:true},'team/b':{visibility:'PRIVATE',writable:true}}
  const {worker,runtime,host,calls}=await desktop(new Map(),{},{access,singleAgent:'working'})
  host.respond('agents.list',({workspaceId}:{workspaceId:string})=>{
    if (workspaceId==='a-local') throw new Error('Inventory unavailable')
    return {agents:[agent(workspaceId,'one','working')]}
  })
  try {
    await runtime.poll()
    assert.equal(calls.find(call=>call.node==='node-team/a')?.own?.branchesPartial,true)
    assert.equal(calls.find(call=>call.node==='node-team/b')?.own?.branchesPartial,undefined)
    assert.equal(calls.find(call=>call.node==='node-team/b')?.own?.branches?.length,1)
  } finally {await worker.deactivate()}
})

test('native forecasts are shared for verified issue links and withheld on unlinked branches',async()=>{
  const stateStartedAt=Date.now()-1_000
  const provider=createHash('sha256').update(JSON.stringify(['codex'])).digest('hex')
  const samples=Array.from({length:3},(_,i)=>({provider,turn:String(i).repeat(64),duration:90_000,endedAt:Date.now()-1_000}))
  const {worker,runtime,host,calls}=await desktop(new Map(),{'native.turn-durations.v2':samples},
    {extraBranches:['unlinked'],issues:{'a-local':42}})
  host.respond('agents.list',({workspaceId}:{workspaceId:string})=>({
    agents:[{...agent(workspaceId,'one','working'),sessionId:'session-'+workspaceId,stateStartedAt}]
  }))
  try {
    await runtime.poll()
    const branches=calls[0].own?.branches
    assert.equal(branches?.length,2)
    assert.equal(branches?.find(row=>row.issue===42)?.forecast?.samples,3)
    assert.equal(branches?.find(row=>row.branch==='unlinked')?.forecast,undefined)
    const inventory=await worker.request('dashboard.inventory')
    assert.equal(inventory.nativeSessions?.find(row=>row.branch==='unlinked')?.forecast?.samples,3)
  } finally {await worker.deactivate()}
})

test('suspended agents occupy separate branch rows with or without issue bindings',async()=>{
  const cases:{inventory:InventoryFixture; issues:(number|undefined)[]}[]=[
    {inventory:{singleAgent:'waiting'},issues:[undefined]},
    {inventory:{singleAgent:'blocked'},issues:[undefined]},
    {inventory:{singleAgent:'waiting',extraBranches:['feature/a'],issues:{'a-local':4,'extra-0':7}},issues:[4,7]},
    {inventory:{singleAgent:'done'},issues:[]}
  ]
  for (const {inventory,issues} of cases) {
    const machine=await desktop(new Map(),{},inventory)
    try {
      const repository=(await machine.select('a')).presence!.target
      await machine.worker.request('dashboard.action',{type:'setPresence',repository,enabled:true,shareName:stationName,shareBranches:true})
      const report=machine.calls.find(call=>call.own)?.own
      assert.deepEqual(report?.branches?.map(row=>row.issue),issues)
      assert.ok(report?.branches?.every(row=>row.state===inventory.singleAgent && row.agentKey))
      assert.equal(report?.branchesPartial,undefined)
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
  const machine=await desktop(new Map(),{'engine.v1.a.team.a.installation':installation},{access,singleAgent:'working'})
  try {
    await machine.runtime.poll()
    assert.deepEqual(machine.calls.map(call=>[call.node,call.own?.name,call.own?.branches?.map(({agentKey,...row})=>row)]),[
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
    assert.deepEqual(machine.withdrawals,[])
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
      await restart.worker.request('dashboard.action',{type:'setPresence',repository,enabled:false})
      assert.equal(restart.withdrawals[0]?.allowPublic,true)
      assert.deepEqual(board.get(repository.nodeId),[])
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

test('unchanged active and idle projects take the same five-minute heartbeat',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  try {
    for (const singleAgent of ['working','done'] as const) {
      const machine=await desktop(new Map(),{},{singleAgent})
      try {
        await machine.runtime.poll()
        assert.deepEqual(machine.host.callsOf('agents.list'),[{workspaceId:'a-local'},{workspaceId:'b-local'}])
        for (let elapsed=30_000;elapsed<presenceInterval;elapsed+=30_000) {
          now+=30_000
          await machine.runtime.poll()
          assert.equal(machine.calls.filter(c=>c.own).length,1)
          assert.equal(machine.identityReads.length,2)
          if (singleAgent==='done') assert.equal(machine.host.callsOf('agents.list').length,2)
        }
        now+=30_000
        await machine.runtime.poll()
        assert.equal(machine.calls.filter(c=>c.own).length,2)
        if (singleAgent==='done') assert.equal(machine.host.callsOf('agents.list').length,4)
      } finally {await machine.worker.deactivate()}
    }
  } finally {Date.now=clock}
})

test('status bursts coalesce and missed events fall back to inventory, scoped to the changed publisher',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const access={'team/a':{visibility:'PRIVATE',writable:true},'team/b':{visibility:'PRIVATE',writable:true}}
  const {worker,runtime,host,calls,identityReads}=await desktop(new Map(),{},{access,singleAgent:'working'})
  const writes=()=>calls.flatMap(call=>call.own ? [call] : [])
  let state='working'
  host.respond('agents.list',({workspaceId}:{workspaceId:string})=>({agents:[agent(workspaceId,'one',workspaceId==='a-local' ? state : 'working')]}))
  const burst=()=>Promise.all(Array.from({length:12},()=>worker.emit('agent.status.changed',
    {paneKey:'a-pane',workspaceId:'a-local',state:'done',receivedAt:now})))
  try {
    await runtime.poll()
    const reads=host.callsOf('agents.list').length
    const first=writes()[0].own
    now+=30_000
    state='done'
    await burst()
    assert.equal(host.callsOf('agents.list').length,reads)
    assert.equal(identityReads.length,2)
    await runtime.poll()
    assert.equal(host.callsOf('agents.list').length,reads)
    assert.equal(writes().length,2)
    now+=presenceChangeInterval-30_000
    await runtime.poll()
    assert.deepEqual(writes().slice(2).map(call=>[call.node,call.own?.branches]),[['node-team/a',[]]])
    assert.equal(identityReads.length,3)
    await burst()
    await runtime.poll()
    assert.equal(writes().length,3)
    state='working'
    now+=presenceChangeInterval
    await runtime.poll()
    assert.deepEqual(writes().slice(3).map(call=>[call.node,call.own?.branches]),[['node-team/a',first?.branches]])
    assert.equal(identityReads.length,4)
    await runtime.close()
    const localCalls=host.calls.length
    await burst()
    now+=presenceInterval
    await runtime.poll()
    assert.equal(host.calls.length,localCalls)
    assert.equal(writes().length,4)
  } finally {Date.now=clock;await worker.deactivate()}
})

test('an idle publisher coalesces unmapped status hints within its local sampling window',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  const {worker,runtime,host,calls}=await desktop(new Map(),{},{singleAgent:'done'})
  const emit=()=>worker.emit('agent.status.changed',{paneKey:'new-pane',workspaceId:null,state:'working',receivedAt:now})
  try {
    await runtime.poll()
    const reads=host.callsOf('agents.list').length
    for (let elapsed=30_000;elapsed<presenceChangeInterval;elapsed+=30_000) {
      now+=30_000
      await Promise.all([emit(),emit(),emit()])
      await runtime.poll()
      assert.equal(host.callsOf('agents.list').length,reads)
    }
    host.respond('agents.list',({workspaceId}:{workspaceId:string})=>({agents:[
      agent(workspaceId,'one',workspaceId==='a-local'?'working':'done')
    ]}))
    now+=30_000
    await runtime.poll()
    assert.equal(host.callsOf('agents.list').length,2*reads)
    assert.deepEqual(calls.filter(call=>call.own).map(call=>call.own?.branches?.length),[0,1])
  } finally {Date.now=clock;await worker.deactivate()}
})

test('events do not wake an unpublished public project',async()=>{
  const access={'team/a':{visibility:'PUBLIC',writable:true}}
  const {worker,runtime,host,calls,identityReads}=await desktop(new Map(),{},{access,projects:['a']})
  try {
    await runtime.poll()
    const localReads=host.callsOf('agents.list').length
    for (let i=0;i<5;i++) {
      await worker.emit('agent.status.changed',{paneKey:'a-pane',workspaceId:'a-local',state:'working',receivedAt:Date.now()})
      await runtime.poll()
    }
    assert.equal(calls.length,0)
    assert.equal(identityReads.length,1)
    assert.equal(host.callsOf('agents.list').length,localReads)
  } finally {await worker.deactivate()}
})
