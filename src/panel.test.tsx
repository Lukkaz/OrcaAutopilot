import { assert, mockHost, mount, mountWorker, test } from 'orca/testing'
import {branchDetails} from './branch-progress-test-helpers'
import { mock } from 'node:test'
import { register } from './worker'
import type { DashboardAction, DashboardSnapshot, DashboardTask, OperatorIntent, OverviewProject, ProjectInventory, TaskRepository } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import * as panel from './panel'

function hasIssueStatus(view:Awaited<ReturnType<typeof mount>>) {
  const status=/^(Issue closure estimate expired|Repository observation is stale|Waiting for repository evidence|Next branch milestone: Open a pull request|Issue estimate paused|Waiting for issue closure evidence|Verify the pull request closes this issue)$/
  return view.find({type:'Text',text:status}) || branchDetails(view).some(([caption])=>status.test(caption))
}

function metricMarkup(view:Awaited<ReturnType<typeof mount>>,label:string) {
  const node=view.findAll({type:'Markdown'}).find(node=>String(node.props.content).includes('>'+label+'<h3>'))
  assert.ok(node,label+' metric missing')
  return String(node.props.content)
}

const projectSelect = {type:'Select' as const, label:'Orca project'}
const projectField = {type:'Input' as const, label:'Search all projects'}
const projectOption = (name:string) => ({type:'ListItem' as const, label:name})
const workFilter = {type:'Tabs' as const, label:'Repository work'}
const activityButton = {type:'Button' as const, text:'Activity'}
const backToDashboard = {text:'Back to dashboard'}

const operatorRepo={projectId:'one',fullName:'studio/tools',nodeId:'studio-tools-node'}

function operatorCommands() {
  let selection:{binding:string;repository:TaskRepository|null}|undefined
  return {
    select(value:{binding:string;repository:TaskRepository|null}) { selection=value; return null },
    async open(view:Awaited<ReturnType<typeof mount>>,kind:OperatorIntent['kind']) {
      assert.ok(selection?.repository,'the active panel must bind a verified repository before opening an operator command')
      const intent={kind,repository:selection.repository,binding:selection.binding,token:crypto.randomUUID(),expiresAt:Date.now()+60_000}
      await view.post('operator.open',intent)
      return intent
    }
  }
}

async function chooseProject(view:Awaited<ReturnType<typeof mount>>, name:string) {
  const options = view.find(projectSelect)?.props.options as {value:string;label:string}[]
  const option = options.find(item=>item.label===name)
  if (!option) throw new Error('Project missing from dropdown: '+name)
  await view.select(projectSelect,option.value)
}

const local = {id:'one', name:'Example', kind:'git' as const, local:true, hidden:false, workspaces:3, working:2, waiting:1, partial:false}
const inventory: ProjectInventory = { projects:[{...local,localWorking:2}], nativeSessions:[], partial:false }
const fresh: DashboardSnapshot = {
  revision: 1, repositories: [{ id: 'one', name: 'Example' }], repositoryId: 'one',
  onboarded: false, mode: 'observe', settingsEditable: false, status: 'Idle', readiness: [], permissions: [],
  modes: [], controls: [], tasks: [], activity: [], audit: []
}

function ordinary(repository='studio/tools'):RepositoryActivity {
  const pull={number:144,title:'Restore Windows cache',url:'https://github.com/'+repository+'/pull/144',author:'mira',
    head:'a'.repeat(40),base:'main',draft:false,merged:false,review:'APPROVED',reviewers:['dan'],checks:'SOME_SKIPPED',
    checkNote:'1 skipped',issues:[12],overlaps:[145],pathsPartial:true}
  return {repository,base:'main',observedAt:Date.now(),partial:false,mergeQueueDepth:0,openPullTotal:1,mergedPullTotal:1,
    pulls:[pull,{...pull,number:100,url:'https://github.com/'+repository+'/pull/100',title:'Merged build fix',merged:true}],
    issues:[{number:12,title:'Fix Windows cache',url:'',assignees:['mira'],labels:['working']},
      {number:23,title:'Inspect runner image',url:'',assignees:['jules'],labels:['taken']},
      {number:24,title:'Backlog',url:'',assignees:[],labels:['ready']}]}
}

test('demand profile uses the selected scope and sleeps while hidden',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const calls={overview:0,repository:0}
    const scopes:unknown[]=[]
    const activity=ordinary()
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':()=>inventory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.overview':input=>{calls.overview++;scopes.push(input);return {observedAt:now,partial:false,projects:[
        {projectId:local.id,repository:activity.repository,repositoryActivity:activity,tasks:[],claims:[],stations:[],
          sources:{tasks:'current',claims:'current',stations:'current'}}]}},
      'dashboard.repositoryActivity':()=>{calls.repository++;return activity}
    }})})
    const mounted={...calls}
    async function minute() {
      for (let tick=0;tick<6;tick++) {
        now+=10_000
        await view!.post('dashboard.inventoryChanged',inventory)
      }
    }
    await minute()
    const watched={overview:calls.overview-mounted.overview,repository:calls.repository-mounted.repository}
    await view.setVisible(false)
    const beforeHidden={...calls}
    await minute()
    const hidden={overview:calls.overview-beforeHidden.overview,repository:calls.repository-beforeHidden.repository}
    assert.deepEqual({mounted,watched,hidden},{mounted:{overview:1,repository:1},watched:{overview:1,repository:1},hidden:{overview:0,repository:0}})
    assert.deepEqual(scopes,[{projectId:local.id},{projectId:local.id}])
    await view.setVisible(true)
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(calls.overview,3)
    await view.press({label:'Refresh'})
    assert.deepEqual(scopes.at(-1),{projectId:local.id,refresh:true})
  } finally {Date.now=clock;await view?.unmount()}
})

test('visible native work keeps one-minute refresh when repository history is partial and no PR has opened',async()=>{
  const clock=Date.now
  let now=clock(),reads=0
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity={...ordinary(),pulls:[],partial:true}
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':()=>inventory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.repositoryActivity':()=>activity,
      'dashboard.overview':()=>{reads++;return {observedAt:now,partial:true,projects:[{projectId:local.id,repository:activity.repository,
        repositoryActivity:activity,claims:[],tasks:[],stations:[],sources:{tasks:'partial',claims:'current',stations:'current'}}]}}
    }})})
    assert.equal(reads,1)
    now+=59_999
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(reads,1)
    now++
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(reads,2)
  } finally {Date.now=clock;await view?.unmount()}
})

test('explicit selection reads the requested project before startup focus settles',async()=>{
  let release!:()=>void
  const focus=new Promise<void>(resolve=>{release=resolve})
  const reads:string[]=[]
  const second={...local,id:'two',name:'Second'}
  const view=await mount(panel,{visible:false,host:mockHost({requests:{
    'dashboard.inventory':()=>({...inventory,projects:[local,second]}),
    'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.workspaceProject':async()=>{await focus;return local.id},
    'dashboard.overview':()=>({observedAt:Date.now(),projects:[],partial:false}),
    'dashboard.repositoryActivity':({projectId})=>{reads.push(projectId);return ordinary()}
  }})})
  try {
    const opening=view.setVisible(true)
    await new Promise<void>(resolve=>setImmediate(resolve))
    const wake=view.post('dashboard.inventoryWake',null)
    await new Promise<void>(resolve=>setImmediate(resolve))
    const selection=chooseProject(view,'Second')
    await new Promise<void>(resolve=>setImmediate(resolve))
    const immediate=[...reads]
    release()
    await Promise.all([opening,wake,selection])
    assert.deepEqual(immediate,['two'])
    assert.ok(view.find({text:/Restore Windows cache/}))
    assert.equal(view.valueOf(projectSelect),'project:two')
    assert.deepEqual(reads,['two'])
  } finally {release();await view.unmount()}
})

test('workspace activity stays scoped across GitHub failure, remote Git and folders',async()=>{
  const remote={...local,id:'remote',name:'Remote',local:false}
  const folder={...local,id:'folder',name:'Notes',kind:'folder' as const,workspaceLabels:['Design notes']}
  const projects=[{...local,working:null,waiting:null,partial:true,workspaceLabels:['fix/sidebar']},remote,folder]
  const nativeSessions=[{projectId:'remote',workspaceId:'w',workspaceName:'Build',local:false,branch:'release-test',
    provider:'codex',state:'working' as const,terminalId:null,title:null}]
  const reads:string[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:true,nativeSessions}),
    'dashboard.get':()=>fresh,'dashboard.workspaceProject':()=>null,
    'dashboard.overview':()=>({observedAt:Date.now(),projects:[],partial:false}),
    'dashboard.repositoryActivity':({projectId})=>{reads.push(projectId);throw new Error('GitHub offline')}
  }})})
  try {
    await view.select(projectSelect,'project:one')
    assert.ok(view.find({type:'Text',text:/fix\/sidebar/}))
    assert.ok(view.find({type:'Text',text:/GitHub offline/}))
    await view.select(projectSelect,'project:remote')
    assert.ok(view.find({type:'Text',text:/release-test.*working/}))
    assert.equal(view.find({text:/fix\/sidebar/}),null)
    await view.select(projectSelect,'project:folder')
    assert.ok(view.find({type:'Text',text:/Design notes/}))
    assert.equal(view.find({text:/release-test/}),null)
    await view.press(activityButton)
    assert.ok(view.find({type:'Text',text:/Design notes/}))
    assert.deepEqual(reads,['one'])
  } finally {await view.unmount()}
})

test('a hidden mount defers discovery and a quiet selected project waits five minutes between reads',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity={...ordinary(),pulls:[],issues:[]}
    const directory:ProjectInventory={...inventory,projects:[{...local,working:0,waiting:0}],localStation:{name:'Desktop',at:now}}
    const calls={overview:0,work:0,get:0,back:0}
    const host=mockHost({requests:{
      'dashboard.inventory':()=>directory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.get':()=>{calls.get++;return fresh},
      'dashboard.takeTasksReturn':()=>{calls.back++;return null},
      'dashboard.overview':()=>{calls.overview++;return {observedAt:now,partial:false,projects:[{projectId:'one',repository:activity.repository,
        claims:[],tasks:[],sources:{stations:'current',tasks:'current',claims:'current'},localInstallation:'owner',
        stations:[{id:'owner',name:'Desktop',at:now,assigned:0,branches:[]}]}]}},
      'dashboard.repositoryActivity':()=>{calls.work++;return activity}
    }})
    view=await mount(panel,{host,visible:false})
    await view.post('dashboard.inventoryWake',null)
    assert.deepEqual(calls,{overview:0,work:0,get:0,back:0})
    await view.setVisible(true)
    assert.deepEqual(calls,{overview:1,work:1,get:1,back:1})
    await view.post('dashboard.inventoryWake',null)
    assert.deepEqual(calls,{overview:1,work:1,get:1,back:1})
    now+=299_999
    await view.post('dashboard.inventoryChanged',directory)
    assert.equal(calls.work,1)
    now++
    await view.post('dashboard.inventoryChanged',directory)
    assert.deepEqual(calls,{overview:2,work:2,get:1,back:1})
    now+=60_000
    await view.post('dashboard.inventoryChanged',{...directory,nativeSessions:[{projectId:'one',workspaceId:'w',workspaceName:'w',
      terminalId:'t',local:true,title:'Build',branch:'build',state:'working',provider:'codex'}]})
    assert.deepEqual(calls,{overview:3,work:3,get:1,back:1})
    await view.select(projectSelect,'all')
    now+=300_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.deepEqual(calls,{overview:5,work:3,get:1,back:1})
  } finally {Date.now=clock;await view?.unmount()}
})

test('deep issue refresh is demand-driven, coalesces repeated presses and keeps the expanded row',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  let release:(()=>void)|undefined
  try {
    const activity=ordinary()
    const issuePage={viewerId:'viewer',repositoryId:'origin',total:12,after:'five'}
    const issues=Array.from({length:12},(_,i)=>({...activity.issues[0],title:'Issue '+(i+1),number:i+1}))
    Object.assign(activity,{issuePage,issues:issues.slice(0,5)})
    const after:string[]=[]
    const flags:{overview:unknown[];get:unknown[];work:unknown[]}={overview:[],get:[],work:[]}
    let enter!:()=>void
    const started=new Promise<void>(resolve=>{enter=resolve})
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.workspaceProject':()=>local.id,'dashboard.inventory':()=>inventory,
      'dashboard.get':input=>{flags.get.push(input);return fresh},
      'dashboard.overview':input=>{flags.overview.push(input);return {observedAt:now,partial:false,projects:[]}},
      'dashboard.repositoryActivity':input=>{flags.work.push(input);return activity},
      'dashboard.issuePage':async input=>{
        after.push(input.after)
        if (after.length===2) {enter();await new Promise<void>(r=>{release=r})}
        return {repository:activity.repository,issuePage:{...issuePage,after:null},issues:issues.slice(5)}
      }
    }})})
    await view.select(workFilter,'issues')
    await view.press({text:'Next items'})
    const row={type:'ListItem' as const,text:/^#6 Issue 6/}
    await view.press(row)
    now+=60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.deepEqual(after,['five'])
    const refreshing=view.press({label:'Refresh'})
    const repeat=view.press({label:'Refresh'})
    await started
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.ok(view.find({type:'Spinner',label:'Refreshing'}))
    assert.equal(view.find({type:'IconButton',label:'Refresh'}),null)
    release!()
    await Promise.all([refreshing,repeat])
    assert.equal(view.find({type:'Spinner',label:'Refreshing'}),null)
    assert.equal(view.find({type:'IconButton',label:'Refresh'})?.disabled,false)
    assert.deepEqual(after,['five','five'])
    assert.deepEqual(flags.work,[{projectId:'one'},{projectId:'one'},{projectId:'one',refresh:true}])
    assert.deepEqual(flags.overview,flags.work)
    assert.deepEqual(flags.get,[{},{refresh:true}])
    assert.ok(view.find(row)?.props.current)
    assert.ok(view.find({text:'Issues, results 6 to 10 of 12'}))
  } finally {release?.();Date.now=clock;await view?.unmount()}
})

test('scoped worker overview supplies peer stations while one full repository read supplies exact issue paging',async()=>{
  const repository='studio/tools'
  const activity=ordinary(repository)
  const issues=Array.from({length:47},(_,i)=>({...activity.issues[0],title:'Item '+i,number:i+1}))
  const issuePage={total:47,after:'page2',repositoryId:'R',viewerId:'V'}
  Object.assign(activity,{issuePage,openIssueTotal:47,issues:issues.slice(0,40)})
  const calls={activity:0,pages:0}
  const unexpected=():never=>{throw Error('Unexpected adapter call')}
  let runtime!:ReturnType<typeof register>
  const worker=await mountWorker({default(orca){runtime=register(orca,{
    origin:async path=>{assert.equal(path,'selected');return repository},
    presenceIdentity:async()=>({nodeId:'R',account:'V',visibility:'private',writable:true}),presence:async()=>[{id:'peer',name:'Studio Peer',assigned:0,at:Date.now()}],
    repositoryActivity:async repo=>{assert.equal(repo,repository);calls.activity++;return activity},
    issuePage:async input=>{assert.deepEqual(input,{projectId:'one',repository,repositoryId:'R',viewerId:'V',after:'page2'})
      calls.pages++;return {repository,issuePage:{...issuePage,after:null},issues:issues.slice(40)}},
    github:unexpected,policy:unexpected,engine:unexpected,identity:unexpected,cliAgents:unexpected,ledger:unexpected,
    prepare:unexpected,designate:unexpected,createIssue:unexpected,verify:unexpected
  })},deactivate:()=>runtime.close()},{host:mockHost({capabilities:['workspace:read','storage:own'],results:{
    'project.list':{truncated:false,projects:[{id:'one',name:'Example',kind:'git',hostId:'local',path:'selected'},
      {id:'other',name:'Other',kind:'git',hostId:'local',path:'other'}]}
  }})})
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.workspaceProject':()=>'one','dashboard.inventory':()=>inventory,
      'dashboard.get':()=>({...fresh,repositoryId:'other',status:'Running'}),
      'dashboard.overview':async input=>{
        assert.equal(input?.projectId,'one')
        const result=await worker.request('dashboard.overview',input)
        assert.deepEqual(result.projects.map(p=>p.projectId),['one'])
        assert.equal(result.projects[0].repositoryActivity,undefined)
        return result
      },
      'dashboard.repositoryActivity':input=>worker.request('dashboard.repositoryActivity',input),
      'dashboard.issuePage':input=>worker.request('dashboard.issuePage',input)
    }})})
    assert.ok(view.find({type:'Box',text:'Connected Studio Peer'}))
    await view.select(workFilter,'issues')
    assert.ok(view.find({type:'Tab',label:'Issues 47'}))
    for(let i=0;i<8;i++) await view.press({text:'Next items'})
    assert.ok(view.find({text:'Issues, results 41 to 45 of 47'}))
    assert.deepEqual(calls,{activity:1,pages:1})
  } finally {await view?.unmount();await worker.deactivate()}
})

