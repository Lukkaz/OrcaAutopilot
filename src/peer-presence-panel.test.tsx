import {assert,mockHost,mount,test} from 'orca/testing'
import {branchBars} from './branch-progress-test-helpers'
import type {DashboardAction,DashboardSnapshot,OverviewProject,ProjectInventory,TaskRepository} from './protocol'
import * as panel from './panel'

const target:TaskRepository={projectId:'studio',fullName:'example/studio',nodeId:'node-studio'}
const project={id:target.projectId,name:'Studio',kind:'git' as const,local:true,hidden:false,workspaces:1,working:1,waiting:0,partial:false}
const picker={type:'Select' as const,label:'Orca project'}
const share={type:'Button' as const,text:'Share workstation'}
const confirm={type:'Button' as const,text:'Share activity'}
const machines=[
  {id:'station-a',name:'Linux Studio',branch:'linux/audio',provider:'codex'},
  {id:'station-b',name:'Windows Studio',branch:'windows/video',provider:'claude'}
]

function freshSnapshot():DashboardSnapshot {
  return {revision:1,repositoryId:project.id,repositories:[],onboarded:false,status:'Idle',mode:'observe',modes:[],
    settingsEditable:false,tasks:[],activity:[],audit:[],permissions:[],controls:[],
    readiness:[{label:'GitHub origin',ready:true,detail:target.fullName},{label:'Discovery',ready:false,detail:'Workflow discovery unavailable'}],
    presence:{target,enabled:false,status:'waiting',rows:[]}}
}

function fixture(localIndex:number, action?:(input:DashboardAction)=>DashboardSnapshot, snapshot=freshSnapshot) {
  const local=machines[localIndex],remote=machines[1-localIndex]
  const now=Date.now()-1000
  // The passive overview, not the coordinator snapshot, supplies the identities and remote work.
  const shared:OverviewProject={projectId:project.id,repository:target.fullName,observationOnly:true,localInstallation:local.id,
    sources:{tasks:'current',claims:'current',stations:'current'},
    stations:machines.map(m=>({id:m.id,name:m.id===local.id?'Previous local name':m.name,at:now,assigned:1,
      branches:[{branch:m.branch,provider:m.provider,dispatchedTask:true,
        forecast:{observedAt:now,finishAt:now+80_000,percentRemaining:42,samples:5}}]})),
    tasks:[{id:'task-8',issue:'#8',title:'Tune playback',stage:'active',state:'IMPLEMENTING',role:'author',
      agent:'codex',execution:'run-8',effort:{completedUnits:6,remainingUnits:4,percentRemaining:40,observedAt:now},
      validation:'',actions:[],dependencies:[],activity:[],retries:0}],
    claims:[{issue:8,installation:remote.id,execution:'run-8',developer:'Dev',branch:'work/playback',heartbeatAt:now,expiresAt:now+60_000}]}
  shared.repositoryActivity={repository:target.fullName,base:'main',observedAt:now,pulls:[],partial:false,
    issues:[{number:8,title:'Tune playback',url:'',assignees:[],labels:[],subIssues:{completed:1,total:9}}]}
  const inventory:ProjectInventory={partial:false,projects:[project],localStation:{name:local.name,at:now},
    nativeSessions:[{projectId:project.id,workspaceId:'native',workspaceName:'Native',branch:local.branch,
      title:null,local:true,provider:local.provider,state:'working',terminalId:'terminal',dispatchedTask:true}]}
  const actions:DashboardAction[]=[]
  const host=mockHost({requests:{
    'operator.selection':()=>null,'dashboard.inventory':()=>inventory,'dashboard.get':snapshot,
    'dashboard.overview':()=>({observedAt:now,partial:false,projects:[shared]}),
    'dashboard.repositoryActivity':()=>shared.repositoryActivity!,
    'dashboard.action':input=>{actions.push(input);if (!action) throw new Error('Unexpected action');return action(input)}
  }})
  return {host,local,remote,actions,shared}
}

