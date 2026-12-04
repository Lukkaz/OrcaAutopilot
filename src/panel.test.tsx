import { assert, mockHost, mount, test } from 'orca/testing'
import type { DashboardAction, DashboardSnapshot, DashboardTask, OverviewProject, ProjectInventory } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import * as panel from './panel'

const projectSelect = {type:'Select' as const, label:'Orca project'}
const projectField = {type:'Input' as const, label:'Search all projects'}
const projectOption = (name:string) => ({type:'ListItem' as const, label:name})

async function chooseProject(view:Awaited<ReturnType<typeof mount>>, name:string) {
  const options = view.find(projectSelect)?.props.options as {value:string;label:string}[]
  const option = options.find(item=>item.label===name)
  if (!option) throw new Error('Project missing from dropdown: '+name)
  await view.select(projectSelect,option.value)
}

const local = {id:'one', name:'Example', kind:'git' as const, local:true, hidden:false, workspaces:3, working:2, waiting:1, partial:false}
const inventory: ProjectInventory = { projects:[local], partial:false }
const fresh: DashboardSnapshot = {
  revision: 1, repositories: [{ id: 'one', name: 'Example' }], repositoryId: 'one',
  onboarded: false, mode: 'observe', settingsEditable: false, status: 'Idle', readiness: [], permissions: [],
  modes: [], controls: [], tasks: [], activity: [], audit: []
}

function ordinary(repository='studio/tools'):RepositoryActivity {
  const pull={number:144,title:'Restore Windows cache',url:'https://github.com/'+repository+'/pull/144',author:'mira',
    head:'a'.repeat(40),base:'main',draft:false,merged:false,review:'APPROVED',reviewers:['dan'],checks:'SOME_SKIPPED',
    checkNote:'1 skipped',issues:[12],overlaps:[145],pathsPartial:true}
  return {repository,base:'main',observedAt:Date.now(),partial:false,
    pulls:[pull,{...pull,number:100,url:'https://github.com/'+repository+'/pull/100',title:'Merged build fix',merged:true}],
    issues:[{number:12,title:'Fix Windows cache',url:'',assignees:['mira'],labels:['working']},
      {number:23,title:'Inspect runner image',url:'',assignees:['jules'],labels:['taken']},
      {number:24,title:'Backlog',url:'',assignees:[],labels:['ready']}]}
}

test('All exposes the unified pipeline directly and project selection opens detailed reviews and counts',async()=>{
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
    assert.ok(view.find({type:'Grid',text:/Queued\s*0\s*Active\s*1\s*Review\s*1\s*Merged\s*1/}))
    const row={type:'ListItem',text:/^#144 Restore Windows cache.*Merge conflict.*@mira/}
    if (!view.find({type:'Text',text:'@mira'})) await view.toggle({type:'Collapsible',label:'GitHub contributors'})
    assert.ok(view.find({type:'Row',text:/@mira\s*1 open PR/}))
    assert.equal(view.find({type:'Badge',text:'Merge conflict'})?.props.tone,'danger')
    assert.equal(view.find({text:'Approved · @dan'}),null)
    await view.press(row)
    assert.ok(view.find({text:'Approved · @dan'}))
    assert.ok(view.find({text:'Some checks skipped (1 skipped)'}))
    assert.ok(view.find({text:'Head '+'a'.repeat(40)}))
    assert.ok(view.find({text:'PR #145'}))
    assert.ok(view.find({text:'File overlap check incomplete'}))
    assert.equal(view.find({text:'No issue activity reported.'}),null)
    assert.equal(view.find({text:'Approve'}),null)
  }
  assert.equal(view.find({type:'Grid'}),null)
  assert.equal(view.find({label:'Other GitHub activity'}),null)
  assert.equal(view.find({type:'Tabs',label:'Repository work'}),null)
  assert.ok(view.find({type:'ListItem',text:/Fix Windows cache.*Merge conflict/}))
  await chooseProject(view,'Example')
  await verify()
  await view.select({type:'Tabs',label:'Repository work'},'issues')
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
  const task:DashboardTask={id:'tracked',issue:'#12',title:'Scheduled cache fix',stage:'active',state:'IMPLEMENTING',
    retries:0,actions:[],dependencies:[],activity:[],validation:'Awaiting checkpoint'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>({...fresh,onboarded:true,observedRepository:activity.repository,tasks:[task]}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.inventory':()=>inventory,'dashboard.repositoryActivity':()=>activity
  }})})
  await chooseProject(view,'Example')
  assert.ok(view.find({text:'Scheduled cache fix'}))
  assert.equal(view.find({type:'Link',text:'PR #144'}),null)
  assert.ok(view.find({type:'Grid',text:/Queued\s*—\s*Active\s*2\+\s*Review\s*—/}))
  await view.toggle({type:'Collapsible',label:'Other GitHub activity'})
  assert.equal(view.find({type:'Tab',label:'Open PRs 1'}),null)
  assert.ok(view.find({text:'Partial repository activity'}))
  await view.unmount()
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
  await view.toggle({type:'Collapsible',label:'Other GitHub activity'})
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
    now+=30_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(overviews,2)
    await chooseProject(view,'Example')
    assert.ok(view.find({text:/Revision 1/}))
    now+=30_000
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find({text:/Revision 2/}))
    fail=true
    now+=30_000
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