test('a visible panel resumes worker inventory and scoped observations after seven hidden minutes',async()=>{
  const unexpected=():never=>{throw Error('Unexpected adapter call')}
  const calls={inventory:0,overview:0,activity:0}
  const host=mockHost({capabilities:['workspace:read','agent:read','storage:own'],results:{
    'project.list':{truncated:false,projects:[{id:'one',name:'Example',kind:'git',hostId:'local',path:'selected'}]},
    'workspace.list':{truncated:false,workspaces:[{id:'w',name:'work',path:'selected',kind:'worktree',branch:'release',
      project:'Example',projectId:'one',hostId:'local'}]},
    'agents.list':{agents:[]}
  }})
  const clock=mock.timers
  clock.enable({apis:['Date','setInterval'],now:Date.now()})
  let runtime!:ReturnType<typeof register>
  const worker=await mountWorker({default(orca){runtime=register(orca,{
    origin:async()=>'studio/tools',observationIdentity:async()=>({nodeId:'R',account:'V',visibility:'private',writable:true}),
    repositoryActivity:async()=>{calls.activity++;return ordinary()},
    github:unexpected,policy:unexpected,engine:unexpected,identity:unexpected,cliAgents:unexpected,ledger:unexpected,
    prepare:unexpected,designate:unexpected,createIssue:unexpected,verify:unexpected
  })},deactivate:()=>runtime.close()},{host})
  let view:Awaited<ReturnType<typeof mount>>|undefined
  let enter!:()=>void,release!:()=>void,holdInventory=false
  const entered=new Promise<void>(r=>{enter=r}),pending=new Promise<void>(r=>{release=r})
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.workspaceProject':()=>'one','dashboard.get':()=>fresh,
      'dashboard.inventory':async()=>{
        calls.inventory++
        if (holdInventory) {enter();await pending}
        return worker.request('dashboard.inventory')
      },
      'dashboard.overview':input=>{calls.overview++;assert.equal(input?.projectId,'one');return worker.request('dashboard.overview',input)},
      'dashboard.repositoryActivity':input=>worker.request('dashboard.repositoryActivity',input)
    }})})
    async function beat() {
      const start=worker.posts.length
      clock.tick(30_000)
      const wake=worker.posts.slice(start).find(p=>p.event==='dashboard.inventoryWake')
      assert.ok(wake)
      await view!.post('dashboard.inventoryWake',null)
    }
    assert.deepEqual(calls,{inventory:1,overview:1,activity:1})
    const workspaceReads=()=>host.callsOf('agents.list').length
    assert.equal(workspaceReads(),1)
    await view.setVisible(false)
    for(let i=0;i<14;i++) await beat()
    assert.deepEqual(calls,{inventory:1,overview:1,activity:1})
    assert.equal(workspaceReads(),1)
    await view.setVisible(true)
    holdInventory=true
    const waking=beat()
    await entered
    const duplicate=view.post('dashboard.inventoryWake',null)
    release()
    await Promise.all([waking,duplicate])
    assert.deepEqual(calls,{inventory:2,overview:2,activity:2})
    assert.equal(workspaceReads(),2)
    assert.ok(view.find({type:'ListItem',text:/Restore Windows cache/}))
  } finally {release();await view?.unmount();await worker.deactivate();clock.reset()}
})

test('unmount fences an unfinished refresh before it can request a continuation',async()=>{
  const activity=ordinary()
  const issuePage={viewerId:'viewer',repositoryId:'origin',total:7,after:'five'}
  const issues=Array.from({length:7},(_,i)=>({...activity.issues[0],number:i+1}))
  Object.assign(activity,{issuePage,issues:issues.slice(0,5)})
  let enter!:()=>void, release!:()=>void, pages=0
  const started=new Promise<void>(r=>{enter=r}), pending=new Promise<void>(r=>{release=r})
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>fresh,'dashboard.workspaceProject':()=>local.id,'dashboard.inventory':()=>inventory,
    'dashboard.overview':()=>({observedAt:Date.now(),partial:false,projects:[]}),
    'dashboard.repositoryActivity':async ({refresh})=>{if (refresh) {enter();await pending} return activity},
    'dashboard.issuePage':()=>{pages++;return {repository:activity.repository,issuePage:{...issuePage,after:null},issues:issues.slice(5)}}
  }})})
  await view.select(workFilter,'issues')
  await view.press({text:'Next items'})
  const refreshing=view.press({label:'Refresh'})
  await started
  await view.unmount()
  release()
  await refreshing
  assert.equal(pages,1)
})

test('a late wake inventory resumes the current scope and cannot scan a project after unmount',async()=>{
  const clock=Date.now
  let now=clock()
  Date.now=()=>now
  let resolveInventory:(()=>void)|undefined
  let hold=false,works=0
  const scopes:unknown[]=[]
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.workspaceProject':()=>local.id,'dashboard.get':()=>fresh,
      'dashboard.inventory':async()=>{if (hold) await new Promise<void>(r=>{resolveInventory=r});return inventory},
      'dashboard.overview':input=>{scopes.push(input);return {observedAt:now,partial:false,projects:[]}},
      'dashboard.repositoryActivity':()=>{works++;return ordinary()}
    }})})
    hold=true
    now+=420_000
    const wake=view.post('dashboard.inventoryWake',null)
    await new Promise(r=>setTimeout(r,0))
    const switching=view.select(projectSelect,'all')
    await new Promise(r=>setTimeout(r,0))
    resolveInventory!()
    await Promise.all([switching,wake])
    assert.deepEqual(scopes,[{projectId:'one'},{}])
    assert.equal(works,1)
    now+=420_000
    const closing=view.post('dashboard.inventoryWake',null)
    await new Promise(r=>setTimeout(r,0))
    await view.unmount()
    view=undefined
    resolveInventory!()
    await closing
    assert.deepEqual(scopes,[{projectId:'one'},{}])
  } finally {resolveInventory?.();Date.now=clock;await view?.unmount()}
})

test('inventory heartbeats repaint goal minutes and checklist expiry without extending cached evidence',async()=>{
  const clock=Date.now
  const observedAt=clock()
  let now=observedAt, renders=0
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity={...ordinary(),pulls:[]}
    Object.assign(activity.issues[0],{subIssues:{completed:1,total:2},goalEta:now+90_000})
    const directory:ProjectInventory={...inventory,nativeSessions:[{projectId:'one',workspaceId:'w',workspaceName:'Work',title:'Work',terminalId:'t',local:true,
      branch:'release',state:'working' as const,provider:'codex',linkedIssue:{repository:activity.repository,number:12}}]}
    view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':()=>directory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.repositoryActivity':()=>activity,'dashboard.overview':()=>({observedAt:now,partial:false,projects:[]})
    }})})
    async function tick(offset:number, repaint:boolean) {
      const before=renders
      now=observedAt+offset
      await view!.post('dashboard.inventoryChanged',directory)
      assert.equal(renders-before,repaint?1:0)
    }
    assert.ok(view.find({text:'Issue closure ETA 2 min left'}))
    await tick(29_999,false)
    await tick(30_000,true)
    assert.ok(view.find({text:'Issue closure ETA 1 min left'}))
    await tick(90_000,true)
    assert.ok(hasIssueStatus(view))
    await tick(719_999,true) // Delivery has expired even though the branch evidence has a longer lifetime.
    assert.ok(view.find({type:'Progress',label:/whole issue/}))
    await tick(720_000,true)
    assert.equal(view.find({type:'Progress',label:/whole issue/}),null)
    await tick(721_000,false)
  } finally {Date.now=clock;await view?.unmount()}
})

test('an exact PR head updates the calendar estimate and expires stage evidence when the goal issue is outside the first window',async()=>{
  const clock=Date.now
  const at=clock()
  let now=at
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity=ordinary()
    activity.issues=[]
    Object.assign(activity.pulls[0],{headRefName:'release',headRepository:activity.repository,branchIssue:52,
      goalForecast:{eta:at+90_000,percentComplete:38,samples:7}})
    const directory:ProjectInventory={...inventory,nativeSessions:[{projectId:'one',workspaceId:'w',workspaceName:'Work',title:'Work',
      terminalId:'t',local:true,branch:'release',state:'working',provider:'codex'}]}
    let reads=0
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':()=>directory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.repositoryActivity':()=>{reads++;return activity},'dashboard.overview':()=>({observedAt:now,partial:false,projects:[]})
    }})})
    assert.ok(view.find({text:'Issue closure ETA 2 min left'}))
    now+=30_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(view.find({text:'Issue closure ETA 1 min left'}))
    assert.equal(reads,1)
    now=at+12*60_000-1
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(view.find({type:'Text',text:'release'}))
    now++
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(view.find({type:'Text',text:'release'}))
    assert.ok(hasIssueStatus(view))
    assert.equal(reads,2)
  } finally {Date.now=clock;await view?.unmount()}
})

test('unchanged heartbeats tick first PR, scoped merge and native-turn clocks independently',async()=>{
  const clock=Date.now
  const at=clock()
  let now=at
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const ordinaryActivity=ordinary()
    const linkedIssue={repository:ordinaryActivity.repository,number:12}
    const scopedPull={...ordinaryActivity.pulls[0],number:7,headRefName:'delivery',headRepository:ordinaryActivity.repository,
      branchIssue:12,issues:[12],merged:false,goalForecast:{eta:at+180_000,percentComplete:50,samples:6},
      prMergeForecast:{prOpenedAt:at-60_000,eta:at+75_000,samples:6,etaLow:at+40_000,etaHigh:at+210_000}}
    const activity={...ordinaryActivity,pulls:[],observedAt:at,partial:true,openPullTotal:50,
      firstPrForecasts:[{projectId:'one',branch:'feature',startedAt:at-90_000,eta:at+90_000,observedAt:at,samples:8}],
      verifiedLinkedPulls:[{projectId:'one',workspaceId:'linked',branch:'delivery',pull:scopedPull}]}
    const session={projectId:'one',workspaceName:'Work',title:'Work',local:true,state:'working' as const,provider:'codex'}
    const explicit={linkedPR:7}
    const directory:ProjectInventory={...inventory,nativeSessions:[
      {...session,workspaceId:'first',terminalId:'a',branch:'feature'},
      {...session,...explicit,workspaceId:'linked',terminalId:'b',branch:'delivery',linkedIssue},
      {...session,workspaceId:'turn',terminalId:'c',branch:'scratch',forecast:{observedAt:at-11*60_000,finishAt:at+90_000,samples:10,percentRemaining:50},
        forecastRange:{etaLow:at+30_000,etaHigh:at+210_000}}]}
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':()=>directory,'dashboard.workspaceProject':()=>local.id,
      'dashboard.repositoryActivity':()=>activity,'dashboard.overview':()=>({observedAt:now,partial:false,projects:[]})
    }})})
    assert.ok(branchDetails(view).flat().includes('PR merge ETA 2 min left'))
    assert.ok(view.find({text:'Issue closure ETA 3 min left'}))
    assert.ok(view.find({text:'First PR ETA 2 min left'}))
    assert.ok(view.find({text:'≈ 2 min left'}))
    assert.ok(branchDetails(view).flat().some(line=>/^Observed turn range/.test(line)))
    assert.equal(view.find({type:'Text',text:/^Observed turn range/}),null)
    assert.ok(branchDetails(view).flat().includes('Range 1 min–4 min left'))
    assert.equal(view.find({type:'Progress',label:/current turn/i})?.props.value,94)
    assert.equal(view.find({type:'Progress',label:/first PR/i})?.props.value,50)
    now=at+11_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(branchDetails(view).flat().includes('Range under 1 min–3 min left'))
    assert.ok(branchDetails(view).flat().includes('PR merge ETA 2 min left'))
    now=at+15_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(branchDetails(view).flat().includes('PR merge ETA 1 min left'))
    assert.ok(view.find({text:'First PR ETA 2 min left'}))
    now=at+30_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(branchDetails(view).flat().includes('PR merge ETA 1 min left'))
    assert.ok(view.find({text:'Issue closure ETA 3 min left'}))
    assert.ok(view.find({text:'First PR ETA 1 min left'}))
    assert.ok(view.find({text:'≈ 1 min left'}))
    assert.equal(view.find({type:'Progress',label:/current turn/i})?.props.value,96)
    now=at+60_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.equal(view.find({type:'Progress',label:/current turn/i}),null)
    assert.ok(branchDetails(view).flat().includes('Current turn · Waiting for agent to finish') || view.find({text:'Waiting for agent to finish'}))
    assert.ok(!branchDetails(view).flat().some(line=>/^Observed turn range/.test(line)))
    now=at+75_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(branchDetails(view).flat().includes('PR merge estimate expired') || view.find({text:'PR merge estimate expired'}))
    assert.ok(view.find({text:'First PR ETA 1 min left'}))
    now=at+90_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(branchDetails(view).flat().includes('First PR estimate expired') || view.find({text:'First PR estimate expired'}))
    now=at+12*60_000
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(!branchDetails(view).flat().includes('PR merge estimate expired'))
    assert.ok(!branchDetails(view).flat().includes('First PR estimate expired'))
  } finally {Date.now=clock;await view?.unmount()}
})

test('branch bars tick on an unchanged clock minute without another repository read',async()=>{
  const clock=Date.now
  const at=clock()
  for (const target of ['First PR','Current turn']) {
    let now=at,reads=0
    Date.now=()=>now
    let view:Awaited<ReturnType<typeof mount>>|undefined
    try {
      const activity=ordinary()
      const session={projectId:'one',workspaceId:'work',workspaceName:'Work',title:'Work',local:true,
        terminalId:'term',state:'working' as const,provider:'codex',branch:'scratch'}
      const directory:ProjectInventory={...inventory,nativeSessions:[session]}
      if (target==='First PR') activity.firstPrForecasts=[{projectId:'one',branch:'scratch',startedAt:at-90_000,
        observedAt:at,eta:at+90_000,samples:8}]
      else directory.nativeSessions![0].forecast={observedAt:at,finishAt:at+90_000,samples:8,percentRemaining:60}
      view=await mount(panel,{host:mockHost({requests:{
        'dashboard.get':()=>fresh,'dashboard.inventory':()=>directory,'dashboard.workspaceProject':()=>local.id,
        'dashboard.repositoryActivity':()=>{reads++;return activity},'dashboard.overview':()=>({observedAt:at,partial:false,projects:[]})
      }})})
      const bar={type:'Progress' as const,label:new RegExp(target,'i')}
      assert.equal(view.find(bar)?.props.value,target==='First PR' ? 50 : 40,target)
      now+=10_000
      await view.post('dashboard.inventoryChanged',directory)
      assert.equal(view.find(bar)?.props.value,target==='First PR' ? 56 : 47,target)
      assert.ok(view.find({text:target==='First PR' ? 'First PR ETA 2 min left' : '≈ 2 min left'}))
      assert.equal(reads,1)
    } finally {Date.now=clock;await view?.unmount()}
  }
})

test('project picker follows native focus, preserves manual All within the project and leaves its running coordinator in place',async()=>{
  const requests:string[]=[]
  let current='one'
  const other={...local,id:'two',name:'Other'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects:[local,other,{...other,id:'private',hidden:true}],partial:false}),
    'dashboard.get':()=>({...fresh,status:'Running',controls:['emergencyStop']}),
    'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.workspaceProject':({workspaceId})=>{requests.push(workspaceId ?? 'current');return current},
    'dashboard.repositoryActivity':({projectId})=>ordinary('studio/'+projectId)
  }})})
  const focus=(workspaceId?:string,branch='main')=>view.emit('workspace.changed',{context:{workspaceId,branch,displayName:'shared name',terminals:[]}})
  assert.equal(view.valueOf(projectSelect),'project:one')
  await focus('wa')
  await view.select(projectSelect,'all')
  await focus('wa','renamed')
  await focus('another-worktree-of-one')
  assert.equal(view.valueOf(projectSelect),'all')
  assert.deepEqual(requests,['current','wa','another-worktree-of-one'])
  current='two'
  await focus('wb')
  assert.equal(view.valueOf(projectSelect),'project:two')
  assert.ok(view.find({type:'Button',text:'Emergency stop · Example'}))
  assert.equal(view.host.callsOf('plugin.request').some(call=>(call as {name:string}).name==='dashboard.action'),false)
  current='private'
  await focus()
  assert.equal(view.valueOf(projectSelect),'all')
  current='two'
  await focus()
  assert.equal(view.valueOf(projectSelect),'project:two')
  await view.emit('workspace.changed',{context:null})
  assert.equal(view.valueOf(projectSelect),'all')
  await view.unmount()
})