test('both workstations see each other’s native branches and verified peer estimate in All and before onboarding',async()=>{
  for (const index of [0,1]) {
    const {host,local,remote,actions}=fixture(index)
    const view=await mount(panel,{host})
    try {
      for (const selected of [false,true]) {
        if (selected) await view.select(picker,'project:'+project.id)
        for (const machine of [local,remote]) {
          assert.equal(!!view.find({type:'Box',text:'Connected '+machine.name}),machine===remote)
          assert.equal(view.findAll({type:'Text',text:machine.branch}).length,1)
          const provider=machine.provider==='claude'?'Claude Code':'Codex'
          assert.ok(view.find({type:'Text',text:selected ? provider+' · '+machine.name : project.name+' · '+provider}))
        }
        assert.equal(view.find({text:'Previous local name'}),null)
        assert.ok(view.find({type:'Text',text:'work/playback'}))
        assert.ok(view.find({type:'Text',text:'89% left'}))
        assert.ok(view.find({type:'Text',text:selected ? '#8 · Codex · Implementation · '+remote.name : 'Studio · Codex · #8'}))
        const bars=branchBars(view)
        assert.equal(bars.length,2)
        const wholeIssue=bars.find(bar=>bar.label==='#8 whole issue, 89% remaining, 1 of 9 sub-issues closed')
        assert.equal(wholeIssue?.value,89)
        const peerState=view.findAll({type:'Markdown'}).filter(node=>
          String(node.props.content).includes('>Next branch milestone: Open a pull request</summary>'))
        assert.equal(peerState.length,1)
        const turn=bars.find(bar=>/^Current turn, \d+% of estimated time elapsed$/.test(bar.label))
        assert.ok(turn?.details.includes('Based on 5 comparable turns'))
        assert.ok(turn?.details.includes('Next branch milestone: Open a pull request'))
        assert.equal(view.findAll({type:'Text',text:'Current turn ≈ 2 min left'}).length,1)
        assert.equal(view.find({type:'Text',text:'Based on 5 comparable turns'}),null)
        assert.equal(!!view.find(share),selected)
      }
      assert.deepEqual(actions,[])
      assert.deepEqual(view.errors,[])
    } finally {await view.unmount()}
  }
})