test('inventory events refresh active estimates once per interval and back off on partial, idle and failed reads',async()=>{
  const originalNow=Date.now
  let now=originalNow()
  Date.now=()=>now
  let calls=0, partial=false, denied=false
  let taskState='IMPLEMENTING'
  let view:Awaited<ReturnType<typeof mount>>|undefined
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>inventory, 'dashboard.get':()=>fresh,
      'dashboard.overview':()=>{
        calls++
        if (denied) throw new Error('Unavailable')
        return {observedAt:now,partial,projects:[{projectId:'peer',repository:'team/repo',claims:[],stations:[],
          sources:{tasks:partial?'partial':'current',claims:'current',stations:'current'},
          tasks:[{id:'peer-4',title:'Worker plan',issue:'#4',state:taskState,stage:'active',validation:'',
            actions:[],activity:[],dependencies:[],retries:0}]}]}
      }
    }})})
    async function tick(ms:number) { now+=ms; await view!.post('dashboard.inventoryChanged',inventory) }
    assert.equal(calls,1)
    await tick(29_999)
    assert.equal(calls,1)
    taskState='REMEDIATING'
    await tick(1)
    assert.equal(calls,2)
    await tick(0)
    assert.equal(calls,2)
    taskState='REVIEWING'
    await tick(30_000)
    assert.equal(calls,3)
    partial=true
    await tick(30_000)
    assert.equal(calls,4)
    await tick(299_999)
    assert.equal(calls,4)
    partial=false
    taskState='COMPLETE'
    await tick(1)
    assert.equal(calls,5)
    await tick(30_000)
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