test('workspace changes keep one active lookup and resolve only the newest pending context',async()=>{
  const projects=[local,{...local,id:'two',name:'Other'}]
  const calls:(string|undefined)[]=[]
  let release!:()=>void
  const gate=new Promise<void>(resolve=>{release=resolve})
  let active=0, peak=0, hold=false
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.workspaceProject':async({workspaceId})=>{
      calls.push(workspaceId)
      active++
      peak=Math.max(peak,active)
      try {
        if (hold) await gate
        return workspaceId==='newest' ? 'two' : 'one'
      } finally {active--}
    },
    'dashboard.repositoryActivity':()=>ordinary()
  }})})
  const focus=(id?:string)=>view.emit('workspace.changed',{context:{workspaceId:id,branch:'main',displayName:'Work',terminals:[]}})
  try {
    hold=true
    const slow=focus('slow')
    await new Promise(resolve=>setTimeout(resolve,0))
    const burst=Array.from({length:240},(_,i)=>focus(i%2===0 ? undefined : 'w'+i))
    const latest=focus('newest')
    await new Promise(resolve=>setTimeout(resolve,0))
    hold=false
    release()
    await Promise.all([slow,...burst,latest])
    assert.equal(peak,1)
    assert.deepEqual(calls,[undefined,'slow','newest'])
    assert.equal(view.valueOf(projectSelect),'project:two')
  } finally {release?.();await view.unmount()}
})

test('queued focus respects manual selection, cleared focus and panel disposal',async()=>{
  const projects=[local,{...local,id:'two',name:'Other'}]
  const calls:string[]=[]
  let rejectLookup:((reason:Error)=>void)|undefined
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.workspaceProject':({workspaceId})=>{
      calls.push(workspaceId ?? 'current')
      if (workspaceId==='slow') return new Promise<string>((_,reject)=>{rejectLookup=reject})
      return workspaceId==='queued'?'two':'one'
    },
    'dashboard.repositoryActivity':()=>ordinary()
  }})})
  const emit=(id:string|null)=>view.emit('workspace.changed',{context:id===null?null:{workspaceId:id,branch:'main',displayName:'Work',terminals:[]}})
  const turn=()=>new Promise(resolve=>setTimeout(resolve,0))
  async function queue() {
    const slow=emit('slow')
    await turn()
    const queued=emit('queued')
    await turn()
    return {slow,queued}
  }
  try {
    const manual=await queue()
    const choosing=view.select(projectSelect,'all')
    await turn()
    rejectLookup!(new Error('Obsolete workspace'))
    await Promise.all([manual.slow,manual.queued,choosing])
    assert.deepEqual(calls,['current','slow','queued'])
    assert.equal(view.valueOf(projectSelect),'all')

    await view.select(projectSelect,'project:one')
    const clear=await queue()
    const clearing=emit(null)
    await turn()
    assert.equal(view.valueOf(projectSelect),'all')
    rejectLookup!(new Error('Workspace closed'))
    await Promise.all([clear.slow,clear.queued,clearing])
    assert.deepEqual(calls,['current','slow','queued','slow'])

    const closing=await queue()
    await view.unmount()
    rejectLookup!(new Error('Panel closed'))
    await Promise.all([closing.slow,closing.queued])
    assert.deepEqual(calls,['current','slow','queued','slow','slow'])
  } finally {rejectLookup?.(new Error('Test ended'));await view.unmount()}
})

test('a hidden panel stays quiet for 90 minutes and restores current state and workspace',async()=>{
  const clock=Date.now
  let now=clock(),renders=0
  Date.now=()=>now
  const projects=[local,{...local,id:'two',name:'Other'}]
  const calls:(string|undefined)[]=[]
  const scopes:{overview:(string|undefined)[]; repository:string[]}={overview:[],repository:[]}
  let entered!:()=>void,release!:()=>void
  const waiting=new Promise<void>(resolve=>{entered=resolve})
  const gate=new Promise<void>(resolve=>{release=resolve})
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
      'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
      'dashboard.overview':input=>{scopes.overview.push(input?.projectId);return {projects:[],observedAt:now,partial:false}},
      'dashboard.workspaceProject':async({workspaceId})=>{
        calls.push(workspaceId)
        if (workspaceId!=='last') return 'one'
        entered()
        await gate
        return 'two'
      },
      'dashboard.repositoryActivity':input=>{scopes.repository.push(input.projectId);return ordinary()}
    }})})
    scopes.overview.length=scopes.repository.length=0
    await view.setVisible(false)
    const before=renders
    for (let tick=1;tick<=180;tick++) {
      now+=30_000
      await view.emit('workspace.changed',{context:{workspaceId:tick===180?'last':undefined,branch:'main',displayName:'Work',terminals:[]}})
      await view.post('dashboard.changed',{...fresh,revision:tick+1,status:tick%2?'Running':'Paused',controls:tick%2?[]:['emergencyStop']})
      await view.post('dashboard.inventoryChanged',{projects:[{...local,name:'Example '+tick},projects[1]],partial:false})
      await view.post('dashboard.inventoryWake',null)
    }
    assert.deepEqual(calls,[undefined])
    assert.equal(renders,before)
    await view.post('dashboard.changed',{...fresh,revision:1,controls:[]})
    const reveal=view.setVisible(true)
    await new Promise<void>(resolve=>setImmediate(resolve))
    assert.deepEqual(calls,[undefined,'last'])
    assert.ok((view.find(projectSelect)!.props.options as {label:string}[]).some(p=>p.label==='Example 180'))
    assert.ok(view.find({text:'Emergency stop'}))
    const waking=view.post('dashboard.inventoryWake',null)
    await waiting
    await new Promise(resolve=>setTimeout(resolve,0))
    assert.deepEqual(scopes,{overview:[],repository:[]})
    release()
    await Promise.all([reveal,waking])
    await new Promise(resolve=>setTimeout(resolve,0))
    assert.deepEqual(scopes,{overview:['two'],repository:['two']})
    assert.deepEqual(calls,[undefined,'last'])
    assert.equal(view.valueOf(projectSelect),'project:two')
    assert.ok(view.find({text:'Emergency stop · Example'}))
    assert.deepEqual(view.errors,[])
  } finally {release();Date.now=clock;await view?.unmount()}
})

test('a hidden paired selection retains its last caption through a rename and disconnect without repainting',async()=>{
  const paired={...local,id:'paired:atlas',name:'Atlas',sharedServer:'Studio',local:false,folderLabel:'atlas'}
  let directory:ProjectInventory={projects:[paired],partial:false}
  let renders=0
  const view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>fresh,'dashboard.workspaceProject':()=>null,
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1})
  }})})
  try {
    await view.select(projectSelect,'project:'+paired.id)
    await view.setVisible(false)
    const before=renders
    for (const name of ['Atlas north','Atlas release']) {
      directory={projects:[{...paired,name}],partial:false}
      await view.post('dashboard.inventoryChanged',directory)
    }
    directory={projects:[],partial:true,directoryPartial:true}
    await view.post('dashboard.inventoryChanged',directory)
    assert.equal(renders,before)
    await view.setVisible(true)
    assert.ok(view.find({text:'Atlas release is unavailable on Studio.'}))
    assert.equal(view.valueOf(projectSelect),'project:'+paired.id)
    assert.equal(view.find(projectSelect)?.props.placeholder,'Atlas release (Studio · atlas)')
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('repository identity changes while hidden defer rendering and refresh the current origin on resume',async()=>{
  const initial:DashboardSnapshot={...fresh,status:'Running',issueRepository:{projectId:local.id,fullName:'studio/tools',nodeId:'old'}}
  let renders=0,reads=0
  const view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory,'dashboard.get':()=>initial,'dashboard.workspaceProject':()=>local.id,
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.repositoryActivity':()=>{reads++;return ordinary()}
  }})})
  try {
    await view.setVisible(false)
    const before=renders,previousReads=reads
    for (let i=1;i<=3;i++) await view.post('dashboard.changed',{...initial,revision:i+1,
      controls:['emergencyStop'],issueRepository:{...initial.issueRepository!,nodeId:'new-'+i}})
    assert.equal(renders,before)
    assert.equal(reads,previousReads)
    await view.setVisible(true)
    assert.equal(reads,previousReads+1)
    await view.post('dashboard.inventoryWake',null)
    assert.equal(reads,previousReads+1)
    assert.ok(view.find({text:'Emergency stop'}))
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('an unavailable workspace lookup preserves manual browsing through inventory retry',async()=>{
  let available=true
  const projects=[local,{...local,id:'two',name:'Other'}]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),
    'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.workspaceProject':()=>{if (!available) throw new Error('Disconnected'); return 'one'},
    'dashboard.repositoryActivity':({projectId})=>ordinary('studio/'+projectId)
  }})})
  await view.select(projectSelect,'project:two')
  available=false
  await view.emit('workspace.changed',{context:{branch:'main',displayName:'Studio',terminals:[]}})
  assert.equal(view.valueOf(projectSelect),'project:two')
  available=true
  await view.post('dashboard.inventoryChanged',{projects,partial:false})
  assert.equal(view.valueOf(projectSelect),'project:two')
  await view.unmount()
})

test('manual selection supersedes a pending native lookup and an out-of-order lookup cannot switch back',async()=>{
  const deferred=new Map<string,(id:string)=>void>()
  const projects=[local,{...local,id:'two',name:'Other'}]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),
    'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.workspaceProject':({workspaceId})=>!workspaceId ? 'one' : workspaceId==='fast' ? 'two' :
      new Promise<string>(resolve=>deferred.set(workspaceId,resolve)),
    'dashboard.repositoryActivity':({projectId})=>ordinary('studio/'+projectId)
  }})})
  const focus=(id:string)=>view.emit('workspace.changed',{context:{workspaceId:id,branch:'main',displayName:'Studio',terminals:[]}})
  const slow=focus('slow')
  await new Promise(resolve=>setTimeout(resolve,0))
  const fast=focus('fast')
  await new Promise(resolve=>setTimeout(resolve,0))
  deferred.get('slow')!('one')
  await Promise.all([slow,fast])
  assert.equal(view.valueOf(projectSelect),'project:two')
  const later=focus('later')
  await new Promise(resolve=>setTimeout(resolve,0))
  const manual=view.select(projectSelect,'all')
  await new Promise(resolve=>setTimeout(resolve,0))
  deferred.get('later')!('one')
  await Promise.all([later,manual])
  assert.equal(view.valueOf(projectSelect),'all')
  await view.unmount()
})

test('All exposes the unified pipeline directly and project selection opens item actions and counts',async()=>{
  const activity=ordinary()
  activity.pulls[0].baseStatus='conflict'
  activity.pulls[0].updatedAt=10
  const project:OverviewProject={projectId:local.id,repository:activity.repository,tasks:[],claims:[],stations:[],
    sources:{tasks:'current',claims:'current',stations:'current'},repositoryActivity:activity,repositoryActivityStatus:'current'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory,'dashboard.get':()=>({...fresh,repositoryId:null}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[project]}),
    'dashboard.action':()=>fresh,'dashboard.repositoryActivity':({projectId})=>{assert.equal(projectId,local.id);return activity}
  }})})
  const verify=async()=>{
    for (const [label,count] of [['Queued',2],['Active',2],['Review',1],['Merged',1]]) {
      assert.ok(metricMarkup(view,String(label)).includes('<h3>'+count+'</h3>'))
    }
    const row={type:'ListItem',text:/^#144 Restore Windows cache.*Merge conflict.*@mira/}
    await view.toggle({type:'Collapsible',label:'GitHub contributors'})
    assert.ok(view.find({type:'Row',text:/@mira\s*1 open PR/}))
    assert.equal(view.find({type:'Badge',text:'Merge conflict'})?.props.tone,'danger')
    assert.equal(view.find({text:'Approved · @dan'}),null)
    await view.press(row)
    assert.ok(view.find({type:'Row',text:'Open Orca Tasks View on GitHub'}))
    assert.equal(view.find({text:'No issue activity reported.'}),null)
    assert.equal(view.find({text:'Approve'}),null)
  }
  assert.equal(view.find({type:'Grid'}),null)
  assert.equal(view.find({label:'Other GitHub activity'}),null)
  assert.equal(view.find(workFilter),null)
  assert.ok(view.find({type:'ListItem',text:/Fix Windows cache.*Merge conflict/}))
  await chooseProject(view,'Example')
  await verify()
  assert.ok(view.find({type:'Tab',label:'Open PRs 1'}))
  assert.equal(view.find({type:'Row',text:'Live task pipeline GitHub'})?.props.justify,'between')
  assert.equal(view.find({type:'Link',text:'GitHub'})?.props.href,'https://github.com/studio/tools')
  assert.equal(view.find({type:'RelativeTime'}),null)
  await view.select(workFilter,'issues')
  assert.ok(view.find({type:'ListItem',text:/^#23 Inspect runner image.*taken.*@jules/}))
  assert.equal(view.find({text:'Approved · @dan'}),null)
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('a tracked issue owns its linked pull and partial metrics stay lower bounds',async()=>{
  const activity=ordinary()
  activity.partial=true
  activity.pulls=activity.pulls.slice(0,1)
  activity.mergedPullTotal=0
  const task:DashboardTask={id:'tracked',issue:'#12',title:'Scheduled cache fix',stage:'active',state:'IMPLEMENTING',
    retries:0,actions:[],dependencies:[],activity:[],validation:'Awaiting checkpoint'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>({...fresh,onboarded:true,observedRepository:activity.repository,tasks:[task]}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.inventory':()=>inventory,'dashboard.repositoryActivity':()=>activity
  }})})
  await chooseProject(view,'Example')
  assert.ok(view.find({text:'Scheduled cache fix'}))
  assert.equal(view.find({type:'Row',text:'Live task pipeline GitHub'})?.props.justify,'between')
  assert.equal(view.find({type:'Link',text:'GitHub'})?.props.href,'https://github.com/studio/tools')
  assert.equal(view.find({type:'Link',text:'PR #144'}),null)
  for (const label of ['Queued','Active']) assert.ok(metricMarkup(view,label).includes('<h3>2+</h3>'))
  assert.ok(view.find({text:'Working agents observed'}))
  assert.deepEqual(view.findAll({type:'Tab'}).map(option=>option.label),['Open PRs 1','Issues 3','Merged 0'])
  assert.ok(view.find({type:'ListItem',text:/^#144 Restore Windows cache/}))
  assert.equal(view.find({text:'Partial repository activity'}),null)
  await view.unmount()
})

test('project Merged metric uses the repository total independently of bounded history and completed local tasks',async()=>{
  const activity=ordinary()
  activity.mergedPullTotal=143
  activity.openPullTotal=51
  activity.partial=true
  const complete:DashboardTask={id:'done',issue:'#100',title:'Merged work',stage:'complete',state:'COMPLETE',
    pr:activity.pulls[1].url,retries:0,actions:[],dependencies:[],activity:[],validation:''}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>({...fresh,onboarded:true,observedRepository:activity.repository,tasks:[complete,{...complete,id:'also-done',issue:'#44'}]}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.inventory':()=>inventory,'dashboard.repositoryActivity':()=>activity
  }})})
  await chooseProject(view,'Example')
  assert.ok(metricMarkup(view,'Merged').includes('<h3>143</h3>'))
  assert.ok(view.find({type:'Tab',label:'Merged 143'}))
  assert.ok(view.find({type:'Tab',label:'Open PRs 51'}))
  await view.unmount()
})