test('inline confirmation and stop address only the selected presence repository before setup',async()=>{
  const data=freshSnapshot()
  const {host,actions,local}=fixture(0,input=>{
    assert.equal(input.type,'setPresence')
    if (input.type!=='setPresence') throw new Error('Unexpected action')
    return {...data,revision:++data.revision,presence:{target,enabled:input.enabled,shareName:input.enabled,
      shareBranches:input.enabled,status:'waiting',rows:[]}}
  })
  const view=await mount(panel,{host})
  try {
    await view.select(picker,'project:'+project.id)
    await view.press(share)
    assert.ok(view.find({type:'Text',text:'Sharing records workstation, branch and agent activity in example/studio’s Git history.'}))
    assert.deepEqual(actions,[])
    await view.select(picker,'all')
    await view.select(picker,'project:'+project.id)
    assert.equal(view.find(confirm),null)
    await view.press(share)
    await view.press(confirm)
    assert.deepEqual(actions,[{type:'setPresence',repository:target,enabled:true,shareName:local.name,shareBranches:true}])
    assert.ok(view.find({text:'Waiting for the first report.'}))
    assert.equal(view.find({type:'Box',text:'Connected '+local.name}),null)
    await view.post('dashboard.changed',{...data,revision:++data.revision,presence:{target,enabled:true,shareName:true,shareBranches:true,
      status:'unavailable',rows:[]}})
    assert.ok(view.find({text:'Sharing unavailable. Retrying.'}))
    const reported={id:local.id,name:local.name,at:Date.now(),assigned:1}
    await view.post('dashboard.changed',{...data,revision:++data.revision,presence:{target,enabled:true,shareName:true,shareBranches:true,
      status:'reported',rows:[reported]}})
    assert.ok(view.find({type:'Box',text:'Connected '+local.name}))
    await view.press({text:'Manage sharing'})
    await view.press({text:'Stop sharing'})
    assert.deepEqual(actions.at(-1),{type:'setPresence',repository:target,enabled:false})
    assert.ok(view.find(share))
    assert.equal(view.find({type:'Box',text:'Connected '+local.name}),null)
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('an incomplete empty agent report keeps a peer’s verified assignment visible',async()=>{
  const {host,shared,remote}=fixture(0)
  const row=shared.stations.find(station=>station.id===remote.id)!
  Object.assign(row,{branches:[],branchesPartial:true,at:Date.now()})
  const view=await mount(panel,{host})
  try {
    assert.ok(view.find({type:'Text',text:'work/playback'}))
    await view.select(picker,'project:'+project.id)
    assert.ok(view.find({type:'Text',text:'work/playback'}))
    assert.equal(view.find({text:'Last reported · ETA paused'}),null)
  } finally {await view.unmount()}
})

test('changing the verified node, origin or project invalidates inline sharing consent',async()=>{
  const {host,actions}=fixture(0)
  const view=await mount(panel,{host})
  try {
    await view.select(picker,'project:'+project.id)
    let revision=1
    for (const wrong of [{...target,nodeId:'replacement'},{...target,fullName:'elsewhere/studio'},{...target,projectId:'other'}]) {
      await view.press(share)
      await view.post('dashboard.changed',{...freshSnapshot(),operatorRepository:target,revision:++revision,presence:{target:wrong,enabled:false,status:'waiting',rows:[]}})
      assert.equal(view.find(confirm),null)
      assert.equal(view.find(share),null)
      await view.post('dashboard.changed',{...freshSnapshot(),revision:++revision})
      assert.equal(view.find(confirm),null)
    }
    assert.deepEqual(actions,[])
  } finally {await view.unmount()}
})

test('a public workstation decision is explicit, stays private after decline and can be changed later',async()=>{
  const data=freshSnapshot()
  const account='viewer-a'
  data.presence!.publicDecision={account,pending:true}
  const {host,actions}=fixture(0,input=>{
    if (input.type!=='setPresence') throw Error('Unexpected action')
    data.presence={...data.presence!,publicDecision:{account,pending:false},enabled:input.enabled,shareName:input.enabled}
    return {...data,revision:++data.revision}
  },()=>data)
  const view=await mount(panel,{host})
  try {
    await view.select(picker,'project:'+project.id)
    const decline={type:'Button' as const,text:'Keep private'}
    assert.ok(view.find({text:/example\/studio’s public Git history/}))
    assert.equal(view.find({type:'Box',text:'Connected '+machines[0].name}),null)
    assert.deepEqual(actions,[])
    await view.press(decline)
    assert.deepEqual(actions[0],{type:'setPresence',repository:target,enabled:false,publicAccount:account})
    await view.select(picker,'all')
    await view.select(picker,'project:'+project.id)
    assert.equal(view.find(decline),null)
    await view.press(share)
    await view.press(confirm)
    assert.deepEqual(actions[1],{type:'setPresence',repository:target,enabled:true,shareName:machines[0].name,
      shareBranches:true,publicAccount:account})
    await view.press({text:'Manage sharing'})
    await view.press({text:'Stop sharing'})
    assert.deepEqual(actions[2],{type:'setPresence',repository:target,enabled:false})
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('the selected roster excludes passive reports for another origin or another checkout of the same origin',async()=>{
  for (const mismatch of [{repository:'example/other'},{projectId:'other-checkout'}]) {
    const {host,shared,remote,actions}=fixture(0)
    Object.assign(shared,mismatch)
    const view=await mount(panel,{host})
    try {
      await view.select(picker,'project:'+project.id)
      assert.equal(view.find({type:'Text',text:remote.name}),null)
      assert.equal(view.find({type:'Text',text:remote.branch}),null)
      assert.equal(view.find({type:'Progress'}),null)
      assert.ok(view.find({text:'Peer workstation reports unavailable.'}))
      assert.deepEqual(actions,[])
    } finally {await view.unmount()}
  }
})