test('remaining effort follows the current assignment across aggregate and selected views',async()=>{
  const now=Date.now()
  const task:DashboardTask={id:'task-8',issue:'#8',title:'Rebuild search index',stage:'active',state:'IMPLEMENTING',role:'author',execution:'test',
    effort:{percentRemaining:40,completedUnits:6,remainingUnits:4,observedAt:now},validation:'Awaiting review',
    retries:0,actions:[],dependencies:[],activity:[]}
  task.agent='codex'
  let dashboard:DashboardSnapshot={...fresh,revision:now,onboarded:true,observedRepository:'team/repo',tasks:[task],
    totals:{queued:0,active:1,review:0,merged:0},
    ledger:{status:'current',observedAt:now,claims:[{issue:8,developer:'Mira',installation:'peer',execution:'test',branch:'story/search-index',
      heartbeatAt:now,expiresAt:now+60_000}]}}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>dashboard,'dashboard.inventory':()=>inventory,
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]})
  }})})
  const bar={type:'Progress' as const,label:'#8 estimated implementation effort remaining, 4 of 10 planned units'}
  function checkAssignmentHeader() {
    assert.ok(view.find({type:'Row',text:/Rebuild search index.*Implementing/}))
    assert.ok(view.find({type:'Text',text:'Mira'}))
  }
  checkAssignmentHeader()
  assert.equal(view.findAll(bar).length,1)
  assert.equal(view.find(bar)?.props.value,40)
  assert.ok(view.find({text:'40% remaining'}))
  await chooseProject(view,'Example')
  checkAssignmentHeader()
  assert.equal(view.find(bar)?.props.value,40)
  await view.press({label:'Inspect #8'})
  assert.equal(view.findAll(bar).length,1)
  async function change(next:Partial<DashboardTask>) {
    dashboard={...dashboard,revision:dashboard.revision+1,tasks:[{...task,...next}]}
    await view.post('dashboard.changed',dashboard)
  }
  await change({effort:{...task.effort!,observedAt:now-16*60_000}})
  assert.equal(view.find(bar),null)
  assert.ok(view.find({text:'Last agent estimate · Stale'}))
  await change({state:'Paused / IMPLEMENTING'})
  assert.equal(view.find(bar),null)
  assert.ok(view.find({text:'Paused · Last agent estimate'}))
  await change({state:'REVIEWING',stage:'review',role:'reviewer',effort:undefined})
  assert.equal(view.find({type:'Progress'}),null)
  assert.ok(view.find({text:'Awaiting agent estimate'}))
  await change({state:'REVIEWING',stage:'review',role:'reviewer',effort:{...task.effort!,completedUnits:10,remainingUnits:0,percentRemaining:0}})
  assert.equal(view.find({type:'Progress',label:'#8 estimated review effort remaining, 0 of 10 planned units'})?.props.value,0)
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
  const actions:DashboardAction[]=[]
  const view=await mount(panel,{host:mockHost({requests:{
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
  await view.toggle({type:'Collapsible',label:'Workflow policies'})
  await view.select({label:'Automation mode'},'observe')
  assert.deepEqual(actions,[{type:'task',taskId:'current-local',action:'retry'},{type:'setMode',mode:'observe'}])
  observedAt=50
  shared.tasks[1]={...localTask,head:'f'.repeat(40),actions:[]}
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
  assert.ok(view.find({text:'1+'}))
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
  const options = () => view.findAll({type:'ListItem'}).map(item=>item.label)
  const browse = () => view.find(projectSelect)?.props.options as {value:string;label:string}[]
  const search = () => view.select(projectSelect,'search')
  const expected = ['All','all (local, git, reserved)','alpha (local, git, a)','Alpha (remote, git, z)','Example','project 2','Project 10']
  assert.equal(view.find(projectField),null)
  assert.equal(view.valueOf(projectSelect),'all')
  assert.deepEqual(browse().map(item=>item.label),[...expected,'Search all projects…'])
  await view.post('dashboard.inventoryChanged',{projects:[...projects].reverse(),partial:false})
  assert.deepEqual(browse().map(item=>item.label),[...expected,'Search all projects…'])
  await chooseProject(view,'Project 10')
  assert.equal(view.valueOf(projectSelect),'project:ten')
  await chooseProject(view,'All')

  await search()
  assert.equal(view.find(projectSelect),null)
  assert.deepEqual(options(),expected)
  await type(' PROJect ')
  assert.equal(view.find({text:'Read-only project view.'}),null)
  assert.deepEqual(options(),['project 2','Project 10'])
  await view.submit(projectField)
  assert.equal(view.valueOf(projectSelect),'project:two')
  assert.equal(view.find(projectField),null)
  assert.deepEqual(options(),[])
  assert.ok(view.find({text:'Read-only project view.'}))

  await search()
  await type('ALPHA')
  await view.press(projectOption('Alpha (remote, git, z)'))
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
  assert.equal(view.find(projectOption('Alpha (remote, git, z)'))?.props.current,true)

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
  const actions: DashboardAction[] = []
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => ({...fresh,repositoryId:null}),
    'dashboard.action': action => {
      actions.push(action)
      return { ...fresh, revision: 2, repositoryId: 'one', controls: ['finishOnboarding'] }
    }
  } })
  const view = await mount(panel, { host })
  assert.deepEqual(actions, [])
  assert.equal(view.find({ text: 'Start' }), null)
  await view.select(projectSelect,'search')
  await view.type(projectField,'exam')
  assert.deepEqual(actions,[])
  await view.press(projectOption('Example'))
  await view.press({ text: 'Finish setup' })
  assert.deepEqual(actions, [{ type: 'selectRepository', repositoryId: 'one' }, { type: 'finishOnboarding' }])
  await view.post('dashboard.changed', fresh)
  assert.ok(view.find({ text: 'Finish setup' }))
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
  const actions: DashboardAction[] = []
  const data: DashboardSnapshot = { ...fresh, mode: 'assisted', modes: ['observe','assisted','automatic'],
    readiness:[{label:'Automation',ready:true,detail:'Verbose automation report'},{label:'Issue label',ready:false,detail:'Missing task label'}],
    permissions:[{label:'terminal:send',granted:false,detail:'Missing terminal grant'}],
    status: 'Idle', onboarded: true, settingsEditable: true }
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => data,
    'dashboard.action': action => { actions.push(action); return data }
  } })
  const view = await mount(panel, { host })
  await chooseProject(view,'Example')
  await view.toggle({type:'Collapsible',label:'Workflow policies'})
  assert.equal(view.findAll({type:'Card'}).some(card=>card.props.title==='Readiness and permissions'),false)
  assert.equal(view.find({text:/Verbose automation report|Missing task label|Missing terminal grant/}),null)
  assert.equal(view.find({type:'Button',text:'Start'}),null)
  await view.post('dashboard.changed',{...data,revision:data.revision+1,controls:['start']})
  assert.ok(view.find({type:'Button',text:'Start'}))
  assert.equal(view.find({text:/Verbose automation report/}),null)
  await view.select({ label: 'Automation mode' }, 'automatic')
  assert.deepEqual(actions, [{ type: 'setMode', mode: 'automatic' }])
  await view.unmount()
})