test('periodic reads keep the selected tab, page and expanded issue until new activity arrives',async()=>{
  const originalNow=Date.now
  let now=originalNow()
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  let release!:(value:RepositoryActivity)=>void
  try {
    const activity=ordinary()
    activity.issues=Array.from({length:7},(_,i)=>({...activity.issues[0],number:i+1,title:'Issue title '+(i+1),updatedAt:now-i}))
    let inspect=async()=>activity
    let renders=0
    view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
      'dashboard.inventory':()=>inventory,'dashboard.get':()=>({...fresh,revision:2}),
      'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
      'dashboard.repositoryActivity':()=>inspect()
    }})})
    await chooseProject(view,'Example')
    const tabs={type:'Tabs' as const,label:'Repository work'}
    await view.select(tabs,'issues')
    await view.press({text:'Next items'})
    await view.press({type:'ListItem',text:/^#6 Issue title 6/})
    const detail={type:'Button' as const,text:'View on GitHub'}
    assert.ok(view.find(detail))
    const before=renders
    await view.post('dashboard.inventoryChanged',{...inventory})
    await view.post('dashboard.changed',{...fresh,revision:3})
    await view.post('dashboard.changed',{...fresh,revision:2,observedRepository:'another/origin',onboarded:true})
    assert.equal(renders,before)
    let start!:()=>void
    const started=new Promise<void>(resolve=>{start=resolve})
    inspect=()=>new Promise(resolve=>{release=resolve;start()})
    now+=60_000
    const reading=view.post('dashboard.inventoryChanged',inventory)
    await started
    const overlapping=view.post('dashboard.inventoryChanged',inventory)
    await new Promise(resolve=>setTimeout(resolve,0))
    assert.equal(view.valueOf(projectSelect),'project:one')
    assert.equal(view.valueOf(tabs),'issues')
    assert.ok(view.find(detail))
    assert.equal(view.find({text:/Reading repository work/}),null)
    release({...activity,issues:activity.issues.map(issue=>({...issue,title:issue.title+' updated'}))})
    await Promise.all([reading,overlapping])
    assert.ok(view.find({type:'ListItem',text:/Issue title 6 updated/}))
    assert.ok(view.find({type:'ListItem',text:/^#6 Issue title 6 updated/})?.props.current)
    assert.ok(view.find(detail))
    assert.equal(view.valueOf(tabs),'issues')
    const target={projectId:'one',fullName:activity.repository,nodeId:'sample'}
    await view.post('dashboard.changed',{...fresh,revision:4,presence:{enabled:false,target,status:'waiting',rows:[
      {id:'peer',name:'Review desktop',at:now,assigned:1}]}})
    assert.ok(view.find({type:'Box',text:'Connected Review desktop'}))
    assert.equal(view.valueOf(tabs),'issues')
    assert.ok(view.find(detail))
    assert.deepEqual(view.errors,[])
  } finally {release?.(ordinary());Date.now=originalNow;await view?.unmount()}
})

test('refresh discards old origin work immediately and fences late reads after switching away',async()=>{
  const original=ordinary()
  let inspect=async()=>original
  let directory=inventory
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>fresh,'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.repositoryActivity':()=>inspect()
  }})})
  await chooseProject(view,'Example')
  assert.ok(view.find({text:/Restore Windows cache/}))
  let release!:(a:RepositoryActivity)=>void,start!:()=>void
  const started=new Promise<void>(r=>{start=r})
  inspect=()=>{start();return new Promise(r=>{release=r})}
  const refresh=view.press({label:'Refresh'})
  await started
  const change=chooseProject(view,'All')
  release(original)
  await Promise.all([refresh,change])
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  inspect=async()=>{throw new Error('Origin unavailable')}
  await chooseProject(view,'Example')
  assert.ok(view.find({text:/Origin unavailable/}))
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  inspect=async()=>original
  await view.press({label:'Refresh'})
  await view.post('dashboard.changed',{...fresh,revision:Date.now(),onboarded:true,observedRepository:'studio/replacement'})
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  directory={partial:false,projects:[{...local,hidden:true}]}
  await view.post('dashboard.inventoryChanged',directory)
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('a late same-project read cannot restore items after inventory hides or removes the project',async()=>{
  const activity=ordinary()
  let inspect=async()=>activity
  let inventoryFailed=false
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>{if(inventoryFailed)throw new Error('Inventory read failed');return inventory},
    'dashboard.get':()=>fresh,'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.repositoryActivity':()=>inspect()
  }})})
  try {
    await chooseProject(view,'Example')
    for (const projects of [[{...local,hidden:true}],[]]) {
      assert.ok(view.find({text:/Restore Windows cache/}))
      let release!:(value:RepositoryActivity)=>void,start!:()=>void
      const started=new Promise<void>(resolve=>{start=resolve})
      inspect=()=>new Promise(resolve=>{release=resolve;start()})
      const reading=view.press({label:'Refresh'})
      await started
      const change=view.post('dashboard.inventoryChanged',{partial:false,projects})
      release(activity)
      await Promise.all([reading,change])
      assert.equal(view.find({text:/Restore Windows cache/}),null)
      inspect=async()=>activity
      await view.post('dashboard.inventoryChanged',inventory)
    }
    inventoryFailed=true
    await view.press({label:'Refresh'})
    assert.ok(view.find({text:'Inventory read failed'}))
    assert.equal(view.find({text:/Restore Windows cache/}),null)
  } finally {await view.unmount()}
})

test('a newer overview identity failure hides stale coordinator titles and repository work in both views',async()=>{
  const activity=ordinary()
  activity.observedAt=10
  const task:DashboardTask={id:'private',issue:'#9',title:'Private task',stage:'queue',state:'QUEUED',
    retries:0,actions:[],dependencies:[],activity:[],validation:''}
  const dashboard={...fresh,onboarded:true,observedRepository:activity.repository,tasks:[task],revision:20,discoveryAt:8}
  let project:OverviewProject={projectId:local.id,repository:activity.repository,tasks:[task],stations:[],claims:[],
    sources:{tasks:'current',claims:'current',stations:'current'},repositoryActivity:activity}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory,'dashboard.get':()=>dashboard,'dashboard.repositoryActivity':()=>activity,
    'dashboard.overview':()=>({observedAt:15,partial:!project.repository,projects:[project]})
  }})})
  assert.ok(view.find({text:'Private task'}))
  await chooseProject(view,'Example')
  assert.ok(view.find({text:/Restore Windows cache/}))
  project={projectId:local.id,repository:'',tasks:[],stations:[],claims:[],sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'}}
  await view.press({label:'Refresh'})
  assert.equal(view.find({text:'Private task'}),null)
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  await chooseProject(view,'All')
  assert.equal(view.find({text:'Private task'}),null)
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  await view.unmount()
})

test('silent repository scans still order subsequent identity failures and recovery',async()=>{
  const originalNow=Date.now
  let now=originalNow(), scanAt=now, identityFailureAt=now-1
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity=ordinary()
    const project:OverviewProject={projectId:local.id,repository:'',tasks:[],stations:[],claims:[],
      sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'}}
    view=await mount(panel,{host:mockHost({requests:{'dashboard.get':()=>fresh,'dashboard.inventory':()=>inventory,
      'dashboard.overview':()=>({observedAt:identityFailureAt,partial:true,projects:[project]}),
      'dashboard.repositoryActivity':()=>({...activity,observedAt:scanAt})}})})
    await chooseProject(view,'Example')
    const row={type:'ListItem' as const,text:/Restore Windows cache/}
    assert.ok(view.find(row))
    now+=60_000
    scanAt=now
    await view.post('dashboard.inventoryChanged',inventory)
    now+=240_000
    identityFailureAt=scanAt-1
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find(row))
    now+=300_000
    identityFailureAt=scanAt
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(view.find(row),null)
    assert.ok(view.find({text:/Repository identity changed/}))
    now+=60_000
    scanAt=now
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find(row))
    assert.deepEqual(view.errors,[])
  } finally {Date.now=originalNow;await view?.unmount()}
})

test('inventory events pick up idle-scheduler PR updates and back off after failures',async()=>{
  const originalNow=Date.now
  let now=originalNow(),calls=0,overviews=0,fail=false
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const activity=ordinary()
    const project:OverviewProject={projectId:local.id,repository:activity.repository,tasks:[],stations:[],claims:[],repositoryActivity:activity,
      sources:{tasks:'current',claims:'current',stations:'current'}}
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>inventory,'dashboard.get':()=>({...fresh,repositoryId:null}),
      'dashboard.action':()=>fresh,'dashboard.overview':()=>{overviews++;return {observedAt:now,partial:false,projects:[project]}},
      'dashboard.repositoryActivity':()=>{calls++;if(fail)throw new Error('Unavailable');return {...activity,pulls:activity.pulls.map(pr=>({...pr,title:'Revision '+calls}))}}
    }})})
    now+=60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(overviews,2)
    await chooseProject(view,'Example')
    assert.ok(view.find({text:/Revision 1/}))
    now+=60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find({text:/Revision 2/}))
    fail=true
    now+=60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(view.find({text:/Revision 2/}),null)
    now+=299_999
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(calls,3)
    now++
    fail=false
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find({text:/Revision 4/}))
  } finally {Date.now=originalNow;await view?.unmount()}
})

test('live scans keep expanded PR details while progress, ownership and expiration update',async()=>{
  const originalNow=Date.now
  let now=originalNow(), renders=0, overviewReads=0, repositoryReads=0
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    let activity=ordinary()
    const estimateAt=now
    let task:DashboardTask={id:'task-8',issue:'#8',title:'Index rebuild',stage:'active',state:'IMPLEMENTING',role:'author',agent:'codex',execution:'test',
      effort:{percentRemaining:40,completedUnits:6,remainingUnits:4,observedAt:estimateAt},
      validation:'Awaiting review',activity:[],dependencies:[],actions:[],retries:0}
    let owner='Mira'
    const claim=()=>({issue:8,developer:owner,installation:'peer',execution:'test',branch:'story/index',heartbeatAt:now-estimateAt>=15*60_000?estimateAt+14*60_000:estimateAt,expiresAt:estimateAt+16*60_000})
    const dashboard=():DashboardSnapshot=>({...fresh,onboarded:true,observedRepository:activity.repository,revision:now,
      discoveryAt:now-50,ledger:{status:'current',observedAt:now-50,claims:[claim()]},tasks:[task],
      totals:{active:1,queued:0,review:0,merged:0},readiness:[{label:'Last GitHub scan',ready:true,detail:new Date(now).toLocaleString()}]})
    const project=():OverviewProject=>({projectId:local.id,repository:activity.repository,tasks:[task],stations:[{id:'peer',name:'Studio desktop',assigned:1,at:estimateAt}],claims:[claim()],
      sources:{tasks:'current',claims:'current',stations:'current'},repositoryActivity:{...activity,observedAt:now-10}})
    view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
      'dashboard.get':dashboard,'dashboard.inventory':()=>inventory,
      'dashboard.overview':()=>{overviewReads++;return {observedAt:now-20,partial:false,projects:[project()]}},
      'dashboard.repositoryActivity':()=>{repositoryReads++;return {...activity,observedAt:now}}
    }})})
    await chooseProject(view,'Example')
    await view.press({label:'Inspect #8'})
    await view.select(workFilter,'open')
    await view.press({type:'ListItem',text:/^#144 Restore Windows cache/})
    const evidence={type:'Button' as const,text:'View on GitHub'}
    assert.ok(view.find(evidence))
    const before=renders
    now+=60_000
    await view.post('dashboard.changed',dashboard())
    await view.post('dashboard.inventoryChanged',inventory)
    assert.deepEqual([overviewReads,repositoryReads],[2,2])
    assert.equal(renders,before+1) // The selected project's observed minute advanced.
    assert.ok(view.find(evidence))

    now+=60_000
    task={...task,effort:{...task.effort!,completedUnits:8,remainingUnits:2,percentRemaining:20}}
    owner='Ren'
    activity={...activity,pulls:activity.pulls.map(pr=>({...pr,checks:'FAILURE',checkNote:''}))}
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(hasIssueStatus(view))
    assert.ok(view.find({type:'Text',text:/Ren · codex/}))
    assert.ok(view.find({type:'Box',text:'Connected Studio desktop'}))
    assert.ok(view.find({text:'Checks failed'}))
    assert.ok(view.find(evidence))

    now=estimateAt+15*60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(hasIssueStatus(view))
    assert.equal(view.find({type:'Progress'}),null)
    now+=60_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(view.find({type:'Text',text:'story/index'}),null)
    assert.ok(view.find(evidence))
    assert.equal(view.valueOf(workFilter),'open')
    await view.press(activityButton)
    assert.ok(view.find({type:'Heading',text:'Project activity'}))
    assert.equal(view.find({type:'Card',label:'Team ownership'}),null)
    await view.post('dashboard.changed',dashboard())
    assert.ok(view.find({type:'Heading',text:'Project activity'}))
    assert.deepEqual(view.errors,[])
  } finally {Date.now=originalNow;await view?.unmount()}
})

test('discovery and overview scan order resolves conflicting rows after a silent snapshot',async()=>{
  const originalNow=Date.now
  let now=originalNow()
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    const task:DashboardTask={id:'t',issue:'#8',title:'Local discovery',state:'QUEUED',stage:'queue',
      actions:[],activity:[],retries:0,validation:'',dependencies:[]}
    const base={...fresh,revision:now,discoveryAt:now-10,onboarded:true,observedRepository:'team/repo',tasks:[task]}
    const project:OverviewProject={projectId:local.id,repository:'team/repo',tasks:[{...task,title:'Overview discovery'}],
      claims:[],stations:[],sources:{tasks:'current',claims:'current',stations:'current'}}
    view=await mount(panel,{host:mockHost({requests:{'dashboard.get':()=>base,'dashboard.inventory':()=>inventory,
      'dashboard.overview':()=>({observedAt:now-100,partial:false,projects:[project]})}})})
    assert.ok(view.find({text:'Local discovery'}))
    now+=300_000
    await view.post('dashboard.changed',{...base,revision:now})
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find({text:'Overview discovery'}))
    await view.post('dashboard.changed',{...base,revision:now-1,discoveryAt:now})
    assert.ok(view.find({text:'Overview discovery'}))
    await view.post('dashboard.changed',{...base,revision:now+1,discoveryAt:now})
    assert.ok(view.find({text:'Local discovery'}))
    assert.deepEqual(view.errors,[])
  } finally {Date.now=originalNow;await view?.unmount()}
})

test('idle All refreshes observation time without a spinner or another render',async()=>{
  const originalNow=Date.now
  let now=originalNow(), reads=0, renders=0
  const stationInventory=()=>({...inventory,localStation:{name:'Studio desktop',at:now}})
  Date.now=()=>now
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount({...panel,default:()=>{renders++;return panel.default()}},{host:mockHost({requests:{
      'dashboard.get':()=>fresh,'dashboard.inventory':stationInventory,
      'dashboard.overview':()=>{reads++;return {observedAt:now,partial:false,projects:[]}}
    }})})
    const before=renders
    now+=300_000
    await view.post('dashboard.inventoryChanged',stationInventory())
    assert.equal(reads,2)
    assert.equal(renders,before)
  } finally {Date.now=originalNow;await view?.unmount()}
})

test('inventory events refresh active estimates once per interval and back off on partial, idle and failed reads',async()=>{
  const quiet={...inventory,projects:[{...local,working:0,waiting:0}]}
  const originalNow=Date.now
  let now=originalNow()
  Date.now=()=>now
  let calls=0, partial=false, denied=false
  let taskState='IMPLEMENTING'
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>quiet, 'dashboard.get':()=>fresh,
      'dashboard.overview':()=>{
        calls++
        if (denied) throw new Error('Unavailable')
        return {observedAt:now,partial,projects:[{projectId:'peer',repository:'team/repo',claims:[],stations:[],
          sources:{tasks:partial?'partial':'current',claims:'current',stations:'current'},
          tasks:[{id:'peer-4',title:'Worker plan',issue:'#4',state:taskState,stage:'active',validation:'',
            actions:[],activity:[],dependencies:[],retries:0}]}]}
      }
    }})})
    async function tick(ms:number) { now+=ms; await view!.post('dashboard.inventoryChanged',quiet) }
    assert.equal(calls,1)
    await tick(59_999)
    assert.equal(calls,1)
    taskState='REMEDIATING'
    await tick(1)
    assert.equal(calls,2)
    await tick(0)
    assert.equal(calls,2)
    taskState='REVIEWING'
    await tick(60_000)
    assert.equal(calls,3)
    partial=true
    await tick(60_000)
    assert.equal(calls,4)
    await tick(299_999)
    assert.equal(calls,4)
    partial=false
    taskState='COMPLETE'
    await tick(1)
    assert.equal(calls,5)
    await tick(60_000)
    assert.equal(calls,5)
    await view.post('dashboard.changed',{...fresh,status:'Running',revision:fresh.revision+1})
    denied=true
    await tick(1)
    assert.equal(calls,6)
    await tick(299_999)
    assert.equal(calls,6)
    denied=false
    await tick(1)
    assert.equal(calls,7)
  } finally { Date.now=originalNow; await view?.unmount() }
})

test('assignment milestones alone cannot establish whole-issue progress in either view',async()=>{
  const now=Date.now()
  const task:DashboardTask={id:'task-8',issue:'#8',title:'Rebuild search index',stage:'active',state:'IMPLEMENTING',role:'author',execution:'test',
    effort:{percentRemaining:40,completedUnits:6,remainingUnits:4,observedAt:now},validation:'Awaiting review',
    retries:0,actions:[],dependencies:[],activity:[]}
  task.agent='codex'
  const target={projectId:'one',fullName:'team/repo',nodeId:'repo-node'}
  let dashboard:DashboardSnapshot={...fresh,revision:now,onboarded:true,observedRepository:'team/repo',tasks:[task],
    presence:{enabled:false,status:'waiting',target,rows:[{id:'peer',name:'Studio Desktop',at:now,assigned:1}]},
    totals:{queued:0,active:1,review:0,merged:0},
    ledger:{status:'current',observedAt:now,claims:[{issue:8,developer:'Mira',installation:'peer',execution:'test',branch:'story/search-index',
      heartbeatAt:now,expiresAt:now+60_000}]}}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>dashboard,'dashboard.inventory':()=>inventory,
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]})
  }})})
  const bar={type:'Progress' as const}
  function checkAssignmentHeader() {
    assert.ok(view.find({type:'Row',text:/Rebuild search index.*Implementing/}))
    assert.ok(view.find({type:'Text',text:'Studio Desktop'}))
    assert.equal(view.find({type:'Box',text:'Connected Mira'}),null)
  }
  checkAssignmentHeader()
  assert.equal(view.findAll(bar).length,0)
  assert.equal(view.find(bar),null)
  assert.ok(hasIssueStatus(view))
  await chooseProject(view,'Example')
  checkAssignmentHeader()
  assert.equal(view.find(bar),null)
  await view.press({label:'Inspect #8'})
  assert.equal(view.findAll(bar).length,0)
  async function change(next:Partial<DashboardTask>) {
    dashboard={...dashboard,revision:dashboard.revision+1,tasks:[{...task,...next}]}
    await view.post('dashboard.changed',dashboard)
  }
  await change({effort:{...task.effort!,observedAt:now-16*60_000}})
  assert.equal(view.find(bar),null)
  assert.ok(hasIssueStatus(view))
  await change({state:'Paused / IMPLEMENTING'})
  assert.equal(view.find(bar),null)
  assert.ok(view.find({type:'Text',text:'story/search-index'}))
  assert.ok(view.find({type:'Text',text:'Paused · ETA paused'}))
  await change({state:'REVIEWING',stage:'review',role:'reviewer',effort:undefined})
  assert.equal(view.find({type:'Progress'}),null)
  assert.ok(hasIssueStatus(view))
  await change({state:'REVIEWING',stage:'review',role:'reviewer',effort:{...task.effort!,completedUnits:10,remainingUnits:0,percentRemaining:0}})
  assert.equal(view.find(bar),null)
  assert.ok(view.find({type:'Badge',text:'Reviewing'}))
  await change({stage:'complete',state:'COMPLETE'})
  assert.equal(view.find({type:'Progress'}),null)
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('a newer peer handoff replaces cached stages while verified local controls stay bound to their tasks',async()=>{
  const old:DashboardTask={id:'old-local',journal:true,issue:'#1',title:'Former author',stage:'active',state:'IMPLEMENTING',
    workspace:'old-workspace',actions:['pause'],validation:'Old claim',activity:[],retries:0,dependencies:[]}
  const localTask:DashboardTask={...old,id:'current-local',issue:'#2',title:'Local cleanup',stage:'blocked',state:'BLOCKED',actions:['retry']}
  const {journal,workspace,...observed}=old
  const data:DashboardSnapshot={...fresh,revision:40,discoveryAt:10,onboarded:true,mode:'assisted',settingsEditable:true,modes:['assisted','observe'],
    observedRepository:'team/repo',issueRepository:{projectId:'one',fullName:'team/repo',nodeId:'repo'},canOpenWorkspace:true,
    tasks:[old,localTask,{...observed,id:'ready',issue:'#3',title:'Removed from queue',actions:[]}]}
  const peer:DashboardTask={...observed,id:'shared-1',title:'New peer reviewer',stage:'review',state:'REVIEWING',actions:[]}
  const shared:OverviewProject={projectId:'one',repository:'team/repo',tasks:[peer,{...localTask,actions:[]}],
    claims:[],stations:[],sources:{tasks:'current',claims:'current',stations:'current'}}
  let observedAt=30
  const commands=operatorCommands(), confirmations:unknown[]=[]
  const actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'operator.accept':()=>true,'operator.selection':commands.select,'operator.confirm':value=>{confirmations.push(value);return data},
    'dashboard.inventory':()=>inventory,'dashboard.get':()=>data,
    'dashboard.overview':()=>({observedAt,partial:false,projects:[shared]}),
    'dashboard.action':action=>{actions.push(action);return data}
  }})})
  assert.ok(view.find({text:'New peer reviewer'}))
  assert.equal(view.find({text:'Former author'}),null)
  await chooseProject(view,'Example')
  assert.equal(view.find({text:'Removed from queue'}),null)
  assert.ok(view.find({text:'New peer reviewer'}))
  await view.press({label:'Inspect #1'})
  assert.equal(view.find({text:'Pause'}),null)
  assert.equal(view.find({text:'Open workspace'}),null)
  await view.press({label:'Inspect #2'})
  await view.press({text:'Retry'})
  const intent=await commands.open(view,'mode')
  await view.select({label:'Automation mode'},'observe')
  assert.deepEqual(actions,[{type:'task',taskId:'current-local',action:'retry'}])
  assert.deepEqual(confirmations,[{intent,mode:'observe'}])
  observedAt=50
  shared.tasks[1]={...localTask,head:'f'.repeat(40),actions:[]}
  if(view.find(backToDashboard)) await view.press(backToDashboard)
  await view.press({label:'Refresh'})
  assert.equal(view.find({text:'Retry'}),null)
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('origin replacement removes the previous repository from All and the selected project',async()=>{
  const task:DashboardTask={id:'shared-4',issue:'#4',title:'Previous origin task',stage:'review',state:'REVIEWING',
    actions:[],activity:[],dependencies:[],validation:'',retries:0}
  const data:DashboardSnapshot={...fresh,revision:10,discoveryAt:5,observedRepository:'team/old',onboarded:true}
  let source={repository:'team/old',observedAt:8,task}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory,'dashboard.get':()=>data,'dashboard.overview':()=>({
      observedAt:source.observedAt,partial:false,projects:[{projectId:'one',repository:source.repository,tasks:[source.task],claims:[],stations:[],
        sources:{tasks:'current',claims:'current',stations:'current'}}]})
  }})})
  assert.ok(view.find({text:'Previous origin task'}))
  await view.post('dashboard.changed',{...fresh,revision:20})
  assert.equal(view.find({text:'Previous origin task'}),null)
  await chooseProject(view,'Example')
  assert.equal(view.find({text:'Previous origin task'}),null)
  await view.post('dashboard.changed',{...data,revision:30,observedRepository:'team/new',
    tasks:[{...task,id:'new-5',issue:'#5',title:'Replacement origin task'}]})
  assert.equal(view.find({text:'Previous origin task'}),null)
  assert.ok(view.find({text:'Replacement origin task'}))
  assert.ok(metricMarkup(view,'Queued').includes('<h3>1+</h3>'))
  await chooseProject(view,'All')
  assert.equal(view.find({text:'Previous origin task'}),null)
  assert.ok(view.find({text:'Replacement origin task'}))
  source={repository:'team/latest',observedAt:40,task:{...task,title:'Newly verified origin'}}
  await view.press({label:'Refresh'})
  assert.equal(view.find({text:'Replacement origin task'}),null)
  assert.ok(view.find({text:'Newly verified origin'}))
  await chooseProject(view,'Example')
  assert.equal(view.find({text:'Settings'}),null)
  assert.ok(view.find({text:'Newly verified origin'}))
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('shared previews refresh only for the selected checkout and clear on disconnect',async()=>{
  const shared={...local,id:'paired:orchard',name:'Orchard',local:false,sharedServer:'Studio'}
  const directory={projects:[local,shared],partial:false}
  const ids:string[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>fresh,'dashboard.workspaceProject':()=>null,
    'dashboard.overview':()=>({observedAt:Date.now(),projects:[],partial:false}),
    'dashboard.sharedWorkspaces':({projectId})=>{
      ids.push(projectId)
      return {count:2,branches:['studio-branch-'+ids.length]}
    }
  }})})
  try {
    assert.deepEqual(ids,[])
    await chooseProject(view,'Orchard (Studio)')
    assert.ok(view.find({type:'Text',text:'studio-branch-1'}))
    await view.press({label:'Refresh'})
    assert.ok(view.find({type:'Text',text:'studio-branch-2'}))
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(view.find({text:/studio-branch/}),null)
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(view.find({type:'Text',text:'studio-branch-3'}))
    await chooseProject(view,'All')
    assert.equal(view.find({text:/studio-branch/}),null)
    assert.deepEqual(ids,[shared.id,shared.id,shared.id])
  } finally {await view.unmount()}
})

test('shared server projects can be selected and searched by server without changing the local coordinator', async () => {
  const shared={...local,id:'shared-orchard',name:'Orchard',local:false,sharedServer:'Studio',
    workspaces:null,working:null,waiting:null,partial:true}
  const projects=[{...local,name:'Orchard'}, shared, {...shared,id:'second-orchard',sharedServer:'Office'}]
  const inventories:unknown[]=[]
  const actions:DashboardAction[]=[]
  const repoReads:string[]=[]
  const overviewReads:(string|undefined)[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>fresh,'dashboard.inventory':input=>{inventories.push(input);return {projects,partial:false}},
    'dashboard.overview':input=>{overviewReads.push(input?.projectId);return {projects:[],partial:false,observedAt:1}},
    'dashboard.repositoryActivity':input=>{repoReads.push(input.projectId);return ordinary()},
    'dashboard.action':action=>{actions.push(action);return fresh}
  }})})
  await chooseProject(view,'Orchard (Studio)')
  assert.equal(view.valueOf(projectSelect),'project:shared-orchard')
  assert.ok(view.find({text:'Orchard is shared by Studio.'}))
  assert.equal(view.find(activityButton),null)
  assert.equal(view.find(workFilter),null)
  assert.deepEqual(inventories,[undefined])
  await view.press({label:'Refresh'})
  assert.deepEqual(inventories,[undefined,{refresh:true}])
  await view.select(projectSelect,'search')
  await view.type(projectField,'office',{replace:true})
  await view.submit(projectField)
  assert.ok(view.find({text:'Orchard is shared by Office.'}))
  assert.deepEqual(actions,[])
  assert.deepEqual(repoReads,[])
  assert.ok(overviewReads.every(id=>!id))
  await chooseProject(view,'Orchard (This machine)')
  assert.equal(view.valueOf(projectSelect),'project:one')
  assert.ok(view.find(activityButton))
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('separate checkouts show their server and folder in the dropdown and search',async()=>{
  const native={...local,name:'Atlas',folderLabel:'atlas'}
  const paired={...native,id:'paired:one',local:false,sharedServer:'Build server'}
  const ssh={...native,id:'ssh-project',local:false,pickerServer:'Design server',folderLabel:'studio-copy'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects:[native,paired,ssh],localStation:{name:'Laptop',at:Date.now()},partial:false}),
    'dashboard.get':()=>fresh,'dashboard.overview':()=>({projects:[],partial:false,observedAt:1})
  }})})
  try {
    const choices=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    const entries=choices.filter(o=>o.value.startsWith('project:'))
    assert.deepEqual(entries.map(o=>o.label),['Atlas (Build server · atlas)','Atlas (Design server · studio-copy)','Atlas (Laptop · atlas)'])
    for (const entry of entries) {
      await view.select(projectSelect,'search')
      await view.type(projectField,entry.label,{replace:true})
      assert.ok(view.find(projectOption(entry.label)))
      await view.submit(projectField)
      assert.equal(view.valueOf(projectSelect),entry.value)
    }
  } finally {await view.unmount()}
})

test('disconnected same-named servers keep live search labels and emergency stop targets unambiguous',async()=>{
  const native={...local,name:'Atlas'}
  const north={...native,id:'paired:north:atlas',local:false,sharedServer:'Studio',folderLabel:'north/atlas'}
  const south={...north,id:'paired:south:atlas',folderLabel:'south/atlas'}
  const running:DashboardSnapshot={...fresh,status:'Running',controls:['emergencyStop']}
  const actions:DashboardAction[]=[], repositoryReads:string[]=[]
  let directory:ProjectInventory={projects:[native,north,south],partial:false}
  const host=mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>running,'dashboard.workspaceProject':()=>null,
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.repositoryActivity':input=>{repositoryReads.push(input.projectId);return ordinary()},
    'dashboard.action':action=>{actions.push(action);return running}
  }})
  const view=await mount(panel,{host})
  const options=()=>view.find(projectSelect)!.props.options as {value:string;label:string}[]
  try {
    await chooseProject(view,'Atlas (Studio · north/atlas)')
    directory={projects:[south,native],partial:true,directoryPartial:true}
    await view.press({label:'Refresh'})
    assert.equal(view.valueOf(projectSelect),'project:'+north.id)
    assert.ok(view.find({text:'Atlas is unavailable on Studio.'}))
    const live=options().find(o=>o.value==='project:'+south.id)!.label
    await view.select(projectSelect,'search')
    await view.type(projectField,live)
    assert.ok(view.find(projectOption(live)),'the live option shown in the dropdown can be found by that exact label')
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:'+south.id)
    directory={projects:[native,{...south,sharedServer:'Workshop'},north],partial:false}
    await view.press({label:'Refresh'})
    assert.equal(view.valueOf(projectSelect),'project:'+south.id)
    assert.ok(view.find({text:'Atlas is shared by Workshop.'}))
    await view.press({text:'Emergency stop · Atlas (local Git)'})
    assert.deepEqual(actions,[{type:'emergencyStop',projectId:native.id}])
    assert.deepEqual(repositoryReads,[])
    await view.select(projectSelect,'all')
    assert.equal(view.find({text:'Atlas is shared by Workshop.'}),null)
  } finally {await view.unmount()}
  const reloaded=await mount(panel,{host})
  try {
    assert.equal(reloaded.valueOf(projectSelect),'all')
    await chooseProject(reloaded,'Atlas (Studio · north/atlas)')
    assert.equal(reloaded.valueOf(projectSelect),'project:'+north.id)
    assert.deepEqual(repositoryReads,[])
  } finally {await reloaded.unmount()}
})

test('a shared selection stays on its server when a refresh groups it with a native registration',async()=>{
  const native={...local,name:'Atlas'}
  const paired={...native,id:'paired:studio:atlas',local:false,sharedServer:'Studio'}
  let directory:ProjectInventory={projects:[native,paired],partial:false}
  const registrations:string[]=[],actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>({...fresh,repositoryId:null}),
    'dashboard.workspaceProject':()=>null,'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.repositoryActivity':input=>{registrations.push(input.projectId);return ordinary()},
    'dashboard.action':action=>{actions.push(action);return {...fresh,revision:2}}
  }})})
  try {
    await chooseProject(view,'Atlas (Studio)')
    directory={projects:[native,{...paired,pickerAliasOf:native.id}],partial:false}
    await view.press({label:'Refresh'})
    const options=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.deepEqual(options.filter(o=>o.value.startsWith('project:')),[{value:'project:'+paired.id,label:'Atlas (Studio)'}])
    await view.select(projectSelect,'search')
    await view.type(projectField,'studio')
    assert.ok(view.find(projectOption('Atlas (Studio)'))?.props.current)
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:'+paired.id)
    assert.deepEqual(registrations,[])
    assert.deepEqual(actions,[])
    await view.select(projectSelect,'all')
    await chooseProject(view,'Atlas (This machine)')
    assert.equal(view.valueOf(projectSelect),'project:'+native.id)
    assert.deepEqual(registrations,[native.id])
    assert.deepEqual(actions,[{type:'selectRepository',repositoryId:native.id}])
  } finally {await view.unmount()}
})

test('an offline route reopens only for its exact ID while a delayed refresh returns a namesake',async()=>{
  const selected={...local,id:'route-a',name:'Atlas',local:false,sharedServer:'Studio',folderLabel:'atlas'}
  const namesake={...selected,id:'route-b'}
  let directory:ProjectInventory={projects:[namesake,selected],partial:false}
  let pending:Promise<ProjectInventory>|undefined,started!:()=>void,finish!:(inventory:ProjectInventory)=>void
  const entered=new Promise<void>(resolve=>{started=resolve})
  const reads:string[]=[],actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>{if (pending) {started();return pending}return directory},
    'dashboard.get':()=>fresh,'dashboard.workspaceProject':()=>null,
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.repositoryActivity':input=>{reads.push(input.projectId);return ordinary()},
    'dashboard.action':action=>{actions.push(action);return fresh}
  }})})
  try {
    const options=()=>view.find(projectSelect)!.props.options as {value:string;label:string}[]
    const routes=options().filter(o=>o.value.startsWith('project:'))
    assert.equal(routes.length,2)
    assert.notEqual(routes[0].label,routes[1].label)
    await view.select(projectSelect,'project:'+selected.id)
    directory={projects:[namesake],partial:true,directoryPartial:true}
    await view.post('dashboard.inventoryChanged',directory)
    assert.ok(view.find({text:'Atlas is unavailable on Studio.'}))
    pending=new Promise(resolve=>{finish=resolve})
    const refresh=view.press({label:'Refresh'})
    await entered
    const updated=view.post('dashboard.inventoryChanged',{projects:[namesake,{...selected,sharedServer:'Studio West'}],partial:false})
    finish(directory)
    await Promise.all([refresh,updated])
    assert.equal(view.valueOf(projectSelect),'project:'+selected.id)
    assert.ok(view.find({text:'Atlas is shared by Studio West.'}))
    await chooseProject(view,'All')
    for (const project of [namesake,selected]) await view.post('dashboard.inventoryChanged',{projects:[project],partial:false})
    assert.equal(view.valueOf(projectSelect),'all')
    assert.deepEqual(actions,[])
    assert.deepEqual(reads,[])
  } finally {finish?.(directory);await view.unmount()}
})