test('issue creation requires submission and opens links only in the observed repository', async () => {
  const repository = { projectId:'one', fullName:'example/repo', nodeId: 'repo-node' }
  const data: DashboardSnapshot = { ...fresh, issueRepository: repository, canOpenWorkspace: true, tasks: [{
    id: '2', issue: '#2', title: 'Work', state: 'Review', stage: 'review', workspace: 'workspace',
    pr: 'https://github.com/another/repo/pull/22', validation: 'Pending', dependencies: [], retries: 0,
    activity: [], actions: []
  }] }
  const submissions: unknown[] = []
  const host = mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => data,
    'dashboard.createIssue': input => { submissions.push(input); return { number: 31 } }
  } })
  const view = await mount(panel, { host })
  await chooseProject(view,'Example')
  await view.press({label:'Inspect #2'})
  assert.ok(view.find({ text: 'Open issue' }))
  assert.ok(view.find({ text: 'Open workspace' }))
  assert.equal(view.find({ text: 'Open pull request' }), null)
  await view.press({text:'Tasks'})
  await view.type({ label: 'Issue title' }, 'New task')
  await view.type({ label: 'Description' }, 'Some details', {replace:true})
  assert.equal(submissions.length, 0)
  await view.press({ text: 'Create issue' })
  assert.deepEqual(submissions, [{ repository, title: 'New task', body: 'Some details' }])
  assert.ok(view.find({ text: 'Open created issue #31' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('emergency stop reaches the viewed project while a manual sync is still pending', async () => {
  const running: DashboardSnapshot = { ...fresh, status: 'Running', repositoryId: 'one', controls: ['pause','emergencyStop'] }
  let tickStarted!: () => void, stopStarted!: () => void
  const syncing = new Promise<void>(resolve => { tickStarted = resolve })
  const stopping = new Promise<void>(resolve => { stopStarted = resolve })
  let finishTick!: (snapshot: DashboardSnapshot) => void, finishStop!: (snapshot: DashboardSnapshot) => void
  const tickResult = new Promise<DashboardSnapshot>(resolve => { finishTick = resolve })
  const stopResult = new Promise<DashboardSnapshot>(resolve => { finishStop = resolve })
  const actions: DashboardAction[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get': () => running,
    'dashboard.tick': () => { tickStarted(); return tickResult },
    'dashboard.action': action => { actions.push(action); stopStarted(); return stopResult }
  } }) })
  await chooseProject(view,'Example')
  const tick = view.press({ text: 'Sync now' })
  await syncing
  const stop = view.press({ text: 'Emergency stop' })
  await stopping
  assert.deepEqual(actions, [{ type: 'emergencyStop', projectId: 'one' }])
  finishStop({ ...running, revision: 3, status: 'Stopped', controls: [] })
  finishTick({ ...running, revision: 2 })
  await Promise.all([stop,tick])
  assert.ok(view.find({ text: 'Stopped' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a maintainer reviews the full issue and digest before a separate ready confirmation', async () => {
  const repository = {projectId:'one',fullName:'example/repo',nodeId:'node'}
  const selection = {repository,issueNumber:15}
  const digest = 'd'.repeat(64)
  const body = '<script>literal issue text</script>\n\n## Checks\n- Preserve whitespace'
  const writes: unknown[] = []
  const view = await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>({...fresh,issueRepository:repository}),
    'dashboard.previewIssue': input => {
      assert.deepEqual(input,selection)
      return {issueNumber:15,title:'Review me',body,digest,readyLabel:'team:ready',maintainer:'dev',alreadyDesignated:false}
    },
    'dashboard.confirmReady':input=>{writes.push(input);return {issueNumber:15}}
  }})})
  assert.equal(view.find({text:'Confirm ready designation'}),null)
  await chooseProject(view,'Example')
  await view.press({text:'Tasks'})
  await view.type({label:'Open issue number'},'15')
  await view.press({text:'Preview issue'})
  assert.ok(view.find({text:'Review me'}))
  assert.ok(view.find({text:body}))
  assert.ok(view.find({text:digest}))
  assert.equal(writes.length,0)
  await view.press({text:'Confirm ready designation'})
  assert.deepEqual(writes,[{...selection,digest}])
  assert.ok(view.find({text:'Ready designation confirmed for #15'}))
  await view.unmount()
})