test('both names of a proven paired checkout find its selected route after the servers are regrouped',async()=>{
  const east={...local,id:'paired:channel-a:tree',name:'Atlas',local:false,sharedServer:'East studio',folderLabel:'shipping'}
  const mirror={...east,id:'paired:channel-b:tree',sharedServer:'Backup studio'}
  const other={...east,id:'paired:channel-c:tree',folderLabel:'planning'}
  let directory:ProjectInventory={projects:[east,mirror,other],partial:false}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>fresh,
    'dashboard.workspaceProject':()=>null,'dashboard.overview':()=>({projects:[],partial:false,observedAt:1})
  }})})
  try {
    await chooseProject(view,'Atlas (Backup studio · shipping)')
    directory={projects:[other,{...mirror,pickerAliasOf:east.id},east],partial:false}
    await view.press({label:'Refresh'})
    const options=view.find(projectSelect)!.props.options as {label:string;value:string}[]
    assert.equal(options.filter(o=>o.value.startsWith('project:')).length,2)
    await view.select(projectSelect,'search')
    await view.type(projectField,'east studio')
    const current=projectOption('Atlas (Backup studio · shipping)')
    assert.ok(view.find(current)?.props.current)
    await view.press(current)
    assert.equal(view.valueOf(projectSelect),'project:'+mirror.id)
    assert.ok(view.find({text:'Atlas is shared by Backup studio.'}))
    await view.select(projectSelect,'all')
    await chooseProject(view,'Atlas (East studio · shipping)')
    directory={projects:[],partial:true,directoryPartial:true}
    await view.post('dashboard.inventoryChanged',directory)
    directory={projects:[mirror,other],partial:true,directoryPartial:true}
    await view.post('dashboard.inventoryChanged',directory)
    assert.equal(view.valueOf(projectSelect),'project:'+east.id)
    assert.ok(view.find({text:'Atlas is unavailable on East studio.'}))
    const live=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.deepEqual(live.filter(o=>o.value.startsWith('project:')).map(o=>o.value).sort(),
      ['project:'+mirror.id,'project:'+other.id].sort())
    await chooseProject(view,'Atlas (Backup studio · shipping)')
    assert.equal(view.valueOf(projectSelect),'project:'+mirror.id)
  } finally {await view.unmount()}
})

test('a native checkout with an ambiguous registration stays inspect-only through refresh and replacement',async()=>{
  const inspect={...local,id:'display-a',name:'Atlas',readOnly:true as const}
  const replacement={...local,id:'display-b',name:'Atlas'}
  let directory:ProjectInventory={projects:[inspect],partial:false}
  let data:DashboardSnapshot={...fresh,repositoryId:'other'}
  const reads:string[]=[],actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>directory,'dashboard.get':()=>{reads.push('dashboard');return data},
    'dashboard.workspaceProject':()=>null,
    'dashboard.overview':input=>{reads.push(input?.projectId ?? 'all');return {projects:[],partial:false,observedAt:1}},
    'dashboard.repositoryActivity':input=>{reads.push(input.projectId);return ordinary()},
    'operator.selection':value=>{if (value.repository) reads.push(value.repository.projectId);return null},
    'dashboard.action':action=>{actions.push(action);return data}
  }})})
  try {
    reads.length=0
    await chooseProject(view,'Atlas')
    assert.deepEqual(actions,[])
    assert.equal(reads.length,0)
    data={...fresh,revision:2,repositoryId:inspect.id,status:'Running',controls:['emergencyStop']}
    await view.post('dashboard.changed',data)
    await view.press({label:'Refresh'})
    assert.equal(reads.length,0)
    assert.ok(view.find({text:'Multiple checkouts share this registration ID.'}))
    assert.equal(view.find(activityButton),null)
    assert.equal(view.find({text:'Emergency stop'}),null)
    assert.equal(view.find(workFilter),null)
    data={...data,revision:3,repositoryId:'ambiguous-raw-id'}
    await view.post('dashboard.changed',data)
    assert.equal(view.find({type:'Button',text:/Emergency stop/}),null)
    directory={projects:[replacement],partial:false}
    await view.post('dashboard.inventoryChanged',directory)
    assert.equal(view.valueOf(projectSelect),'project:'+inspect.id)
    await view.press({label:'Refresh'})
    assert.equal(reads.length,0)
    await view.select(projectSelect,'project:'+replacement.id)
    assert.ok(reads.includes(replacement.id))
  } finally {await view.unmount()}
})

test('an unavailable paired selection keeps its server identity and refreshes only inventory until recovery', async () => {
  let remote={...local,id:'paired:north:orchard',name:'Orchard',local:false,sharedServer:'Studio'}
  const directory=(online:boolean)=>({projects:online ? [local,remote] : [local],partial:!online,directoryPartial:!online})
  const running:DashboardSnapshot={...fresh,status:'Running',controls:['emergencyStop']}
  let online=true
  const reads:string[]=[]
  const actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>{reads.push('inventory');return directory(online)},
    'dashboard.overview':()=>{reads.push('overview');return {projects:[],partial:false,observedAt:1}},
    'dashboard.repositoryActivity':()=>{reads.push('activity');return ordinary()},
    'dashboard.get':()=>{reads.push('get');return running},
    'dashboard.action':action=>{actions.push(action);return running}
  }})})
  try {
    await chooseProject(view,'Orchard (Studio)')
    reads.length=0
    online=false
    await view.post('dashboard.inventoryWake',null)
    await view.press({label:'Refresh'})
    assert.deepEqual(reads,['inventory','inventory'])
    assert.equal(view.valueOf(projectSelect),'project:'+remote.id)
    const options=view.find(projectSelect)?.props.options as {value:string;label:string}[]
    assert.equal(options.find(o=>o.value==='project:'+remote.id)?.label,'Orchard (Studio)')
    assert.ok(view.find({text:'Orchard is unavailable on Studio.'}))
    assert.equal(view.find(activityButton),null)
    assert.equal(view.find({text:'Branch progress'}),null)
    assert.equal(view.find(workFilter),null)
    assert.deepEqual(actions,[])
    await view.press({text:'Emergency stop · Example'})
    assert.deepEqual(actions,[{type:'emergencyStop',projectId:local.id}])
    online=true
    remote={...remote,name:'Orchard Tools'}
    await view.press({label:'Refresh'})
    assert.equal(view.valueOf(projectSelect),'project:'+remote.id)
    assert.ok(view.find({text:'Orchard Tools is shared by Studio.'}))
    online=false
    await view.post('dashboard.inventoryChanged',directory(false))
    assert.ok(view.find({text:'Orchard Tools is unavailable on Studio.'}))
    assert.deepEqual(reads,['inventory','inventory','inventory'])
    await chooseProject(view,'Example (This machine)')
    assert.ok(view.find(activityButton))
    assert.ok(reads.includes('activity'))
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('the first interaction is a native dropdown; browsing and optional search preserve the active coordinator', async () => {
  const projects = [
    {...local,id:'ten',name:'Project 10'}, {...local,id:'z',name:'Alpha',local:false},
    {...local,id:'reserved',name:'all'}, {...local,id:'two',name:'project 2'},
    {...local,id:'a',name:'alpha'}, local
  ]
  const actions: DashboardAction[] = []
  const running: DashboardSnapshot = {...fresh,status:'Running'}
  const view = await mount(panel, {locale:'en-US',host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}), 'dashboard.get':()=>running,
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.action':action=>{ actions.push(action); return running }
  }})})
  const type = (text:string) => view.type(projectField,text,{replace:true})
  const options = () => {
    const matches=view.find({type:'List',label:'Matching projects'})
    return matches ? view.findAll({type:'ListItem'}).filter(item=>item.path.startsWith(matches.path+'/')).map(item=>item.label) : []
  }
  const browse = () => view.find(projectSelect)?.props.options as {value:string;label:string}[]
  const search = () => view.select(projectSelect,'search')
  const expected = ['All','all (This machine)','Alpha (Remote server)','alpha (This machine)','Example (This machine)','project 2 (This machine)','Project 10 (This machine)']
  assert.equal(view.find(projectField),null)
  assert.equal(view.valueOf(projectSelect),'all')
  assert.deepEqual(browse().map(item=>item.label),[...expected,'Search all projects…'])
  await view.post('dashboard.inventoryChanged',{projects:[...projects].reverse(),partial:false})
  assert.deepEqual(browse().map(item=>item.label),[...expected,'Search all projects…'])
  await chooseProject(view,'Project 10 (This machine)')
  assert.equal(view.valueOf(projectSelect),'project:ten')
  await chooseProject(view,'All')

  await search()
  assert.equal(view.find(projectSelect),null)
  assert.deepEqual(options(),expected)
  await type(' PROJect ')
  assert.equal(view.find({text:'Read-only project view.'}),null)
  assert.deepEqual(options(),['project 2 (This machine)','Project 10 (This machine)'])
  await view.submit(projectField)
  assert.equal(view.valueOf(projectSelect),'project:two')
  assert.equal(view.find(projectField),null)
  assert.deepEqual(options(),[])
  assert.equal(view.find({text:'Read-only project view.'}),null)
  await view.press(activityButton)
  assert.ok(view.find({type:'Heading',text:'Project activity'}))
  assert.equal(view.find({text:'Read-only project view.'}),null)
  await view.press(backToDashboard)

  await search()
  await type('ALPHA')
  await view.press(projectOption('Alpha (Remote server)'))
  assert.equal(view.valueOf(projectSelect),'project:z')
  await search()
  await type('absent')
  assert.ok(view.find({text:'No matching projects.'}))
  await view.submit(projectField)
  assert.ok(view.find({text:'No matching projects.'}))
  await view.press({label:'Close project search'})
  assert.equal(view.valueOf(projectSelect),'project:z')
  await search()
  assert.equal(view.valueOf(projectField),'')
  assert.equal(view.find(projectOption('Alpha (Remote server)'))?.props.current,true)

  await type('all')
  await view.press(projectOption('All'))
  assert.equal(view.valueOf(projectSelect),'all')
  await view.post('dashboard.inventoryChanged',{partial:false,projects:Array.from({length:15},(_,i)=>({
    ...local,id:'item'+i,name:'Item '+i
  }))})
  await search()
  await type('item')
  assert.equal(view.find({type:'Select'}),null)
  assert.deepEqual(options(),Array.from({length:12},(_,i)=>'Item '+i))
  await view.press({text:'Next projects'})
  assert.deepEqual(options(),['Item 12','Item 13','Item 14'])
  await view.press({text:'Previous projects'})
  assert.ok(view.find(projectOption('Item 0')))
  await view.press({text:'Next projects'})
  await view.press(projectOption('Item 13'))
  assert.equal(view.valueOf(projectSelect),'project:item13')
  assert.equal(view.find(projectField),null)
  assert.deepEqual(options(),[])
  assert.deepEqual(actions,[])
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('Atlas aliases share one picker option and preserve workspace focus in the dropdown and search',async()=>{
  const original={...local,id:'original-uuid',name:'Atlas',folderLabel:'work/atlas'}
  const alias={...local,id:'alias-uuid',name:'atlas',pickerAliasOf:original.id}
  const clone={...local,id:'clone-uuid',name:'Atlas',folderLabel:'archive/atlas'}
  let projects=[original,alias]
  const reads:string[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.workspaceProject':()=>alias.id,'dashboard.overview':()=>({projects:[],observedAt:1,partial:false}),
    'dashboard.repositoryActivity':({projectId})=>{reads.push(projectId);return ordinary()}
  }})})
  try {
    const options=()=>view.find(projectSelect)?.props.options as {label:string;value:string}[]
    assert.deepEqual(options().map(o=>o.label),['All','Atlas','Search all projects…'])
    assert.equal(view.valueOf(projectSelect),'project:'+alias.id)
    assert.ok(reads.includes(alias.id))
    projects=[clone,alias,original]
    await view.post('dashboard.inventoryChanged',{projects,partial:false})
    assert.deepEqual(options().map(o=>o.label),['All','Atlas (archive/atlas)','Atlas (work/atlas)','Search all projects…'])
    assert.equal(view.valueOf(projectSelect),'project:'+alias.id)
    await view.select(projectSelect,'search')
    await view.type(projectField,'archive',{replace:true})
    const matches=view.find({type:'List',label:'Matching projects'})!
    assert.deepEqual(view.findAll({type:'ListItem'}).filter(item=>item.path.startsWith(matches.path+'/')).map(item=>item.label),
      ['Atlas (archive/atlas)'])
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:'+clone.id)
    assert.equal(reads.at(-1),clone.id)
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})

test('generated folder labels stay distinct from real names and picker commands in both surfaces',async()=>{
  const projects=['Atlas','Atlas','Atlas (work)','Atlas (work) 1','Search all projects…'].map((name,i)=>({
    ...local,name,id:String(i),folderLabel:i===0?'work':'archive'
  }))
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1})
  }})})
  try {
    const options=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.equal(new Set(options.map(o=>o.label)).size,options.length)
    assert.equal(options.find(o=>o.value==='project:2')?.label,'Atlas (work)')
    assert.equal(options.find(o=>o.value==='project:3')?.label,'Atlas (work) 1')
    await view.select(projectSelect,'search')
    await view.type(projectField,'Atlas (work)')
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:2')
  } finally {await view.unmount()}
})

test('reselecting a folder uses the focused visible alias for profile actions and searches its other names',async()=>{
  const alias={...local,id:'design',name:'Studio Design',pickerAliasOf:local.id}
  const projects=[local,alias,{...alias,id:'hidden',name:'Private Design',hidden:true},{...local,id:'hidden2',name:'Archive',hidden:true}]
  const actions:DashboardAction[]=[]
  let data={...fresh,repositoryId:alias.id}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>data,
    'dashboard.workspaceProject':({workspaceId})=>workspaceId ?? alias.id,
    'dashboard.repositoryActivity':()=>ordinary(),'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.action':action=>{actions.push(action);return data}
  }})})
  try {
    await view.select(projectSelect,'all')
    data={...data,revision:2,repositoryId:'other'}
    await view.post('dashboard.changed',data)
    await chooseProject(view,'Example')
    assert.equal(view.valueOf(projectSelect),'project:design')
    assert.deepEqual(actions,[{type:'selectRepository',repositoryId:alias.id}])
    await view.select(projectSelect,'all')
    await view.select(projectSelect,'search')
    await view.type(projectField,'private')
    assert.ok(view.find({text:'No matching projects.'}))
    await view.type(projectField,'studio design',{replace:true})
    assert.ok(view.find(projectOption('Example')))
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:design')
    const focus=(workspaceId:string)=>view.emit('workspace.changed',{context:{workspaceId,displayName:'Private',branch:'main',terminals:[]}})
    await focus('hidden')
    assert.equal(view.valueOf(projectSelect),'all')
    await chooseProject(view,'Example')
    assert.equal(view.valueOf(projectSelect),'project:one')
    await focus('hidden2')
    assert.equal(view.valueOf(projectSelect),'all')
  } finally {await view.unmount()}
})

test('a focused alias becoming hidden after a same-project workspace switch returns to All',async()=>{
  const alias={...local,id:'alias',name:'Example mirror',pickerAliasOf:local.id}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects:[local,alias],partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.workspaceProject':()=>alias.id,'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.repositoryActivity':()=>ordinary()
  }})})
  try {
    for (const workspaceId of ['first','second'])
      await view.emit('workspace.changed',{context:{workspaceId,displayName:'Workspace',branch:'main',terminals:[]}})
    assert.equal(view.valueOf(projectSelect),'project:alias')
    await view.post('dashboard.inventoryChanged',{projects:[local,{...alias,hidden:true}],partial:false})
    assert.equal(view.valueOf(projectSelect),'all')
    const options=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.equal(options.find(o=>o.label==='Example')?.value,'project:one')
  } finally {await view.unmount()}
})

test('Tasks restores the exact alias beyond the native limit even when its sibling has workspace focus',async()=>{
  const alias={...local,id:'alias',name:'Alternate title',pickerAliasOf:local.id}
  const projects=[...Array.from({length:499},(_,i)=>({...local,id:'b'+i,name:'Build '+i})),local,alias]
  const activity=ordinary()
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>fresh,
    'dashboard.workspaceProject':()=>local.id,'dashboard.overview':()=>({projects:[],partial:false,observedAt:1}),
    'dashboard.takeTasksReturn':()=>({target:{projectId:alias.id,repository:activity.repository,group:'issues' as const,number:12,page:0},
      activity,expiresAt:Date.now()+60_000})
  }})})
  try {
    assert.equal(view.valueOf(projectSelect),'project:alias')
    const options=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.equal(options.length,500)
    assert.deepEqual(options.filter(o=>o.label==='Example'),[{label:'Example',value:'project:alias'}])
    await view.select(projectSelect,'search')
    await view.type(projectField,'alternate')
    assert.ok(view.find(projectOption('Example'))?.props.current)
    assert.deepEqual(view.warnings,[])
  } finally {await view.unmount()}
})

test('an unavailable selected shared alias leaves its surviving registration selectable',async()=>{
  const primary={...local,id:'remote1',name:'Atlas',sharedServer:'Office',folderLabel:'delivery',local:false}
  const alias={...primary,id:'remote2',pickerAliasOf:primary.id}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects:[alias],partial:true}),'dashboard.get':()=>fresh,
    'dashboard.overview':()=>({projects:[],partial:false,observedAt:1})
  }})})
  try {
    await chooseProject(view,'Atlas (Office · delivery)')
    await view.post('dashboard.inventoryChanged',{projects:[primary],partial:true,directoryPartial:true})
    assert.equal(view.valueOf(projectSelect),'project:remote2')
    assert.ok(view.find({text:'Atlas is unavailable on Office.'}))
    const options=view.find(projectSelect)!.props.options as {value:string;label:string}[]
    assert.deepEqual(options.filter(o=>o.value.startsWith('project:')),[{label:'Atlas (Office · delivery)',value:'project:remote1'}])
    assert.equal(view.find(projectSelect)?.props.placeholder,'Atlas (Office · delivery)')
    await view.select(projectSelect,'search')
    await view.type(projectField,'atlas')
    const list=view.find({type:'List',label:'Matching projects'})!
    const matches=view.findAll({type:'ListItem'}).filter(item=>item.path.startsWith(list.path+'/'))
    assert.deepEqual(matches.map(row=>row.label),['Atlas (Office · delivery)'])
    assert.equal(matches[0].props.current,false)
    await view.submit(projectField)
    assert.equal(view.valueOf(projectSelect),'project:remote1')
    assert.ok(view.find({text:'Atlas is shared by Office.'}))
  } finally {await view.unmount()}
})

test('a full 500-project directory stays searchable and keeps the chosen out-of-range project visible', async () => {
  const projects=Array.from({length:499},(_,i)=>({...local,id:'p'+i,name:'Build '+i}))
  projects.push({...local,id:'studio',name:'Studio Café'})
  const view=await mount(panel,{locale:'en-US',host:mockHost({requests:{
    'dashboard.inventory':()=>({projects,partial:false}),'dashboard.get':()=>({...fresh,status:'Running'}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]})
  }})})
  const visible=()=>view.find(projectSelect)?.props.options as {value:string;label:string}[]
  assert.equal(visible().length,500)
  assert.deepEqual(visible().slice(0,2).map(item=>item.value),['all','search'])
  assert.ok(!visible().some(item=>item.value==='project:studio'))
  await view.select(projectSelect,'search')
  await view.type(projectField,'cafe stu')
  assert.deepEqual(view.findAll({type:'ListItem'}).map(item=>item.label),['Studio Café'])
  await view.submit(projectField)
  assert.equal(view.valueOf(projectSelect),'project:studio')
  assert.ok(visible().some(item=>item.value==='project:studio'))
  assert.equal(visible().length,500)
  await view.select(projectSelect,'all')
  assert.equal(view.valueOf(projectSelect),'all')
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('discovery is read-only and onboarding is explicit', async () => {
  const commands=operatorCommands(), confirmations:unknown[]=[]
  const actions: DashboardAction[] = []
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => ({...fresh,repositoryId:null}),
    'operator.accept':()=>true,'operator.selection':commands.select,'operator.confirm':value=>{confirmations.push(value);return {...fresh,onboarded:true,revision:3}},
    'dashboard.action': action => {
      actions.push(action)
      return { ...fresh, revision: 2, operatorRepository:operatorRepo, repositoryId: 'one', controls: ['finishOnboarding'] }
    }
  } })
  const view = await mount(panel, { host })
  assert.deepEqual(actions, [])
  assert.equal(view.find({ text: 'Start' }), null)
  await view.select(projectSelect,'search')
  await view.type(projectField,'exam')
  assert.deepEqual(actions,[])
  await view.press(projectOption('Example'))
  assert.equal(view.find({text:'Finish setup'}),null)
  const intent=await commands.open(view,'finishOnboarding')
  await view.press({ text: 'Finish setup' })
  assert.deepEqual(actions, [{ type: 'selectRepository', repositoryId: 'one' }])
  assert.deepEqual(confirmations,[{intent}])
  assert.ok(view.find({type:'Heading',text:'Live task pipeline'}))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows reported task actions and worker failures', async () => {
  const data: DashboardSnapshot = { ...fresh, tasks: [{
    id: 'task', title: 'Fix parser', issue: '#3', stage: 'blocked', state: 'Validation failed',
    dependencies: [], retries: 1, validation: 'Failed', activity: [], actions: ['retry']
  }] }
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => data,
    'dashboard.action': action => {
      assert.deepEqual(action, { type: 'task', taskId: 'task', action: 'retry' })
      throw new Error('Repository unavailable')
    }
  } })
  const view = await mount(panel, { host })
  await chooseProject(view,'Example')
  assert.equal(view.find({ text: 'Approve' }), null)
  await view.press({ label: 'Inspect #3' })
  await view.press({ text: 'Retry' })
  assert.ok(view.find({ text: /Repository unavailable/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('project policies retain supported controls and omit the automatic readiness and permission report', async () => {
  const commands=operatorCommands(), confirmations:unknown[]=[]
  const data: DashboardSnapshot = { ...fresh,issueRepository:operatorRepo,observedRepository:operatorRepo.fullName,mode:'assisted', modes: ['observe','assisted','automatic'],
    readiness:[{label:'Automation',ready:true,detail:'Verbose automation report'},{label:'Issue label',ready:false,detail:'Missing task label'},
      {label:'Branch protection',ready:false,detail:'Disabled'}],
    permissions:[{label:'terminal:send',granted:false,detail:'Missing terminal grant'}],
    ledger:{status:'current',observedAt:Date.now(),claims:[]},
    status: 'Idle', onboarded: true, settingsEditable: true }
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => data,
    'operator.accept':()=>true,'operator.selection':commands.select,'operator.confirm':value=>{confirmations.push(value);return data}
  } })
  const view = await mount(panel, { host })
  await chooseProject(view,'Example')
  assert.equal(view.find({type:'Badge',text:'Idle'}),null)
  assert.equal(view.find({type:'Collapsible',label:'Workflow policies'}),null)
  assert.ok(view.find({type:'Row',text:'Protected default branch Disabled'}))
  assert.ok(view.find({type:'Row',text:'Distributed task ownership Observed'}))
  assert.ok(view.find({type:'Row',text:'Quality-gated merging Supervised'}))
  assert.deepEqual(view.findAll({type:'Text'}).slice(-6).map(node=>node.text),[
    'Protected default branch','Disabled','Distributed task ownership','Observed','Quality-gated merging','Supervised'
  ])
  const headerRow=view.find({type:'Row',text:'Activity'})
  assert.ok(headerRow)
  assert.ok(view.find(activityButton)?.path.startsWith(headerRow.path))
  assert.ok(view.find({type:'IconButton',label:'Refresh'})?.path.startsWith(headerRow.path))
  assert.equal(view.find({label:'Automation mode'}),null)
  assert.equal(view.find({text:'Tasks'}),null)
  assert.equal(view.find({text:'Manage project'}),null)
  await view.press(activityButton)
  assert.equal(view.find({type:'Heading',text:'Live task pipeline'}),null)
  assert.ok(view.find({type:'Heading',text:'Project activity'}))
  assert.equal(view.find({type:'Card',label:'Audit log'}),null)
  assert.equal(view.find({text:'Manage project'}),null)
  assert.equal(view.find({label:'Automation mode'}),null)
  assert.equal(view.find({text:/Verbose automation report|Missing task label|Missing terminal grant/}),null)
  await view.press(backToDashboard)
  const intent=await commands.open(view,'mode')
  await view.select({label:'Automation mode'},'automatic')
  assert.deepEqual(confirmations,[{intent,mode:'automatic'}])
  if(view.find(backToDashboard)) await view.press(backToDashboard)
  assert.ok(view.find({type:'Heading',text:'Live task pipeline'}))
  assert.equal(view.find({label:'Automation mode'}),null)
  await view.unmount()
})

test('palette readiness is read-only and start and pause require separate project-bound confirmations',async()=>{
  const commands=operatorCommands()
  const confirmed:OperatorIntent[]=[]
  let data:DashboardSnapshot={...fresh,onboarded:true,mode:'assisted',observedRepository:operatorRepo.fullName,
    controls:['start'],issueRepository:operatorRepo}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory,'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.get':()=>data,'operator.selection':commands.select,'operator.accept':()=>true,
    'operator.confirm':({intent})=>{
      confirmed.push(intent)
      const running=intent.kind==='start'
      data={...data,revision:data.revision+1,status:running?'Running':'Paused',controls:running?['pause','emergencyStop']:['start','emergencyStop']}
      return data
    },
    'dashboard.studioReadiness':repository=>{
      assert.deepEqual(repository,operatorRepo)
      return {repository:repository.fullName,base:'main',commit:'b'.repeat(40),viewer:'writer',readyLabel:'ai:ready',findings:[]}
    }
  }})})
  await chooseProject(view,'Example')
  await commands.open(view,'readiness')
  await view.press({text:'Inspect studio readiness'})
  assert.ok(view.find({type:'Text',text:/studio\/tools · main · bbbbbbbbbbbb · writer/}))
  assert.equal(view.find({type:'Button',text:'Start'}),null)
  await view.press(backToDashboard)
  const start=await commands.open(view,'start')
  assert.equal(confirmed.length,0)
  await view.press({type:'Button',text:'Start'})
  assert.deepEqual(confirmed,[start])
  const pause=await commands.open(view,'pause')
  assert.equal(confirmed.length,1)
  await view.press({type:'Button',text:'Pause'})
  assert.deepEqual(confirmed,[start,pause])
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('issue creation requires submission and opens links only in the observed repository', async () => {
  const repository = { projectId:'one', fullName:'example/repo', nodeId: 'repo-node' }
  const data: DashboardSnapshot = { ...fresh,onboarded:true,observedRepository:repository.fullName,issueRepository:repository,canOpenWorkspace:true, tasks: [{
    id: '2', issue: '#2', title: 'Work', state: 'Review', stage: 'review', workspace: 'workspace',
    pr: 'https://github.com/another/repo/pull/22', validation: 'Pending', dependencies: [], retries: 0,
    activity: [], actions: []
  }] }
  const commands=operatorCommands()
  const submissions: unknown[] = []
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => data,
    'operator.accept':()=>true,'operator.selection':commands.select,'dashboard.createIssue': input => { submissions.push(input); return { number: 31 } }
  } })
  const view = await mount(panel, { host })
  await chooseProject(view,'Example')
  await view.press({label:'Inspect #2'})
  assert.ok(view.find({ text: 'Open issue' }))
  assert.ok(view.find({ text: 'Open workspace' }))
  assert.equal(view.find({ text: 'Open pull request' }), null)
  const intent=await commands.open(view,'createIssue')
  await view.type({ label: 'Issue title' }, 'New task')
  await view.type({ label: 'Description' }, 'Some details', {replace:true})
  assert.equal(submissions.length, 0)
  await view.press({ text: 'Create issue' })
  assert.deepEqual(submissions, [{ repository, title: 'New task', body: 'Some details',intent }])
  assert.ok(view.find({ text: 'Open created issue #31' }))
  await chooseProject(view,'All')
  await view.post('operator.open',{...intent,token:crypto.randomUUID()})
  assert.equal(view.find({label:'Issue title'}),null)
  assert.equal(submissions.length,1)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('emergency stop reaches the viewed project while a manual sync is still pending', async () => {
  const commands=operatorCommands(), confirmations:unknown[]=[]
  const running: DashboardSnapshot = { ...fresh, status:'Running',onboarded:true,observedRepository:operatorRepo.fullName,issueRepository:operatorRepo,repositoryId:'one', controls: ['pause','emergencyStop'] }
  let tickStarted!: () => void, stopStarted!: () => void
  const syncing = new Promise<void>(resolve => { tickStarted = resolve })
  const stopping = new Promise<void>(resolve => { stopStarted = resolve })
  let finishTick!: (snapshot: DashboardSnapshot) => void, finishStop!: (snapshot: DashboardSnapshot) => void
  const tickResult = new Promise<DashboardSnapshot>(resolve => { finishTick = resolve })
  const stopResult = new Promise<DashboardSnapshot>(resolve => { finishStop = resolve })
  const actions: DashboardAction[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => running,
    'operator.accept':()=>true,'operator.selection':commands.select,'operator.confirm':value=>{confirmations.push(value);tickStarted();return tickResult},
    'dashboard.action': action => { actions.push(action); stopStarted(); return stopResult }
  } }) })
  await chooseProject(view,'Example')
  assert.ok(view.find({text:'Emergency stop'}))
  assert.equal(view.find({text:'Sync now'}),null)
  const intent=await commands.open(view,'sync')
  const tick = view.press({ text: 'Sync now' })
  await syncing
  assert.deepEqual(confirmations,[{intent}])
  const stop = view.press({ text: 'Emergency stop' })
  await stopping
  assert.deepEqual(actions, [{ type: 'emergencyStop', projectId: 'one' }])
  finishStop({ ...running, revision: 3, status: 'Stopped', controls: [] })
  finishTick({ ...running, revision: 2 })
  await Promise.all([stop,tick])
  assert.equal(view.find({ text: 'Sync now' }),null)
  assert.equal(view.find({ text: 'Emergency stop' }),null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a maintainer reviews the full issue and digest before a separate ready confirmation', async () => {
  const repository = {projectId:'one',fullName:'example/repo',nodeId:'node'}
  const selection = {repository,issueNumber:15}
  const digest = 'd'.repeat(64)
  const body = '<script>literal issue text</script>\n\n## Checks\n- Preserve whitespace'
  const commands=operatorCommands()
  const writes: unknown[] = []
  const view = await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>({...fresh,onboarded:true,observedRepository:repository.fullName,issueRepository:repository}),
    'operator.accept':()=>true,'operator.selection':commands.select,'dashboard.previewIssue': input => {
      assert.deepEqual(input.repository,selection.repository)
      assert.equal(input.issueNumber,15)
      return {issueNumber:15,title:'Review me',body,digest,readyLabel:'team:ready',maintainer:'dev',alreadyDesignated:false}
    },
    'dashboard.confirmReady':input=>{writes.push(input);return {issueNumber:15}}
  }})})
  assert.equal(view.find({text:'Confirm ready designation'}),null)
  await chooseProject(view,'Example')
  const intent=await commands.open(view,'designate')
  await view.type({label:'Open issue number'},'15')
  await view.press({text:'Preview issue'})
  assert.ok(view.find({text:'Review me'}))
  assert.ok(view.find({text:body}))
  assert.ok(view.find({text:digest}))
  assert.equal(writes.length,0)
  await view.press({text:'Confirm ready designation'})
  assert.deepEqual(writes,[{...selection,digest,intent}])
  assert.ok(view.find({text:'Ready designation confirmed for #15'}))
  await view.unmount()
})

test('project stations require a fresh named report, ignore the local duplicate, and share a name only after confirmation',async()=>{
  const target={projectId:'one',fullName:'team/repo',nodeId:'repo'}
  const commands=operatorCommands(), confirmations:unknown[]=[]
  const now=Date.now(), here='11111111-1111-4111-8111-111111111111'
  const data:DashboardSnapshot={...fresh,onboarded:true,repositoryId:'one',observedRepository:target.fullName,issueRepository:target,localInstallation:here,
    presence:{enabled:false,target,status:'waiting',rows:[
      {id:here,name:'Obsolete local display',at:now,assigned:0},
      {id:'peer',name:'Studio Peer',at:now,assigned:0},
      {id:'stale',name:'Stale host',at:now-31*60_000,assigned:1},
      {id:'future',name:'Future host',at:now+600_000,assigned:2},
      {id:'anonymous',at:now,assigned:1}
    ]}}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({...inventory,localStation:{name:'Local studio',at:now}}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>data,
    'operator.accept':()=>true,'operator.selection':commands.select, 'operator.confirm':input=>{confirmations.push(input);return data}
  }})})
  await chooseProject(view,'Example')
  assert.equal(view.find({type:'Box',text:'Connected Local studio'}),null)
  assert.ok(view.find({type:'Box',text:'Connected Studio Peer'}))
  assert.equal(view.findAll({type:'Badge',text:'Connected'}).length,1)
  assert.equal(view.find({type:'Text',text:/This workstation|Obsolete local display|Stale host|Future host|anonymous/}),null)
  assert.deepEqual(confirmations,[])
  const intent=await commands.open(view,'presence')
  await view.press({text:'Share Local studio with the team'})
  assert.deepEqual(confirmations,[{intent,enabled:true,shareName:'Local studio'}])
  await view.unmount()
})
test('the newest complete station read removes withdrawn peers in All and in the selected project',async()=>{
  const now=Date.now()
  const target={projectId:'one',fullName:'team/repo',nodeId:'repo'}
  const departed={id:'departed',name:'Departed peer',at:now-500,assigned:0}
  const remaining={id:'remaining',name:'Remaining peer',at:now-500,assigned:0}
  const directory={...inventory,projects:[...inventory.projects,{...local,id:'clone',name:'Clone'}]}
  for (const selection of ['All','Example']) {
    let data:DashboardSnapshot={...fresh,revision:now,onboarded:true,observedRepository:target.fullName,issueRepository:target,
      presence:{enabled:false,target,status:'reported',rows:[departed,remaining],membership:{observedAt:now-100,complete:true}}}
    let source:OverviewProject={projectId:'one',repository:target.fullName,stations:[departed,remaining],claims:[],tasks:[],
      sources:{tasks:'current',claims:'current',stations:'current'},stationMembership:{observedAt:now-80,complete:true}}
    const view=await mount(panel,{host:mockHost({requests:{
      'dashboard.get':()=>data,'dashboard.inventory':()=>directory,
      'dashboard.overview':()=>({observedAt:now,partial:false,projects:[source,{...source,projectId:'clone'}]})
    }})})
    try {
      if (selection!=='All') await chooseProject(view,selection)
      const seen=(name:string)=>!!view.find({type:'Box',text:'Connected '+name})
      const snapshot=async(rows:typeof source.stations,observedAt:number,complete:boolean)=>{
        data={...data,revision:data.revision+1,presence:{...data.presence!,rows,membership:{observedAt,complete}}}
        await view.post('dashboard.changed',data)
      }
      assert.ok(seen(departed.name) && seen(remaining.name))
      await snapshot([remaining],now-60,false)
      assert.ok(seen(departed.name),'an incomplete read cannot revoke a peer')
      await snapshot([remaining],now-60,true)
      assert.ok(!seen(departed.name) && seen(remaining.name),'the newer snapshot removes only the departed peer')
      await snapshot([],now-50,true)
      assert.ok(!seen(departed.name) && !seen(remaining.name),'a verified empty snapshot clears older clone and coordinator reports')
      source={...source,stations:[remaining],stationMembership:{observedAt:now-40,complete:true}}
      await view.press({label:'Refresh'})
      assert.ok(!seen(departed.name) && seen(remaining.name),'a later overview can report a returning peer')
      await snapshot([departed],now-40,true)
      assert.ok(!seen(departed.name) && seen(remaining.name),'equal read times consistently favor the complete overview')
      source={...source,stations:[],stationMembership:{observedAt:now-20,complete:true}}
      await view.press({label:'Refresh'})
      assert.ok(!seen(departed.name) && !seen(remaining.name),'a verified empty overview clears the older snapshot')
    } finally {await view.unmount()}
  }
})