test('workstation reports show assigned agents, expire, and require explicit sharing', async () => {
  const target = {projectId:'one',fullName:'team/repo',nodeId:'repo'}
  const actions: DashboardAction[] = []
  const data: DashboardSnapshot = {...fresh,onboarded:true,repositoryId:'one',presence:{
    enabled:false,target,status:'waiting',rows:[
      {id:'11111111-1111-4111-8111-111111111111',at:Date.now(),assigned:0},
      {id:'22222222-2222-4222-8222-222222222222',at:Date.now()-31*60_000,assigned:2}
    ]}}
  const host = mockHost({requests:{'dashboard.inventory':()=>inventory, 'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}), 'dashboard.get':()=>data,'dashboard.action':action=>{
    actions.push(action)
    return data
  }}})
  const view = await mount(panel,{host})
  assert.deepEqual(actions,[])
  await chooseProject(view,'Example')
  assert.ok(view.find({text:/0 agents assigned/}))
  assert.ok(view.find({type:'Badge',text:'Idle'}))
  assert.ok(view.find({text:/Offline or sharing stopped/}))
  await view.toggle({type:'Collapsible',label:'Workflow policies'})
  await view.press({text:'Share workstation presence'})
  assert.deepEqual(actions,[{type:'setPresence',repository:target,enabled:true}])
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
    'dashboard.action':action=>{actions.push(action);return {...running,revision:2,status:'Stopped',controls:[]}}
  }})})
  await chooseProject(view,'Other repository')
  assert.ok(view.find({text:'Read-only project view.'}))
  await view.toggle({type:'Collapsible',label:'Project details'})
  assert.ok(view.find({text:'7'}))
  assert.equal(view.find({text:'7 Autopilot roles assigned'}),null)
  assert.equal(view.find({text:'Settings'}),null)
  await chooseProject(view,'Remote folder')
  if (!view.find({text:/Folder.*Remote.*Hidden/})) await view.toggle({type:'Collapsible',label:'Project details'})
  assert.ok(view.find({text:/Folder.*Remote.*Hidden/}))
  await chooseProject(view,'All')
  assert.deepEqual(actions,[])
  await view.press({text:/Emergency stop.*Example/})
  assert.deepEqual(actions,[{type:'emergencyStop',projectId:'one'}])
  await view.unmount()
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
    local:true,terminalId:'terminal',title:'Edit documentation'}
  const view=await mount(panel,{host:mockHost({requests:{
    'dashboard.inventory':()=>({...inventory,nativeSessions:[session,{...session,workspaceId:'linked',branch:'feat/guide',terminalId:'independent',title:'Separate local session'},
      {...session,workspaceId:'finished',terminalId:'closed',state:'done',title:'Completed local session'}]}),
    'dashboard.get':()=>({...fresh,repositoryId:null}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[{projectId:'one',repository:'team/repo',
      policy:{branchProtection:'enabled',base:'main',mode:'assisted'},tasks:[dashboardTask],stations:[],claims:[{issue:1,developer:'Pat',installation:'stationA',execution:'x',heartbeatAt:5,expiresAt:Date.now()+60000}],
      sources:{tasks:'current',stations:'current',claims:'current'}}]})
  }})})
  function verifyActiveWork() {
    assert.ok(view.find({text:'This workstation'}))
    assert.equal(view.findAll({type:'Text',text:'Edit documentation'}).length,1)
    assert.equal(view.findAll({type:'Text',text:'Separate local session'}).length,1)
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
  assert.ok(view.find({text:'Open issue'}))
  assert.ok(view.find({text:'Open project'}))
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