test('All lists projects in the picker and distinguishes partial project discovery from partial session counts',async()=>{
  const projects: ProjectInventory['projects'] = Array.from({length:10},(_,i)=>({
    ...local,id:'p'+i,name:'Project '+i,workspaces:0,working:0,waiting:0
  }))
  const data:ProjectInventory={projects,partial:false}
  const actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>data,'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>fresh,
    'dashboard.action':a=>{actions.push(a);return fresh}
  }})})
  assert.ok(view.find({text:'Live task pipeline'}))
  assert.equal(view.find({text:'Settings'}),null)
  assert.equal(view.find({text:'Next projects'}),null)
  const options=()=>view.find(projectSelect)?.props.options as {label:string;value:string}[]
  const directoryNotice={text:'Some projects could not be listed.'}
  assert.deepEqual(options().filter(p=>p.value.startsWith('project:')).map(p=>p.label),projects.map(p=>p.name))
  assert.equal(view.find({text:'Project directory'}),null)
  await view.post('dashboard.inventoryChanged',{partial:true,directoryPartial:false,nativeSessionsPartial:true,projects:[{...local,working:null,partial:true}]})
  assert.deepEqual(options().filter(p=>p.value.startsWith('project:')).map(p=>p.label),['Example'])
  assert.equal(view.find(directoryNotice),null)
  await view.post('dashboard.inventoryChanged',{partial:true,directoryPartial:true,projects:[]})
  assert.ok(view.find(directoryNotice))
  assert.equal(view.find({text:'No Orca projects found.'}),null)
  await view.post('dashboard.inventoryChanged',{partial:false,directoryPartial:false,projects:[]})
  assert.equal(view.find(directoryNotice),null)
  assert.ok(view.find({text:'No Orca projects found.'}))
  assert.deepEqual(actions,[])
  await view.unmount()
})

test('locked coordinator leaves other projects inspectable and All targets emergency stop explicitly', async()=>{
  const secondary = {...local,id:'two',name:'Other repository',workspaces:7}
  const remote = {...local,id:'remote',name:'Remote folder',kind:'folder' as const,local:false,hidden:true}
  const actions:DashboardAction[]=[]
  const running:DashboardSnapshot={...fresh,status:'Running',controls:['emergencyStop'],repositoryId:'one',resources:{assigned:7}}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({partial:false,projects:[local,secondary,remote]}),'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>running,
    'dashboard.repositoryActivity':({projectId})=>{assert.equal(projectId,secondary.id);const a=ordinary('studio/secondary'); a.pulls[0].updatedAt=Date.now(); return a},
    'dashboard.action':action=>{actions.push(action);return {...running,revision:2,status:'Stopped',controls:[]}}
  }})})
  await chooseProject(view,'Other repository')
  assert.equal(view.find({type:'Row',text:'Live task pipeline GitHub'})?.props.justify,'between')
  assert.equal(view.find({type:'Link',text:'GitHub'})?.props.href,'https://github.com/studio/secondary')
  assert.ok(view.find({type:'Row',text:'Quality-gated merging Unknown'}))
  assert.equal(view.find({text:'Read-only project view.'}),null)
  assert.equal(view.find({type:'Collapsible',label:'Project details'}),null)
  assert.equal(view.find({type:'Button',text:'Manage project'}),null)
  await view.press(activityButton)
  assert.ok(view.find({type:'Heading',text:'Project activity'}))
  assert.equal(view.find({text:'Read-only project view.'}),null)
  assert.equal(view.find({type:'Button',text:'Manage project'}),null)
  assert.equal(view.find({type:'Collapsible',label:'Project details'}),null)
  assert.ok(view.find({text:/Restore Windows cache/}))
  assert.equal(view.find({text:'7 Workstream for Orca roles assigned'}),null)
  assert.equal(view.find({text:'Settings'}),null)
  await view.press(backToDashboard)
  await chooseProject(view,'Remote folder')
  assert.equal(view.find({type:'Link',text:'GitHub'}),null)
  await view.press(activityButton)
  assert.ok(view.find({type:'Heading',text:'Project activity'}))
  assert.equal(view.find({text:/Folder.*Remote.*Hidden/}),null)
  assert.equal(view.find({text:/Restore Windows cache/}),null)
  await view.press(backToDashboard)
  await chooseProject(view,'All')
  assert.deepEqual(actions,[])
  await view.press({text:/Emergency stop.*Example/})
  assert.deepEqual(actions,[{type:'emergencyStop',projectId:'one'}])
  await view.unmount()
})

test('manual refresh waits for the last All field after another read fails, then enables retry',async()=>{
  let finish!:()=>void, entered!:()=>void
  const slow=new Promise<void>(resolve=>{finish=resolve})
  const started=new Promise<void>(resolve=>{entered=resolve})
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':async input=>{if(input?.refresh){entered();await slow}return fresh},
    'dashboard.overview':async input=>{
      if(input?.refresh) throw Error('Overview temporarily unavailable')
      return {observedAt:1,partial:false,projects:[]}
    },
    'dashboard.inventory':()=>inventory
  }})})
  try {
    const refresh=view.press({label:'Refresh'})
    await started
    const spinner={type:'Spinner' as const,label:'Refreshing'}
    for (let attempt=0;attempt<50 && !view.find(spinner);attempt++)
      await new Promise(resolve=>setTimeout(resolve,10))
    assert.ok(view.find(spinner))
    assert.equal(view.find({label:'Refresh'}),null)
    finish()
    await refresh
    assert.equal(view.find({type:'Spinner',label:'Refreshing'}),null)
    assert.equal(view.find({type:'IconButton',label:'Refresh'})?.disabled,false)
  } finally {finish();await view.unmount()}
})

test('failed inventory can refresh without selecting a project',async()=>{
  let calls=0
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>fresh,'dashboard.inventory':()=>{if (!calls++) throw new Error('Read failed');return inventory}
  }})})
  assert.ok(view.find({text:/Read failed/}))
  await view.press({label:'Refresh'})
  assert.equal(view.find({text:/Read failed/}),null)
  assert.equal(view.valueOf(projectSelect),'all')
  const options=view.find(projectSelect)?.props.options as {value:string;label:string}[]
  assert.ok(options.some(p=>p.value==='project:one' && p.label==='Example'))
  assert.equal(view.find({text:'Settings'}),null)
  await view.unmount()
})

test('All remains selectable during a project switch and hides late coordinator responses',async()=>{
  const requested: DashboardAction[]=[]
  let started!:()=>void, finish!:(data:DashboardSnapshot)=>void
  const selectionStarted=new Promise<void>(resolve=>{started=resolve})
  const result=new Promise<DashboardSnapshot>(resolve=>{finish=resolve})
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({projects:[local,{...local,id:'two',name:'Second'}],partial:false}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>fresh,
    'dashboard.action':action=>{requested.push(action);started();return result}
  }})})
  const choosing=chooseProject(view,'Second')
  await selectionStarted
  const all=chooseProject(view,'All')
  finish({...fresh,repositoryId:'two',revision:3,controls:['start']})
  await Promise.all([choosing,all])
  assert.ok(view.find({text:'Live task pipeline'}))
  assert.equal(view.find({text:'Start'}),null)
  assert.deepEqual(requested,[{type:'selectRepository',repositoryId:'two'}])
  await view.unmount()
})

test('All and selected views show active native work once with no completed sessions or duplicate navigation',async()=>{
  const dashboardTask={id:'1',issue:'#1',title:'Review update',state:'REVIEWING',stage:'review' as const,
    workspace:'linked',validation:'Checks complete',pr:'https://github.com/team/repo/pull/3',activity:[],retries:0,actions:[],dependencies:[]}
  const session={projectId:'one',workspaceId:'other',workspaceName:'feature',branch:'feat/docs',provider:'codex',state:'working' as const,
    local:true,terminalId:'terminal',title:'Edit documentation',dispatchedTask:true as const}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({...inventory,projects:[local,{...local,id:'two',name:'Second project'}],localStation:{name:'Main desktop',at:Date.now()},
      nativeSessions:[session,{...session,projectId:'two',workspaceId:'other-workspace',branch:'feat/another-project'},
      {...session,workspaceId:'linked',branch:'feat/guide',terminalId:'independent',title:'Separate local session'},
      {...session,workspaceId:'finished',terminalId:'closed',state:'done',title:'Completed local session'}]}),
    'dashboard.get':()=>({...fresh,repositoryId:null}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[{projectId:'one',repository:'team/repo',
      policy:{branchProtection:'enabled',base:'main',mode:'assisted'},tasks:[dashboardTask],stations:[],claims:[{issue:1,developer:'Pat',installation:'stationA',execution:'x',heartbeatAt:5,expiresAt:Date.now()+60000}],
      sources:{tasks:'current',stations:'current',claims:'current'}}]})
  }})})
  function verifyActiveWork() {
    assert.ok(view.find({type:'Heading',text:'Branch progress'}))
    assert.equal(view.find({type:'Box',text:'Connected Main desktop'}),null)
    assert.equal(view.find({text:'This workstation'}),null)
    assert.equal(view.findAll({type:'Text',text:'feat/docs'}).length,1)
    assert.equal(view.findAll({type:'Text',text:'feat/guide'}).length,1)
    assert.equal(view.find({type:'Text',text:'feat/another-project'}),null)
    assert.equal(view.find({text:'Completed local session'}),null)
    assert.equal(view.find({type:'Collapsible',label:'Orca activity'}),null)
    assert.equal(view.find({type:'Collapsible',label:'Orca sessions'}),null)
    assert.equal(view.find({text:'Project directory'}),null)
  }
  assert.ok(view.find({text:'Review update'}))
  assert.ok(view.find({text:/feat\/docs/}))
  assert.ok(view.find({text:/feat\/guide/}))
  assert.equal(view.find({text:'Protected default branch'}),null)
  assert.equal(view.find({text:'Pat'}),null)
  await view.press({type:'ListItem',text:/Review update/})
  assert.ok(view.find({type:'Button',text:'Open agent'})?.props.disabled)
  assert.ok(view.find({type:'Row',text:'Open agent View on GitHub Orca Tasks'}))
  const live:DashboardSnapshot={...fresh,onboarded:true,revision:3,issueRepository:{projectId:'one',fullName:'team/repo',nodeId:'node'},
    tasks:[{...dashboardTask,title:'Live reviewer handoff',state:'AWAITING_APPROVAL'}]}
  await view.post('dashboard.changed',live)
  assert.ok(view.find({text:'Live reviewer handoff'}))
  assert.equal(view.find({text:'Review update'}),null)
  await view.press({label:'Refresh'})
  assert.ok(view.find({text:'Live reviewer handoff'}))
  assert.equal(view.find({text:'Review update'}),null)
  await chooseProject(view,'Example')
  assert.ok(view.find({label:'Inspect #1'}))
  verifyActiveWork()
  await view.unmount()
})

test('Atlas open PRs count as distinct work even with capped history and no native merge queue',async()=>{
  const first=ordinary().pulls[0]
  const activity:RepositoryActivity={...ordinary(),partial:true,queueCoverage:'current',openPullTotal:9,mergeQueueDepth:0,
    issues:[{number:90,title:'Unstarted backlog',assignees:['lee'],labels:['ready'],url:''}],
    pulls:Array.from({length:9},(_,i)=>({...first,number:200+i,title:'Atlas change '+i,issues:[],
      headRepository:'studio/tools',headRefName:'feature/'+i,draft:i===1,base:i===1?'feature/0':'main'}))}
  const report:OverviewProject={projectId:local.id,repository:activity.repository,tasks:[],claims:[],stations:[],localInstallation:'here',
    observationOnly:true,sources:{tasks:'unavailable',claims:'unavailable',stations:'current'}}
  const sessions:ProjectInventory['nativeSessions']=['a','b'].map(terminalId=>({projectId:local.id,workspaceId:'tree',
    workspaceName:'Tree',branch:'feature/0',local:true,provider:'Codex',state:'working',terminalId,title:null}))
  for (const selectedSnapshot of [true,false]) {
    let loads=0
    const view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>({...inventory,nativeSessions:sessions}),'dashboard.get':()=>({...fresh,repositoryId:selectedSnapshot ? local.id : null}),
      'dashboard.overview':()=>({observedAt:1,partial:true,projects:[report]}),
      'dashboard.repositoryActivity':()=>{loads++;return activity},'dashboard.action':()=>({...fresh,repositoryId:selectedSnapshot ? local.id : null})
    }})})
    try {
      await chooseProject(view,'Example')
      const baseline=loads
      const metrics=view.findAll({type:'Markdown'}).filter(node=>/>(Queued|Active|Review|Merged)<h3>/.test(String(node.props.content)))
      const cells=view.findAll({type:'ListItem'}).filter(item=>metrics.some(metric=>metric.path.startsWith(item.path+'/')))
      assert.equal(cells.length,4)
      for (const [index,label] of ['Queued','Active','Review','Merged'].entries()) {
        const cell=cells[index]
        const content=metricMarkup(view,label)
        assert.equal(metrics[index].props.content,content)
        assert.ok(content.includes('>'+label+'<h3>'))
        assert.equal(content.includes('tabindex="0"'),index===0)
        assert.equal(cell.props.onPress,undefined)
      }
      const queued=metricMarkup(view,'Queued')
      assert.ok(queued.endsWith('>Queued<h3>9</h3></div>'))
      assert.ok(queued.includes('1. PR #200 Atlas'))
      assert.ok(queued.includes('9. PR #201 Atlas change 1 \u2014 Waiting on base'))
      const tile=cells[0]
      const before=view.tree()
      await assert.rejects(view.press(tile))
      assert.deepEqual(view.tree(),before)
      assert.equal(view.find({type:'Card',text:/Project work queue/}),null)
      assert.equal(loads,baseline)
      await chooseProject(view,'All')
      assert.equal(view.find({type:'Grid'}),null)
    } finally {await view.unmount()}
  }
})

test('project distinguishes an observed zero and a lower bound and never adds admission depth to the work list',async()=>{
  for (const [coverage,withPull,depth,expected] of [['current',false,0,'0'],['partial',false,undefined,'0+'],
    ['partial',true,4,'1+']] as const) {
    const activity:RepositoryActivity={...ordinary(),issues:[],pulls:withPull?[ordinary().pulls[0]]:[],partial:true,
      queueCoverage:coverage,openPullTotal:withPull ? 1 : 0,mergeQueueDepth:depth,mergeQueueEntries:withPull?[{number:144,position:1}]:[]}
    const report:OverviewProject={projectId:local.id,repository:activity.repository,observationOnly:true,localInstallation:'here',
      sources:{tasks:'unavailable',stations:'current',claims:'unavailable'},stations:[],tasks:[],claims:[]}
    const view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>({...inventory,projects:[{...local,working:0,localWorking:0}]}),
      'dashboard.get':()=>fresh,'dashboard.overview':()=>({observedAt:1,partial:true,projects:[report]}),
      'dashboard.repositoryActivity':()=>activity
    }})})
    try {
      await chooseProject(view,'Example')
      assert.ok(metricMarkup(view,'Queued').includes('<h3>'+expected+'</h3>'))
      assert.ok(metricMarkup(view,'Active').includes('<h3>0</h3>'))
    } finally {await view.unmount()}
  }
})
