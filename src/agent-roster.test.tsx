import {Stack} from 'orca'
import {assert,mount,test,type TreeSnapshot} from 'orca/testing'
import {branchBars,branchDetails} from './branch-progress-test-helpers'
import {compactTeamRoster,projectActiveBranches,resetBranchPage,type RosterStation} from './agent-roster'
import type {DashboardTask,OverviewProject,Ownership,ProjectInventory} from './protocol'
import type {NativeSession} from './protocol'

const station: RosterStation={key:'local',title:'Studio-Mac',state:'Connected',tone:'success',detail:''}
const evidenceStatus=/^(Waiting for repository evidence|Next branch milestone: Open a pull request|Issue estimate paused)$/
function visibleCaptions(view:Awaited<ReturnType<typeof mount>>, match:string|RegExp) {
  const summaries=view.findAll({type:'Markdown'}).flatMap(node=>{
    const summary=/^<details><summary title="[^"]*">([^<]+)<\/summary>/.exec(String(node.props.content))?.[1]
    return summary && summary!=='&nbsp;' ? [summary] : []
  })
  const text=view.findAll({type:'Text',text:match}).map(node=>node.text)
  return text.concat(summaries.filter(summary=>typeof match==='string' ? summary===match : match.test(summary)))
}

function project(projectId:string, tasks:DashboardTask[], claims:Ownership[], overrides:Partial<OverviewProject>={}):OverviewProject {
  return {projectId,repository:'studio/'+projectId,tasks,claims,localInstallation:'mine',stations:[],
    sources:{tasks:'current',claims:'current',stations:'current'},...overrides}
}
function task(number:number,title:string,overrides:Partial<DashboardTask>={}):DashboardTask {
  return {id:String(number),issue:'#'+number,title,stage:'active',state:'IMPLEMENTING',role:'author',agent:'Codex',execution:'run'+number,
    effort:{completedUnits:3,remainingUnits:1,percentRemaining:25,observedAt:Date.now()},dependencies:[],validation:'',
    retries:0,activity:[],actions:[],...overrides}
}
function claim(issue:number,installation:string,overrides:Partial<Ownership>={}):Ownership {
  return {issue,installation,developer:installation==='mine'?'Pat':'Mira',execution:'run'+issue,heartbeatAt:Date.now(),
    expiresAt:Date.now()+60_000,...overrides}
}
function session(projectId:string,workspaceId:string,overrides:Partial<NativeSession>={}):NativeSession {
  return {projectId,workspaceId,workspaceName:'Worktree',title:'Native task',provider:'Codex',state:'working',
    local:true,terminalId:'term',dispatchedTask:true,...overrides}
}
function compact(projects:OverviewProject[],sessions:NativeSession[]=[],stations=[station],pausedProject?:string,
    localStation?:ProjectInventory['localStation']) {
  const inventory:ProjectInventory={partial:false,projects:[{id:'atlas',name:'Atlas',kind:'git',local:true,hidden:false,
    workspaces:2,working:2,waiting:0,partial:false}],nativeSessions:sessions,localStation}
  return mount(()=><Stack>{compactTeamRoster(stations,projects,inventory,pausedProject)}</Stack>)
}

function activity(issueIds:number[], completed=3,total=4) {
  return {repository:'studio/atlas',observedAt:Date.now(),base:'main',partial:false,pulls:[],issues:issueIds.map(number=>({
    number,title:'Issue '+number,url:'https://github.com/studio/atlas/issues/'+number,labels:[],assignees:[],subIssues:{completed,total}
  }))}
}

test('All shows separate ETA rows for native agents on one branch and hides sessions outside the visible project scope',async()=>{
  const work=session('atlas','w',{branch:'fix/search',provider:'codex'})
  const v=await compact([], [work,{...work,workspaceId:'w2',terminalId:'other'},
    {...work,projectId:'absent',branch:'hidden-private-branch'}])
  assert.equal(v.findAll({type:'Text',text:'fix/search'}).length,2)
  assert.ok(v.find({text:'Atlas · Codex 1'}))
  assert.ok(v.find({text:'Atlas · Codex 2'}))
  assert.equal(v.find({text:'hidden-private-branch'}),null)
  assert.equal(visibleCaptions(v,evidenceStatus).length,2)
  await v.unmount()
})

test('a partial ledger still shows confirmed local branch activity without attaching an unverified estimate',async()=>{
  const owned=task(8,'Working',{journal:true,nativeSession:{workspace:'w',terminal:'term'}})
  const run=project('atlas',[owned],[claim(8,'mine',{branch:'claimed'})])
  run.sources.claims='partial'
  const v=await compact([run],[session('atlas','w',{branch:'observed'})])
  assert.ok(v.find({text:'observed'}))
  assert.ok(visibleCaptions(v,evidenceStatus).length)
  assert.equal(v.find({type:'Progress'}),null)
  await v.unmount()
})

test('All shows the whole issue checklist when the review assignment reports completion',async()=>{
  const review=task(8,'Review parser',{journal:true,state:'REVIEWING',stage:'review',role:'reviewer',agent:'Claude',workspace:'author-tree',
    nativeSession:{workspace:'review-tree',terminal:'owned',branch:'user/review-8'},effort:{completedUnits:10,remainingUnits:0,percentRemaining:0,observedAt:Date.now()}})
  const p=project('atlas',[review],[claim(8,'mine',{branch:'story/issue-8'})],{repositoryActivity:activity([8],1,9)})
  const native=session('atlas','review-tree',{terminalId:'owned',branch:'user/review-8',provider:'Claude'})
  const peer=session('atlas','author-tree',{terminalId:'owned',branch:'user/author-8',provider:'codex'})
  const v=await compact([p],[native,peer])
  assert.equal(v.findAll({text:'user/review-8'}).length,1)
  assert.ok(v.find({text:'Atlas · Claude Code · #8'}))
  assert.ok(v.find({text:'user/author-8'}))
  assert.equal(v.findAll({type:'Progress'}).length,1)
  assert.equal(v.find({type:'Progress'})?.props.value,89)
  assert.ok(v.find({type:'Text',text:'89% left'}))
  assert.equal(visibleCaptions(v,evidenceStatus).length,2)
  assert.equal(v.find({text:/story\/issue-8/}),null)
  await v.unmount()
})

test('All omits paused, expired and inactive assignments and stations with no working branches',async()=>{
  const owned=task(8,'Local task',{journal:true,nativeSession:{workspace:'w',terminal:'term',branch:'observed'}})
  const run=project('atlas',[owned],[claim(8,'mine',{branch:'claimed'})])
  const native=session('atlas','w',{branch:'observed'})
  const cases:[OverviewProject,NativeSession,string?][]=[
    [run,native,'atlas'],
    [run,{...native,state:'waiting'}],
    [run,{...native,state:'done'}],
    [{...run,tasks:[{...owned,state:'Paused / IMPLEMENTING'}]},native],
    [{...run,claims:[claim(8,'mine',{expiresAt:Date.now()-1})]},native]
  ]
  for (const [projectRow,sessionRow,paused] of cases) {
    const v=await compact([projectRow],[sessionRow],[station],paused)
    assert.ok(v.find({text:'No active branches reported.'}))
    assert.equal(v.find({text:'Studio-Mac'}),null)
    assert.equal(v.find({type:'Progress'}),null)
    await v.unmount()
  }
})

test('All labels owner-reported execution branches, requires current matching role and owner evidence and pages overflow',async()=>{
  const now=Date.now()
  const staleEffort={completedUnits:2,remainingUnits:2,percentRemaining:50,observedAt:now-16*60_000}
  const tasks=[task(1,'Shared'),task(2,'Stale estimate',{effort:staleEffort}),task(3,'No estimate',{effort:undefined}),task(4,'Fourth'),
    task(5,'Old owner'),task(6,'Stale report'),task(7,'Stale role',{role:'reviewer'})]
  const claims=tasks.map((_,i)=>claim(i+1,'peer',{branch:'story/'+(i+1)}))
  claims[4].execution='replaced'
  claims[5].heartbeatAt=now-16*60_000
  claims.push(claim(8,'unrelated',{branch:'story/8'}))
  const p=project('atlas',tasks,claims,{repositoryActivity:activity([1])})
  const v=await compact([p],[],[station,{...station,key:'peer',title:'Build-PC',state:'Connected',assigned:4},
    {...station,key:'old',title:'Historical',state:'Last observed'}])
  assert.ok(v.find({text:'Build-PC'}))
  assert.equal(v.find({text:'Historical'}),null)
  assert.equal(v.find({text:'Studio-Mac'}),null)
  assert.ok(v.find({text:'story/1'}))
  assert.equal(visibleCaptions(v,evidenceStatus).length,3)
  assert.equal(v.findAll({type:'Progress'}).length,1)
  assert.equal(v.find({text:'story/4'}),null)
  assert.equal(v.find({text:'Previous items',type:'Button'})?.props.disabled,true)
  assert.ok(v.find({text:'1 / 2'}))
  await v.press({text:'Next items'})
  assert.ok(v.find({text:'story/4'}))
  assert.ok(v.find({text:'2 / 2'}))
  assert.equal(v.find({text:'Next items',type:'Button'})?.props.disabled,true)
  assert.equal(v.findAll({type:'Text',text:/^story\//}).length,1)
  await v.press({text:'Previous items'})
  assert.ok(v.find({text:'story/1'}))
  assert.deepEqual(v.errors,[])
  await v.unmount()
})

function selectedBranches(projects:OverviewProject[], sessions:NativeSession[], options:{
  projectId?:string; stations?:RosterStation[]; partial?:boolean; paused?:string
  localStation?:ProjectInventory['localStation']
}={}) {
  const inventory:ProjectInventory={partial:!!options.partial,nativeSessions:sessions,nativeSessionsPartial:!!options.partial,
    localStation:options.localStation,
    projects:['atlas','tools'].map(id=>({id,name:id==='atlas'?'Atlas':'Tools',kind:'git',local:true,hidden:false,workspaces:2,
      working:sessions.filter(s=>s.projectId===id && s.state==='working').length,waiting:0,partial:!!options.partial}))}
  return mount(()=><Stack>{projectActiveBranches(options.stations ?? [station],projects,inventory,options.projectId ?? 'atlas',options.paused)}</Stack>)
}

test('both rosters keep keyed agents distinct, reconcile managed duplicates and page a shared branch',async()=>{
  const now=Date.now()
  const branch='feature/search'
  const atlas=project('atlas',[task(8,'Local',{journal:true,nativeSession:{workspace:'w',terminal:'term',branch}}),task(9,'Peer')],
    [claim(8,'mine',{branch}),claim(9,'peer',{branch,heartbeatAt:now-1000})],{repositoryActivity:activity([8,9])})
  const local=session('atlas','w',{branch,agentKey:'private-agent-local',dispatchedTask:undefined})
  const other={...local,workspaceId:'other',terminalId:'other',agentKey:'private-agent-other'}
  const reports=[
    {projectId:'atlas',branch,provider:'codex',agentKey:'private-agent-peer',issue:9},
    {projectId:'atlas',branch,provider:'codex',agentKey:'private-agent-extra'},
    {projectId:'atlas',branch,provider:'codex',issue:9}
  ]
  const stations:RosterStation[]=[
    {...station,key:'peer',title:'Build-PC',observedAt:now,assigned:1,branchReports:[...reports,reports[0],
      {...reports[0],branch:'outdated',at:now-60_000}]},
    {...station,key:'other-peer',title:'Review-PC',observedAt:now,branchReports:[reports[1]]}
  ]
  const localStation={name:'Local laptop',at:now}
  for (const selected of [false,true]) {
    const sessions=[local,other,{...local}]
    const v=selected ? await selectedBranches([atlas],sessions,{stations,localStation}) :
      await compact([atlas],sessions,stations,undefined,localStation)
    try {
      const pages:string[]=[]
      const bars:string[]=[]
      for (const page of [1,2]) {
        assert.ok(v.find({text:page+' / 2'}))
        assert.equal(v.findAll({type:'Text',text:branch}).length,page===1 ? 3 : 2)
        assert.equal(v.find({type:'Text',text:/private-agent-|outdated/}),null)
        pages.push(...v.findAll({type:'Text',text:/Codex/}).map(n=>n.text))
        bars.push(...v.findAll({type:'Progress'}).map(n=>String(n.props.label)))
        if (page===1) await v.press({text:'Next items'})
      }
      assert.equal(pages.length,5)
      assert.equal(pages.filter(label=>label.includes('Codex 1')).length,2)
      assert.equal(pages.filter(label=>label.includes('Codex 2')).length,2)
      assert.equal(bars.length,2)
      assert.ok(bars.some(label=>label.startsWith('#8 whole issue')))
      assert.ok(bars.some(label=>label.startsWith('#9 whole issue')))
      assert.deepEqual(v.errors,[])
    } finally { await v.unmount(); resetBranchPage() }
  }
})

test('selected keeps unlinked waiting and blocked agents while All shows only the working rows',async()=>{
  const now=Date.now(), localStation={name:'Local laptop',at:now}
  const p=project('atlas',[],[])
  const waiting=session('atlas','w',{branch:'waiting-local',state:'waiting',agentKey:'private-local',dispatchedTask:undefined})
  const working=session('atlas','other',{branch:'working-local',agentKey:'private-working',dispatchedTask:undefined})
  const peer:RosterStation={...station,key:'peer',title:'Build-PC',observedAt:now,branchReports:[
    {projectId:'atlas',branch:'blocked-peer',provider:'codex',agentKey:'private-peer',state:'blocked'}]}
  const selected=await selectedBranches([p],[waiting,working],{stations:[peer],localStation})
  try {
    assert.ok(selected.find({text:'Codex · Local laptop'}))
    assert.ok(selected.find({text:'Codex · Build-PC'}))
    assert.ok(selected.find({text:'Waiting · ETA paused'}))
    assert.ok(selected.find({text:'Blocked · ETA paused'}))
    assert.equal(visibleCaptions(selected,evidenceStatus).length,1)
  } finally { await selected.unmount() }
  const all=await compact([p],[waiting,working],[peer],undefined,localStation)
  try {
    assert.ok(all.find({text:'Local laptop'}))
    assert.ok(all.find({text:'working-local'}))
    assert.equal(all.find({text:/waiting-local|blocked-peer/}),null)
  } finally { await all.unmount() }
})

test('a newer claim heartbeat does not duplicate or reactivate an agent with fresh keyed presence',async()=>{
  const now=Date.now()
  for (const issue of [8,undefined]) {
    const p=project('atlas',[task(8,'Peer')],[claim(8,'peer',{branch:'feature',heartbeatAt:now})])
    const peer:RosterStation={...station,key:'peer',title:'Build-PC',observedAt:now-30_000,assigned:1,branchReports:[
      {projectId:'atlas',branch:'feature',provider:'codex',agentKey:'private-peer',state:'waiting',issue}]}
    const all=await compact([p],[],[peer])
    try { assert.equal(all.find({text:'feature'}),null) } finally { await all.unmount() }
    const selected=await selectedBranches([p],[],{stations:[peer]})
    try {
      assert.equal(selected.findAll({text:'Waiting · ETA paused'}).length,1)
      assert.equal(visibleCaptions(selected,evidenceStatus).length,0)
    } finally { await selected.unmount() }
  }
})

test('ambiguous peer issue links retain both observed states without assigning a claim role',async()=>{
  const now=Date.now()
  const p=project('atlas',[task(8,'Peer',{effortState:'paused'})],[claim(8,'peer',{branch:'feature',heartbeatAt:now})],
    {repositoryActivity:activity([8])})
  const presence={projectId:'atlas',branch:'feature',provider:'codex',issue:8}
  const peer:RosterStation={...station,key:'peer',title:'Build-PC',observedAt:now,assigned:1,branchReports:[
    {...presence,agentKey:'private-working'}, {...presence,agentKey:'private-waiting',state:'waiting'}]}
  const all=await compact([p],[],[peer])
  const selected=await selectedBranches([p],[],{stations:[peer]})
  try {
    for (const [view,expected] of [[all,1],[selected,2]] as const) {
      assert.equal(view.findAll({type:'Text',text:'feature'}).length,expected)
      assert.equal(view.findAll({type:'Progress',label:/#8 whole issue/}).length,expected)
      assert.equal(view.findAll({text:'Waiting · ETA paused'}).length,expected-1)
      assert.equal(view.find({type:'Text',text:/Implementation|^Paused · ETA paused$/}),null)
    }
  } finally { await all.unmount(); await selected.unmount() }
})

test('a journal receipt on a repeated terminal leaves each native agent in its observed state',async()=>{
  const branch='feature', linkedIssue={repository:'studio/atlas',number:8}
  const owned=task(8,'Local',{journal:true,state:'Paused / IMPLEMENTING',nativeSession:{workspace:'same',terminal:'term',branch}})
  const p=project('atlas',[owned],[claim(8,'mine',{branch})],{repositoryActivity:activity([8])})
  const working=session('atlas','same',{branch,linkedIssue,agentKey:'private-working'})
  const waiting={...working,agentKey:'private-waiting',state:'waiting' as const}
  for (const [view,expected] of [[await compact([p],[waiting,working]),1],
    [await selectedBranches([p],[waiting,working]),2]] as const) {
    try {
      assert.equal(view.findAll({type:'Text',text:branch}).length,expected)
      assert.equal(view.findAll({type:'Progress',label:/#8 whole issue/}).length,expected)
      assert.equal(view.findAll({text:'Waiting · ETA paused'}).length,expected-1)
      assert.equal(view.find({type:'Text',text:/Implementation|^Paused · ETA paused$/}),null)
    } finally { await view.unmount() }
  }
})

test('selected accepts keyed presence and issue closure evidence from the same repository on another checkout',async()=>{
  const now=Date.now()
  const atlas=project('atlas',[],[],{repositoryActivityStatus:'unavailable'})
  const repositoryActivity=activity([9])
  repositoryActivity.issues[0]=Object.assign(repositoryActivity.issues[0],{goalEta:now+9*60_000})
  const clone=project('clone',[],[],{repository:atlas.repository,repositoryActivity})
  const peer:RosterStation={...station,key:'peer',title:'Build-PC',observedAt:now,branchReports:[
    {projectId:'clone',branch:'feature',provider:'codex',agentKey:'private-peer',issue:9},
    {projectId:'atlas',branch:'old-feature',provider:'codex',agentKey:'private-peer',issue:9,at:now-1000}]}
  const v=await selectedBranches([atlas,clone],[],{stations:[peer]})
  try {
    assert.ok(v.find({text:'feature'}))
    assert.ok(v.find({text:'#9 · Codex · Build-PC'}))
    assert.ok(v.find({text:'Issue closure ETA 9 min left'}))
    assert.equal(v.find({text:'old-feature'}),null)
    assert.equal(v.findAll({type:'Progress'}).length,1)
  } finally { await v.unmount() }
})

test('selected project pairs a reviewer with the exact native worktree, shows each agent on a shared branch and isolates parallel projects',async()=>{
  const review=task(8,'Review parser',{journal:true,state:'REVIEWING',stage:'review',role:'reviewer',agent:'Claude',workspace:'author-tree',
    nativeSession:{workspace:'review-tree',terminal:'owned',branch:'feature/review'},effort:{completedUnits:10,remainingUnits:0,percentRemaining:0,observedAt:Date.now()}})
  const atlas=project('atlas',[review,task(12,'Publish docs')],[claim(8,'mine',{branch:'story/issue-8'}),claim(12,'peer',{branch:'feature/docs'})],{repositoryActivity:activity([8,12])})
  const tools=project('tools',[{...review,agent:'Tools provider'}],[claim(8,'mine',{branch:'tools/8'})])
  const v=await selectedBranches([tools,atlas],[
    session('atlas','review-tree',{terminalId:'owned',branch:'feature/review',provider:'Claude'}),
    session('atlas','author-tree',{terminalId:'owned',branch:'feature/docs'}),
    session('tools','review-tree',{terminalId:'owned',branch:'feature/review',provider:'Tools provider'}),
    session('tools','other',{branch:'tools/private'})])
  assert.ok(v.find({type:'Heading',text:'Branch progress'}))
  assert.equal(v.findAll({type:'Text',text:'feature/review'}).length,1)
  assert.equal(v.findAll({type:'Text',text:'feature/docs'}).length,2)
  assert.ok(v.find({text:'#8 · Claude Code · Review · Studio-Mac'}))
  assert.ok(v.find({text:'#12 · Codex · Implementation'}))
  assert.ok(v.find({text:'Codex · Studio-Mac'}))
  assert.equal(v.find({type:'Progress',label:/^#8 whole issue/})?.props.value,25)
  assert.equal(v.find({type:'Progress',label:/^#12 whole issue/})?.props.value,25)
  assert.equal(visibleCaptions(v,evidenceStatus).length,3)
  assert.equal(v.find({text:/Tools provider|tools\/private|story\/issue-8/}),null)
  assert.deepEqual(v.errors,[])
  await v.unmount()
})

test('selected project keeps working branches visible without stale, malformed or reassigned percentages',async()=>{
  const estimate=task(1,'Example').effort!
  const owned=task(1,'Previous execution',{journal:true,nativeSession:{workspace:'local',terminal:'term'}})
  const stale=task(2,'Old estimate',{effort:{...estimate,observedAt:Date.now()-16*60_000}})
  const invalid=task(3,'Mismatched units',{effort:{...estimate,percentRemaining:94}})
  const atlas=project('atlas',[owned,stale,invalid],[claim(1,'mine',{execution:'new-execution'}),
    claim(2,'peer',{branch:'peer/stale'}),claim(3,'peer',{branch:'peer/invalid'})])
  const v=await selectedBranches([atlas],[session('atlas','local',{branch:'local/reassigned'})])
  for (const branch of ['local/reassigned','peer/stale','peer/invalid']) assert.ok(v.find({type:'Text',text:branch}))
  assert.equal(visibleCaptions(v,evidenceStatus).length,3)
  assert.equal(v.find({type:'Progress'}),null)
  assert.equal(v.find({text:/% remaining|Previous execution/}),null)
  await v.unmount()
})

test('a reused native terminal cannot give its replacement branch the previous assignment',async()=>{
  const receipt={workspace:'w',terminal:'term'}
  const native=session('atlas','w',{branch:'replacement'})
  for (const nativeSession of [receipt,{...receipt,branch:'original'}]) {
    const old=task(8,'Previous execution',{journal:true,nativeSession})
    const p=project('atlas',[old],[claim(8,'mine',{branch:'original'})],{repositoryActivity:activity([8])})
    for (const v of [await compact([p],[native]),await selectedBranches([p],[native])]) {
      try {
        assert.ok(v.find({text:'replacement'}))
        assert.equal(v.find({type:'Progress'}),null)
        assert.equal(v.find({text:/#8/}),null)
      } finally { await v.unmount() }
    }
  }
})

test('a paused journal cannot revive a finished or missing session in the selected project',async()=>{
  const paused=task(8,'Old assignment',{state:'Paused / IMPLEMENTING',journal:true,nativeSession:{workspace:'w',terminal:'term'}})
  const p=project('atlas',[paused],[claim(8,'mine',{branch:'original'})],{repositoryActivity:activity([8])})
  for (const sessions of [[session('atlas','w',{state:'done',branch:'original'})],[]]) {
    const v=await selectedBranches([p],sessions)
    try {
      assert.ok(v.find({text:'No local agents are working on a branch in Atlas.'}))
      assert.equal(v.find({type:'Progress'}),null)
    } finally { await v.unmount() }
  }
})

test('selected project distinguishes confirmed local idle from incomplete or paused observations',async()=>{
  const owned=task(1,'Local author',{journal:true,nativeSession:{workspace:'local',terminal:'term',branch:'local/observed'}})
  const atlas=project('atlas',[owned,task(2,'Idle peer')],[claim(1,'mine',{branch:'local/old'}),claim(2,'peer',{branch:'peer/old'})],{repositoryActivity:activity([1])})
  const local=session('atlas','local',{branch:'local/observed'})
  const stations=[station,{...station,key:'peer',title:'Build-PC',state:'Connected',assigned:0}]
  for (const [state,partial,paused,empty] of [
    ['done',false,undefined,'No local agents are working on a branch in Atlas.'],
    ['waiting',true,undefined,'Waiting · ETA paused'],
    ['working',false,'atlas','Paused · ETA paused'],
  ] as const) {
    const v=await selectedBranches([atlas],[{...local,state},session('tools','local',{branch:'tools/active'})],{stations,partial,paused})
    assert.ok(v.find({text:empty}))
    if (state!=='done') assert.equal(v.find({type:'Progress'})?.props.value,25)
    else assert.equal(v.find({type:'Progress'}),null)
    assert.equal(v.find({text:/Estimating|peer\/old|tools\/active/}),null)
    await v.unmount()
  }
})

test('an earlier idle workstation report does not hide a newer verified agent estimate',async()=>{
  const now=Date.now()
  const atlas=project('atlas',[task(2,'Active work')],[claim(2,'peer',{branch:'peer/active',heartbeatAt:now})],{repositoryActivity:activity([2])})
  const peer={...station,key:'peer',title:'Build-PC',observedAt:now-5_000,assigned:0}
  const view=await selectedBranches([atlas],[],{stations:[station,peer]})
  try {assert.equal(view.find({type:'Progress'})?.props.value,25)} finally {await view.unmount()}
})

test('peer idle counts suppress assignments only for their own repository',async()=>{
  const now=Date.now()
  const atlas=project('atlas',[task(8,'Implement')],[claim(8,'peer',{branch:'feature',heartbeatAt:now-2000})],
    {repositoryActivity:activity([8])})
  const tools=project('tools',[],[])
  for (const repository of [tools.repository,atlas.repository]) {
    const peer={...station,key:'peer',assigned:0,observedAt:now,
      counts:new Map([[repository,{assigned:0,at:now,empty:false}]])}
    const stations=[station,peer]
    for (const view of [await compact([atlas,tools],[],stations),await selectedBranches([atlas,tools],[],{stations})]) {
      try {
        assert.equal(!!view.find({text:'feature'}),repository!==atlas.repository)
        assert.equal(!!view.find({type:'Progress',label:/#8 whole issue/}),repository!==atlas.repository)
      } finally {await view.unmount()}
    }
  }
})

test('both views reconcile peer presence with the verified suspension heartbeat',async()=>{
  const now=Date.now(), heartbeatAt=now-2000
  const atlas=project('atlas',[task(8,'Implement',{effortState:'paused'})],[claim(8,'peer',{branch:'feature',heartbeatAt})],
    {repositoryActivity:activity([8,9])})
  for (const [offset,issue,execution,paused] of [
    [-12*60_000,8,'run8',true],[-1,8,'run8',true],[0,8,'run8',true],
    [1,8,'run8',false],[60_000,8,'run8',true],[-1,9,'run8',false],[-1,8,'replaced',false]
  ] as const) {
    const p={...atlas,claims:[{...atlas.claims[0],execution}]}
    const stations=[station,{...station,key:'peer',observedAt:now,assigned:1,branchReports:[
      {projectId:'atlas',branch:'feature',provider:'codex',issue,at:heartbeatAt+offset}]}]
    const all=await compact([p],[],stations)
    try {
      assert.equal(!!all.find({text:'feature'}),!paused)
      assert.equal(all.findAll({type:'Progress',label:new RegExp('#'+issue+' whole issue')}).length,paused ? 0 : 1)
    } finally {await all.unmount()}
    const selected=await selectedBranches([p],[],{stations})
    try {
      assert.ok(selected.find({text:'feature'}))
      assert.equal(!!selected.find({text:'Paused · ETA paused'}),paused || issue===9)
      assert.equal(selected.findAll({type:'Progress'}).length,issue===9 ? 2 : 1)
      assert.ok(selected.find({type:'Progress',label:new RegExp('#'+issue+' whole issue')}))
    } finally {await selected.unmount()}
  }
})

test('the selected footer preserves the paused journal assignment role and All omits it',async()=>{
  const role=task(8,'Review',{state:'Paused / REVIEWING',stage:'review',role:'reviewer',journal:true,
    nativeSession:{workspace:'w',terminal:'term',branch:'review'}})
  const p=project('atlas',[role],[claim(8,'mine',{branch:'review'})],{repositoryActivity:activity([8])})
  const runs=[session('atlas','w',{branch:'review'})]
  const selected=await selectedBranches([p],runs)
  try {
    assert.ok(selected.find({text:'#8 · Codex · Review · '+station.title}))
    assert.ok(selected.find({text:'Paused · ETA paused'}))
  } finally {await selected.unmount()}
  const all=await compact([p],runs)
  try {assert.equal(all.find({text:'review'}),null)} finally {await all.unmount()}
})

test('All requires a named connected workstation for each branch while selected projects retain unattributed active branches',async()=>{
  const uuid='01234567-89ab-cdef-0123-456789abcdef'
  const stations=[
    {...station,title:' '},
    {...station,key:uuid,title:'Old-PC',observedAt:Date.now()-30*60_000},
    {...station,key:'lease',title:'Mira',state:'Lease active'},
    {...station,key:'connected',title:'Build-PC',assigned:1,observedAt:Date.now()}
  ]
  const tasks=[task(1,'Old report'),task(2,'Lease only'),task(3,'Active peer')]
  const atlas=project('atlas',tasks,[claim(1,uuid,{branch:'stale/station'}),claim(2,'lease',{branch:'lease/only'}),
    claim(3,'connected',{branch:'build/release'})],{repositoryActivity:activity([1,2,3])})
  const local=session('atlas','local',{branch:'topic/local'})
  const all=await compact([atlas],[local],stations)
  assert.ok(all.find({text:'Build-PC'}))
  assert.ok(all.find({text:'build/release'}))
  assert.equal(all.findAll({type:'Progress'}).length,1)
  assert.equal(all.find({text:/Mira|Old-PC|Workstation|01234567|topic\/local|stale\/station|lease\/only/i}),null)
  await all.unmount()

  const selected=await selectedBranches([project('atlas',tasks.slice(0,2),atlas.claims.slice(0,2),{repositoryActivity:activity([1,2])})],[local],{stations})
  for (const branch of ['topic/local','lease/only','stale/station']) assert.ok(selected.find({text:branch}))
  assert.equal(selected.findAll({type:'Progress'}).length,2)
  assert.equal(visibleCaptions(selected,evidenceStatus).length,3)
  assert.ok(selected.find({text:'Codex'}))
  assert.equal(selected.find({text:/Mira|Old-PC|Workstation|01234567/i}),null)
  await selected.unmount()
})

test('external branch reports are project and station scoped and never duplicate a managed assignment or a local session',async()=>{
  const report={projectId:'atlas',branch:'feature/peer',provider:'codex',dispatchedTask:true as const}
  const peer:RosterStation={...station,key:'peer',title:'Build-PC',observedAt:Date.now(),assigned:0,
    branchReports:[report,report,{...report,projectId:'tools',branch:'tools/private'}]}
  const atlas=project('atlas',[],[])
  const local=session('atlas','w',{branch:report.branch})
  const stations=[peer,{...station,branchReports:[{...report,branch:'local/duplicate'}]},
    {...peer,key:'mine',branchReports:[{...report,branch:'self/report'}]},
    {...peer,key:'old',observedAt:Date.now()-30*60_000,branchReports:[{...report,branch:'expired'}]},
    {...peer,key:'lease',state:'Lease active',branchReports:[{...report,branch:'lease-only'}]}]
  const selected=await selectedBranches([atlas,project('tools',[],[])],[local],{stations})
  assert.ok(selected.find({text:'Codex · Build-PC'}))
  assert.ok(selected.find({text:'Codex · Studio-Mac'}))
  assert.equal(visibleCaptions(selected,evidenceStatus).length,2)
  assert.equal(selected.find({type:'Progress'}),null)
  assert.equal(selected.find({text:/tools\/private|local\/duplicate|self\/report|expired|lease-only/}),null)
  await selected.unmount()

  const managed=project('atlas',[task(5,'Author')],[claim(5,peer.key,{branch:report.branch})],{repositoryActivity:activity([5])})
  const all=await compact([managed],[],[{...peer,assigned:1,branchReports:[...peer.branchReports!,{...report,branch:'ordinary'}]}])
  assert.ok(all.find({text:'Build-PC'}))
  assert.ok(all.find({text:'ordinary'}))
  assert.equal(visibleCaptions(all,evidenceStatus).length,2)
  assert.equal(all.findAll({type:'Progress'}).length,1)
  await all.unmount()
})

test('a waiting peer retains its issue measurement on the project and suppresses every live ETA',async()=>{
  const now=Date.now()
  const taskRow=task(8,'Feature',{eta:now+90_000})
  const p=project('atlas',[taskRow],[claim(8,'peer',{heartbeatAt:now-2000,branch:'feature'})],{repositoryActivity:activity([8])})
  const peer:RosterStation={...station,key:'peer',title:'Studio Two',observedAt:now,assigned:1,
    branchReports:[{branch:'feature',projectId:'atlas',provider:'Codex',state:'waiting',issue:8,at:now-1000}]}
  const view=await selectedBranches([p],[],{stations:[peer]})
  assert.equal(view.find({type:'Progress'})?.props.value,25)
  assert.ok(view.find({text:'Waiting · ETA paused'}))
  assert.equal(view.find({text:/Assignment ETA/}),null)
  await view.unmount()
  const all=await compact([p],[],[peer])
  assert.equal(all.find({type:'Progress'}),null)
  assert.equal(all.find({text:'feature'}),null)
  await all.unmount()
})

test('independent sessions use only matching whole-issue evidence and pause the ETA on idle',async()=>{
  const now=Date.now(), forecast={observedAt:now,finishAt:now+80_000,samples:5,percentRemaining:42}
  const p=project('atlas',[],[],{repositoryActivity:{repository:'studio/atlas',base:'main',partial:false,observedAt:now,
    issues:[{number:9,title:'Index',url:'https://github.com/studio/atlas/issues/9',labels:[],assignees:[],subIssues:{completed:3,total:4,eta:now+60_000}}],pulls:[]}})
  const active=session('atlas','w',{branch:'index',linkedIssue:{repository:'studio/atlas',number:9},forecast})
  const view=await selectedBranches([p],[active])
  assert.equal(view.find({type:'Progress'})?.props.value,25)
  assert.ok(view.find({type:'Text',text:'Next branch milestone: Open a pull request'}))
  assert.equal(visibleCaptions(view,'Current turn ≈ 2 min left').length,0)
  assert.ok(branchBars(view)[0].details.includes('Current turn ≈ 2 min left'))
  await view.unmount()
  const waiting=await selectedBranches([p],[{...active,state:'waiting'}])
  assert.equal(waiting.find({type:'Progress'})?.props.value,25)
  assert.ok(waiting.find({text:/Waiting · ETA paused/}))
  assert.equal(waiting.find({text:/Current turn ≈/}),null)
  await waiting.unmount()
  p.repositoryActivity!.issues[0].goalEta=now+18*60_000
  const issueRate=await selectedBranches([p],[active])
  assert.equal(issueRate.find({type:'Progress'})?.props.value,25)
  assert.ok(issueRate.find({text:/^Issue closure ETA 18 min left$/}))
  assert.equal(issueRate.find({text:/Current turn ≈/}),null)
  await issueRate.unmount()
  const noLink=await selectedBranches([p],[{...active,linkedIssue:{repository:'other/atlas',number:9}}])
  assert.ok(noLink.find({type:'Progress',label:/^Current turn, \d+% of estimated time elapsed$/}))
  assert.equal(noLink.findAll({type:'Progress'}).length,1)
  assert.ok(noLink.find({text:'Current turn ≈ 2 min left'}))
  assert.equal(noLink.find({text:/sub-issues/}),null)
  await noLink.unmount()
})

test('expired native forecasts and newer-than-history running turns never acquire a fabricated percentage',async()=>{
  const now=Date.now()
  const peer:RosterStation={...station,key:'peer',observedAt:now,branchReports:[
    {projectId:'atlas',at:now-13*60_000,branch:'old',provider:'codex'}]}
  const view=await selectedBranches([project('atlas',[],[])],[session('atlas','w',{branch:'long',forecastUnavailable:'insufficient-tail',
    forecast:{observedAt:now-120_000,finishAt:now-60_000,samples:3,percentRemaining:10}})],{stations:[peer]})
  assert.ok(visibleCaptions(view,evidenceStatus).length)
  assert.equal(view.find({type:'Text',text:'Few comparable turns lasted this long'}),null)
  assert.ok(branchDetails(view).some(details=>details.includes('Few comparable turns lasted this long')))
  assert.equal(view.find({text:/Current turn ≈/}),null)
  assert.equal(view.find({text:'old'}),null)
  assert.equal(view.find({type:'Progress'}),null)
  await view.unmount()
})

test('the current-turn fallback is session-specific and yields to a fresh first PR forecast',async()=>{
  const now=Date.now(), minute=60_000
  const forecast={observedAt:now,finishAt:now+80_000,samples:5,percentRemaining:42}
  const firstPrForecasts=[{projectId:'atlas',branch:'feature',startedAt:now-45*minute,observedAt:now,eta:now+15*minute,samples:7,etaLow:now+6*minute,etaHigh:now+55*minute}]
  const repositoryActivity={...activity([]),firstPrForecasts}
  const p=project('atlas',[],[],{repositoryActivity})
  const native=session('atlas','w',{branch:'feature',forecast})
  const stations=[station,{...station,key:'peer',observedAt:now,branchReports:[
    {projectId:'atlas',branch:'feature',provider:'Codex',agentKey:'peer-agent',forecast},
    {projectId:'atlas',branch:'peer-untimed',provider:'Codex',agentKey:'untimed'}]}]
  for (const view of [await compact([p],[native],stations),await selectedBranches([p],[native],{stations})]) {
    try {
      assert.ok(view.find({text:'First PR ETA 15 min left'}))
      const first=branchBars(view).find(bar=>bar.label==='First PR, 75% of estimated time elapsed')
      assert.equal(first?.value,75)
      for (const text of ['Range 6 min–55 min left','Based on 7 observed branches']) {
        assert.equal(view.find({type:'Text',text}),null)
        assert.ok(first?.details.includes(text),text)
      }
      assert.equal(view.findAll({text:'Current turn ≈ 2 min left'}).length,1)
      assert.equal(visibleCaptions(view,'Next branch milestone: Open a pull request').length,1)
      assert.ok(view.find({type:'Text',text:'peer-untimed'}))
      assert.equal(view.find({type:'Text',text:'Current turn · Waiting for agent to finish'}),null)
      assert.ok(branchDetails(view).some(details=>details.includes('Current turn · Waiting for agent to finish')))
      const turn=branchBars(view).find(bar=>/^Current turn, \d+% of estimated time elapsed$/.test(bar.label))
      assert.ok(turn &&
        turn.details.includes('Next branch milestone: Open a pull request') &&
        turn.details.includes('Based on 5 comparable turns'))
      assert.equal(view.findAll({type:'Progress'}).length,2)
    } finally {await view.unmount()}
  }
  const paused=await selectedBranches([p],[native],{paused:'atlas',stations:[station]})
  try {
    assert.ok(paused.find({text:'Paused · ETA paused'}))
    assert.equal(paused.find({text:/First PR ETA|Current turn ≈/}),null)
    assert.equal(paused.find({type:'Progress'}),null)
  } finally {await paused.unmount()}
  const otherProject=await compact([{...p,repositoryActivity:{...repositoryActivity,
    firstPrForecasts:firstPrForecasts.map(row=>({...row,projectId:'separate-clone'}))}}],[native])
  try { assert.equal(otherProject.find({text:/First PR ETA/}),null) }
  finally { await otherProject.unmount() }
  const partial=await compact([{...p,repositoryActivity:{...repositoryActivity,partial:true,openPullTotal:50}}],[native])
  try { assert.ok(partial.find({text:'First PR ETA 15 min left'})) }
  finally { await partial.unmount() }
})

test('Apex stacked branches have one correctly scoped bar per row in Project and All',async()=>{
  const now=Date.now(), minute=60_000
  const crew='Lukkaz/crew-in-core', mo='Lukkaz/mo-wreck-held', sight='Lukkaz/sight'
  const repositoryActivity={...activity([]),pulls:[crew,mo,sight].map((branch,i)=>({
    number:101+i,title:branch,url:'',author:'dev',head:'a'.repeat(40),headRefName:branch,headRepository:'studio/atlas',
    base:'m0-setup',draft:false,merged:false,checks:'UNKNOWN',review:'NONE',issues:[],
    prMergeSteps:{requiredCI:false,requiredReview:false,ci:'unknown' as const,basis:'steps' as const}
  }))}
  const p=project('atlas',[],[],{repositoryActivity}), localStation={name:'Apex',at:now}
  const runs=[session('atlas','crew',{branch:crew,provider:'claude'}),
    session('atlas','mo',{branch:mo,provider:'claude',
      forecast:{observedAt:now,finishAt:now+22*minute,percentRemaining:60,samples:39},
      forecastRange:{etaLow:now+minute,etaHigh:now+62*minute}}),
    session('atlas','sight',{branch:sight,provider:'claude',
      forecast:{observedAt:now,finishAt:now+43*minute,percentRemaining:75,samples:29},
      forecastRange:{etaLow:now+9*minute,etaHigh:now+66*minute}})]
  for (const selected of [false,true]) {
    const view=selected ? await selectedBranches([p],runs,{localStation}) : await compact([p],runs,[station],undefined,localStation)
    try {
      assert.equal(view.findAll({type:'Text',text:'Observed CI unknown'}).length,0)
      assert.equal(view.findAll({type:'Text',text:'Waiting on base'}).length,1)
      assert.equal(view.find({type:'Text',text:/base branch m0-setup/}),null)
      assert.equal(view.findAll({text:selected ? 'Claude Code · Apex' : 'Atlas · Claude Code'}).length,3)
      assert.ok(view.find({text:'Current turn ≈ 22 min left'}))
      assert.ok(view.find({text:'Current turn ≈ 43 min left'}))
      assert.ok(view.find({type:'Text',text:'40%'}))
      assert.ok(view.find({type:'Text',text:'25%'}))
      assert.equal(view.find({type:'Text',text:/^Based on .* comparable turns$|^Observed turn range/}),null)
      const headings=view.findAll({type:'Text',text:/^Lukkaz\//}).map(n=>n.text)
      const bars=branchBars(view)
      assert.deepEqual(headings.map((name,i)=>[name,bars[i]?.label,bars[i]?.value]),[
        [crew,'Waiting for base branch m0-setup',undefined],
        [mo,'Current turn, 40% of estimated time elapsed',40],
        [sight,'Current turn, 25% of estimated time elapsed',25]])
      assert.equal(bars.length,3)
      for (const [index,bar] of bars.entries()) {
        assert.ok(bar.details.includes('Observed CI unknown'))
        assert.ok(bar.details.includes('PR merge depends on base branch m0-setup'))
        const turnDetails=bar.details.filter(text=>/^Based on .* comparable turns$|^Observed turn range/.test(text))
        assert.deepEqual(turnDetails,[
          [],
          ['Observed turn range 1 min–1 hr 2 minutes left','Based on 39 comparable turns'],
          ['Observed turn range 9 min–1 hr 6 minutes left','Based on 29 comparable turns']
        ][index])
      }
      assert.deepEqual(view.errors,[])
    } finally {await view.unmount()}
  }
})

test('a verified PR selection resolves same-head pulls only for the matching workspace',async()=>{
  const now=Date.now(), minute=60_000
  const base={title:'Feature',url:'',author:'dev',head:'a'.repeat(40),headRefName:'feature',headRepository:'studio/atlas',
    base:'main',draft:false,merged:false,checks:'SUCCESS',review:'APPROVED',issues:[]}
  const one={...base,number:100,prMergeForecast:{prOpenedAt:now-15*minute,eta:now+5*minute,samples:5}}
  const two={...base,number:200,prMergeForecast:{prOpenedAt:now-15*minute,eta:now+10*minute,samples:5}}
  const verifiedLinkedPulls=[{projectId:'atlas',workspaceId:'linked',branch:'feature',pull:two}]
  const repositoryActivity={...activity([]),pulls:[one,two],verifiedLinkedPulls}
  const p=project('atlas',[],[],{repositoryActivity})
  const linkedPR={linkedPR:200}
  const runs=[session('atlas','linked',{...linkedPR,branch:'feature'}),session('atlas','other',{...linkedPR,branch:'feature'}),
    session('atlas','unselected',{branch:'feature'})]
  for (const view of [await compact([p],runs),await selectedBranches([p],runs)]) {
    try {
      assert.equal(view.findAll({text:'PR merge ETA 10 min left'}).length,1)
      assert.equal(view.find({text:'PR merge ETA 5 min left'}),null)
      assert.ok(visibleCaptions(view,'Verify the workspace pull request link').length)
      assert.ok(visibleCaptions(view,'Select the pull request for this workspace').length)
    } finally {await view.unmount()}
  }
})

test('missing heads, incomplete inventory, and dated PR forecasts receive different captions',async()=>{
  const now=Date.now(), minute=60_000
  const base={title:'Feature',url:'',author:'dev',head:'a'.repeat(40),headRefName:'feature',headRepository:'studio/atlas',
    base:'main',draft:false,merged:false,checks:'SUCCESS',review:'APPROVED',issues:[],number:100}
  const run=session('atlas','w',{branch:'feature'})
  const unknown={...base,prMergeCi:'unknown' as const,prMergeForecastReason:'unverified' as const}
  const absent={...base,prMergeCi:'not-required' as const,prMergeForecastReason:'history' as const}
  const stacked={...base,base:'stack',prMergeBasePull:99}
  const cases=[
    [{...activity([]),openPullTotal:2},'Waiting for complete open PR inventory'],
    [{...activity([]),openPullTotal:0},'Next branch milestone: Open a pull request'],
    [{...activity([]),pulls:[{...base,checks:'UNKNOWN'}]},'Waiting for CI evidence on this head'],
    [{...activity([]),pulls:[{...base,checks:'NONE'}]},'No CI checks reported for this head'],
    [{...activity([]),pulls:[unknown]},'Waiting for CI evidence on this head'],
    [{...activity([]),pulls:[absent]},'No required CI. PR merge needs comparable history.'],
    [{...activity([]),pulls:[{...base,base:'stack'}]},'PR merge depends on base branch stack'],
    [{...activity([]),pulls:[stacked]},'PR merge depends on PR #99'],
    [{...activity([]),pulls:[{...base,prMergeForecast:{prOpenedAt:now-60*minute,eta:now-minute,samples:5}}]},'PR merge estimate expired'],
    [{...activity([]),pulls:[{...base,prMergeForecast:{prOpenedAt:now-60*minute,eta:now+8*24*60*minute,samples:5}}]},'PR merge estimate beyond 7 days'],
  ] satisfies [NonNullable<OverviewProject['repositoryActivity']>,string][]
  for (const [repositoryActivity,text] of cases) {
    const p=project('atlas',[],[],{repositoryActivity})
    for (const view of [await compact([p],[run]),await selectedBranches([p],[run])]) {
      try {
        assert.ok(view.find({type:'Text',text:'feature'}))
        const bar=view.find({type:'Progress'})
        if (text.startsWith('PR merge depends on ')) {
          assert.ok(view.find({type:'Text',text:'Waiting on base'}),text)
          assert.equal(view.find({type:'Text',text}),null)
          assert.ok(branchBars(view).some(bar=>bar.details.includes(text)),text)
          assert.ok(bar,text)
          assert.equal(bar.props.value,undefined)
        } else {
          assert.equal(visibleCaptions(view,text).length,1,text)
          assert.equal(bar,null)
        }
      } finally {await view.unmount()}
    }
  }
})

test('branch pages clamp after shrink and reset on view, project or repository changes',async()=>{
  const sessions=Array.from({length:7},(_,i)=>session('atlas','w'+i,{branch:'topic/'+i}))
  const inventory:ProjectInventory={partial:false,projects:['atlas','tools'].map(id=>({id,name:id,kind:'git',
    local:true,hidden:false,workspaces:7,working:7,waiting:0,partial:false})),nativeSessions:sessions}
  const projects=[project('atlas',[],[]),project('tools',[],[])]
  let scope:string|undefined
  const v=await mount(()=><Stack>{scope ? projectActiveBranches([station],projects,inventory,scope) :
    compactTeamRoster([station],projects,inventory)}</Stack>)
  try {
    for (const selected of [undefined,'atlas']) {
      scope=selected
      await v.rerender()
      assert.ok(v.find({text:'1 / 3'}))
      function viewport(node:ReturnType<typeof v.tree>):TreeSnapshot|undefined {
        if (!node || typeof node==='string') return
        if (node.type==='Box' && node.props?.scroll==='y') return node
        return node.children?.map(viewport).find(Boolean)
      }
      const full=viewport(v.tree())
      assert.ok(full && Number(full.props?.height)>0)
      await v.press({text:'Next items'})
      await v.press({text:'Next items'})
      assert.ok(v.find({text:'topic/6'}))
      assert.equal(viewport(v.tree())?.props?.height,full.props?.height)
      assert.ok(!JSON.stringify(viewport(v.tree())).includes('Next items'))
      inventory.nativeSessions=sessions.slice(0,2)
      await v.rerender()
      assert.equal(v.find({text:'Next items'}),null)
      assert.equal(viewport(v.tree()),undefined)
      inventory.nativeSessions=sessions
      await v.rerender()
      assert.ok(v.find({text:'1 / 3'}))
      await v.press({text:'Next items'})
    }
    scope='tools'
    await v.rerender()
    scope='atlas'
    await v.rerender()
    assert.ok(v.find({text:'1 / 3'}))
    await v.press({text:'Next items'})
    projects[0].repository='other/atlas'
    await v.rerender()
    assert.ok(v.find({text:'1 / 3'}))
    assert.deepEqual(v.errors,[])
  } finally { await v.unmount() }
})

test('confirmed closed issues leave branch progress on local and shared workstations',async()=>{
  const now=Date.now()
  const data=activity([8],4,4)
  const row=data.issues[0]
  const shared:RosterStation={...station,key:'peer',observedAt:now,branchReports:[{projectId:'atlas',branch:'shared',issue:8,provider:'codex'}]}
  const work=session('atlas','w',{branch:'local',linkedIssue:{repository:'studio/atlas',number:8}})
  const pulls=['shared','local'].map((branch,index)=>({number:50+index,title:'Feature',url:'',author:'dev',
    head:'a'.repeat(40),headRefName:branch,headRepository:data.repository,branchIssue:8,base:'main',
    draft:false,merged:false,checks:'SUCCESS',review:'NONE',issues:[8]}))
  const cases:[NonNullable<OverviewProject['repositoryActivity']>,boolean][]=[
    [data,false],
    [{...data,issues:[],closedIssues:[row]},true],
    [{...data,issues:[],closedIssues:[row],pulls},true],
    [{...data,issues:[],closedIssues:[{...row,completedGoal:true as const}]},true],
    [{...data,issues:[],closedIssues:[{...row,completedGoal:true as const}],observedAt:now-12*60_000},false]
  ]
  for (const [observed,closed] of cases) {
    const p=project('atlas',[],[],{repositoryActivity:observed})
    for (const v of [await compact([p],[work],[station,shared]),await selectedBranches([p],[work],{stations:[station,shared]})]) {
      try {
        assert.equal(!!v.find({text:'local'}),!closed)
        assert.equal(!!v.find({text:'shared'}),!closed)
      } finally { await v.unmount() }
    }
  }
})

test('All uses the canonical origin activity window for a session on a second checkout',async()=>{
  const atlas=project('atlas',[],[])
  const sibling=project('sibling',[],[],{repository:atlas.repository,repositoryActivity:activity([9])})
  const work=session('atlas','w',{branch:'local',linkedIssue:{repository:'studio/atlas',number:9}})
  const v=await compact([sibling,atlas],[work])
  try { assert.equal(v.find({type:'Progress'})?.props.value,25) } finally { await v.unmount() }
})

test('both branch views render earned CI and review progress independently of the ETA',async()=>{
  const now=Date.now()
  const pr={number:50,head:'a'.repeat(40),headRefName:'delivery',headRepository:'studio/atlas',branchIssue:9,base:'main',
    draft:false,merged:false,review:'REVIEW_REQUIRED',checks:'SUCCESS',issues:[9],
    goalSteps:{ci:'passed' as const,review:'waiting' as const,requiredCI:true,requiredReview:true,basis:'steps' as const,
      passedChecks:2,totalChecks:2,remaining:50}}
  const p=project('atlas',[],[],{repositoryActivity:{...activity([]),observedAt:now,branchEvidence:{issues:[],pulls:[pr]}}})
  const run=session('atlas','w',{branch:'delivery'})
  for (const view of [await compact([p],[run]),await selectedBranches([p],[run])]) {
    try {
      assert.equal(view.find({type:'Progress',label:/PR milestones/})?.props.value,50)
      assert.ok(view.find({type:'Text',text:'50%'}))
      const gates=/Required CI passed.*Required review pending/
      assert.equal(view.find({type:'Text',text:gates}),null)
      assert.ok(branchBars(view).find(bar=>bar.value===50)?.details.some(text=>gates.test(text)))
    } finally {await view.unmount()}
  }
  const linked={...pr,goalSteps:undefined,prMergeSteps:pr.goalSteps}
  const view=await compact([{...p,repositoryActivity:{...activity([]),branchEvidence:{issues:[],pulls:[linked]}}}],[run])
  try {
    assert.equal(view.find({type:'Progress',label:/PR #50 milestones/})?.props.value,50)
  } finally {await view.unmount()}
  for (const completed of [1,4]) {
    const measured={...pr,goalSteps:{...pr.goalSteps,remaining:25}}
    const repositoryActivity={...activity([9],completed,4),branchEvidence:{issues:[],pulls:[measured]}}
    const projectWithChecklist=project('atlas',[],[],{repositoryActivity})
    for (const v of [await compact([projectWithChecklist],[run]),await selectedBranches([projectWithChecklist],[run])]) {
      try {
        const [bar]=branchBars(v)
        const label=completed===1 ? /^#9 whole issue, 75% remaining, 1 of 4 sub-issues closed$/ : /^#9 PR milestones, 75% complete/
        assert.match(bar.label,label)
        assert.equal(bar.value,75)
        assert.ok(v.find({type:'Text',text:completed===1 ? '75% left' : '75%'}))
        assert.ok(bar.details.some(text=>/Required CI passed.*Required review pending/.test(text)))
        assert.equal(v.find({type:'Text',text:'Complete'}),null)
      } finally {await v.unmount()}
    }
  }
})

test('both rosters show one whole-issue median until it expires or the agent waits',async()=>{
  const now=Date.now(), minute=60_000
  const pr={number:50,head:'a'.repeat(40),headRefName:'delivery',headRepository:'studio/atlas',branchIssue:9,base:'main',
    draft:false,merged:false,review:'APPROVED',checks:'SUCCESS',issues:[9],goalEligible:true as const,
    goalForecastRange:{issueStartedAt:now-60*minute,eta:now+40*minute,etaLow:now+15*minute,etaHigh:now+60*minute,samples:6,censored:0,cohort:'green-head' as const}}
  const p=project('atlas',[],[],{repositoryActivity:{...activity([]),partial:true,branchEvidence:{issues:[],pulls:[pr]}}})
  const run=session('atlas','w',{branch:'delivery'})
  for (const v of [await compact([p],[run]),await selectedBranches([p],[run])]) {
    try {
      assert.equal(v.find({type:'Progress',label:/6 completed issues/})?.props.value,40)
      const detail=v.find({text:'Branch progress'}) ? '#9 · Codex · '+station.title : 'Atlas · Codex · #9'
      const eta='Issue closure ETA 40 min left'
      const labels=['40% left',detail,eta]
      const order=v.findAll({}).filter(node=>node.type==='Progress' || node.type==='Text' && labels.includes(node.text))
      assert.deepEqual(order.map(node=>node.type==='Progress' ? 'bar' : node.text),['40% left','bar',detail,eta])
      const details=branchBars(v).find(bar=>bar.value===40)?.details ?? []
      for (const text of ['Approved','Range 15 min–1 hr left','If this commit merges','Based on 6 comparable completions']) {
        assert.equal(v.find({type:'Text',text}),null)
        assert.ok(details.includes(text),text)
      }
    } finally {await v.unmount()}
  }
  const staleProject={...p,repositoryActivity:{...p.repositoryActivity!,observedAt:now-13*minute}}
  for (const stale of [await compact([staleProject],[run]),await selectedBranches([staleProject],[run])]) {
    try {
      assert.ok(stale.find({type:'Text',text:'delivery'}))
      assert.equal(visibleCaptions(stale,'Repository observation is stale').length,1)
      assert.equal(stale.find({type:'Progress'}),null)
      assert.equal(stale.find({type:'Text',text:/40%|Issue closure ETA/}),null)
      assert.ok(!branchDetails(stale).flat().some(text=>/Issue closure ETA|comparable completions/.test(text)))
    } finally {await stale.unmount()}
  }
  const waiting=await selectedBranches([p],[{...run,state:'waiting'}])
  try {
    assert.equal(waiting.find({type:'Progress'}),null)
    assert.ok(waiting.find({text:'Waiting · ETA paused'}))
    assert.ok(!branchDetails(waiting).flat().some(text=>/Issue closure ETA|comparable completions/.test(text)))
  } finally {await waiting.unmount()}
  const expired={...pr,goalForecastRange:{...pr.goalForecastRange,eta:now-minute}}
  const old=await compact([{...p,repositoryActivity:{...activity([]),pulls:[],branchEvidence:{pulls:[expired],issues:[]}}}],[run])
  try {assert.equal(old.find({type:'Progress'}),null)} finally {await old.unmount()}
  const checklist={...pr,goalForecastRange:undefined,goalChecklist:{completed:1,total:4}}
  const counted=await compact([{...p,repositoryActivity:{...activity([]),branchEvidence:{pulls:[checklist],issues:[]}}}],[run])
  try {assert.equal(counted.find({type:'Progress'})?.props.value,75)} finally {await counted.unmount()}
})

test('both rosters put working branches with a bar first across stations and page boundaries',async()=>{
  const p=project('atlas',[],[],{repositoryActivity:activity([9])})
  const linkedIssue={repository:'studio/atlas',number:9}
  const runs=['a','b','c','d','y'].map(branch=>session('atlas',branch,{branch,...(branch==='y'?{linkedIssue}:{})}))
  runs.push(session('atlas','hold',{branch:'00-paused',state:'waiting',linkedIssue}))
  const stations=[station,{...station,key:'peer',observedAt:Date.now(),branchReports:[
    {projectId:'atlas',branch:'z',provider:'codex',issue:9}]}]
  for (const mountView of [()=>compact([p],runs,stations),()=>selectedBranches([p],runs,{stations})]) {
    resetBranchPage()
    const v=await mountView()
    try {
      const names=v.findAll({type:'Text'}).map(node=>node.text).filter(name=>['a','b','c','d','y','z','00-paused'].includes(name))
      assert.deepEqual(names.slice(0,2),['y','z'])
      assert.ok(v.findAll({type:'Text',text:'25% left'}).length>=2)
      await v.press({text:'Next items'})
      assert.equal(v.find({text:'y'}),null)
      assert.equal(v.find({text:'z'}),null)
      await v.press({text:'Previous items'})
      assert.ok(v.find({text:'z'}))
    } finally {await v.unmount();resetBranchPage()}
  }
})

test('an exact PR without a closing issue has its own merge clock and never supplies the ETA for a linked issue',async()=>{
  const now=Date.now(), minute=60_000
  const pr={number:51,head:'b'.repeat(40),headRefName:'release/fix',headRepository:'studio/atlas',base:'main',
    title:'Fix',url:'',author:'pat',draft:false,merged:false,review:'NONE',checks:'PENDING',issues:[] as number[],
    goalLinkMissing:true as const,prMergeForecast:{prOpenedAt:now-60*minute,eta:now+20*minute,etaLow:now+15*minute,etaHigh:now+60*minute,samples:5}}
  const p=project('atlas',[],[],{repositoryActivity:{...activity([9],1,4),pulls:[pr]}})
  const run=session('atlas','w',{branch:'release/fix'})
  for (const v of [await compact([p],[run]),await selectedBranches([p],[run])]) {
    try {
      assert.ok(v.find({text:'PR merge ETA 20 min left'}))
      assert.ok(v.find({type:'Text',text:'25% left'}))
      assert.equal(v.find({type:'Progress',label:/PR #51 time to merge/})?.props.value,25)
    } finally {await v.unmount()}
  }
  const linked=await selectedBranches([p],[{...run,linkedIssue:{repository:p.repository,number:9}}])
  try {
    assert.ok(linked.find({type:'Text',text:'75% left'}))
    assert.ok(linked.find({type:'Text',text:'Verify the pull request closes this issue'}))
    assert.equal(linked.find({type:'Text',text:'PR merge ETA 20 min left'}),null)
    const [bar]=branchBars(linked)
    assert.match(bar.label,/^#9 whole issue, 75% remaining, 1 of 4 sub-issues closed$/)
    assert.ok(bar.details.includes('PR merge ETA 20 min left'))
    assert.ok(bar.details.includes('If the PR merges'))
  } finally {await linked.unmount()}
  p.repositoryActivity!.pulls[0]={...pr,branchIssue:9,issues:[9],goalEligible:true,goalLinkMissing:undefined,
    goalForecast:{eta:now+35*minute,percentComplete:65,etaLow:now+25*minute,etaHigh:now+45*minute,samples:8}}
  for (const view of [await compact([p],[run]),await selectedBranches([p],[run])]) {
    try {
      assert.ok(view.find({type:'Text',text:'release/fix'}))
      assert.ok(view.find({type:'Text',text:'75% left'}))
      assert.ok(view.find({type:'Text',text:'Issue closure ETA 35 min left'}))
      assert.equal(view.find({type:'Text',text:'PR merge ETA 20 min left'}),null)
      const [bar]=branchBars(view)
      assert.match(bar.label,/^#9 whole issue/)
      assert.equal(bar.value,75)
      assert.ok(bar.details.includes('PR merge ETA 20 min left'))
      assert.ok(bar.details.includes('Range 25 min–45 min left'))
      assert.ok(bar.details.includes('Based on 8 comparable completions'))
    } finally {await view.unmount()}
  }
})

test('PR branches precede issue-only work and agents without an assignment or PR',async()=>{
  const data=activity([9])
  const p=project('atlas',[],[],{repositoryActivity:{...data,openPullTotal:1,pulls:[{
    number:81,title:'Release',url:'',author:'pat',head:'a'.repeat(40),headRefName:'z-release',headRepository:data.repository,
    base:'main',draft:false,merged:false,checks:'SUCCESS',review:'APPROVED',issues:[],reviewers:[],overlaps:[],
    goalLinkMissing:true,prMergeForecast:{prOpenedAt:Date.now()-60_000,eta:Date.now()+128*60_000,samples:5}
  }]}})
  const runs=['a-issue','scratch','z-release'].map(branch=>session('atlas',branch,{branch,dispatchedTask:undefined,
    ...(branch==='a-issue' && {linkedIssue:{repository:data.repository,number:9}})}))
  for (const v of [await compact([p],runs),await selectedBranches([p],runs)]) {
    try {
      assert.deepEqual(v.findAll({type:'Text',text:/^(a-issue|scratch|z-release)$/}).map(n=>n.text),['z-release','a-issue','scratch'])
      assert.equal(visibleCaptions(v,evidenceStatus).length,2)
      assert.ok(v.find({text:'PR merge ETA 2 hr 8 minutes left'}))
      assert.ok(v.find({type:'Text',text:/#9/}))
      assert.ok(v.find({type:'Progress',label:/#9 whole issue/}))
    } finally {await v.unmount()}
  }
})

test('both views use draft PRs to identify branch issues and show pending CI separately from timing',async()=>{
  const now=Date.now()
  const prs=[212,206,205].map((number,i)=>({
    number,title:'Feature',url:'',author:'dev',head:'a'.repeat(40),headRefName:'feat/'+i,headRepository:'studio/atlas',
    branchIssue:[138,139,141][i],base:'main',draft:true,merged:false,review:'NONE',checks:'PENDING',issues:[[138,139,141][i]]
  }))
  const data:NonNullable<OverviewProject['repositoryActivity']>={...activity([138,139,141]),pulls:prs,
    issues:[138,139,141].map(number=>({number,title:'Feature',url:'',assignees:[],labels:[]}))}
  const projectRow=project('atlas',[],[],{repositoryActivity:data})
  const runs=[session('atlas','w0',{branch:'feat/0'}),session('atlas','w1',{branch:'feat/1'})]
  const stations=[station,{...station,key:'other',observedAt:now,branchReports:[{projectId:'atlas',branch:'feat/2',provider:'codex'}]}]
  for (const view of [await compact([projectRow],runs,stations),await selectedBranches([projectRow],runs,{stations})]) {
    try {
      const selected=!!view.find({type:'Heading',text:'Branch progress'})
      for (const {branchIssue} of prs) {
        const issue='#'+branchIssue
        assert.ok(view.find({text:selected ? issue+' · Codex · '+station.title : 'Atlas · Codex · '+issue}))
      }
      assert.equal(view.find({type:'Text',text:/PR #|Draft|CI running/}),null)
      assert.equal(visibleCaptions(view,'Waiting for issue closure evidence').length,3)
      assert.equal(view.find({type:'Text',text:'Waiting for CI'}),null)
      assert.equal(branchDetails(view).filter(details=>details.includes('Waiting for CI')).length,3)
      assert.equal(view.find({type:'Progress'}),null)
    } finally { await view.unmount() }
  }
  const [ordinary]=data.pulls
  data.pulls=[{...ordinary,branchIssue:undefined}]
  const partial=await selectedBranches([projectRow],runs,{stations})
  try {
    assert.ok(partial.find({text:'Codex · '+station.title}))
    assert.equal(partial.find({type:'Text',text:/PR #|Draft|Observed branch match|CI running/}),null)
    assert.equal(partial.find({type:'Progress'}),null)
  } finally { await partial.unmount() }
  data.pulls=prs
  data.pulls[0].goalForecast={percentComplete:11,eta:now+18*60_000,etaLow:now+4*60_000,etaHigh:now+190*60_000,samples:6}
  const modeled=await selectedBranches([projectRow],runs,{stations})
  try {
    assert.ok(modeled.find({type:'Text',text:'89% left'}))
    assert.ok(modeled.find({text:'Issue closure ETA 18 min left'}))
    assert.equal(modeled.find({type:'Progress',label:/estimated calendar time from issue creation to closure, based on 6 completed issues$/})?.props.value,89)
  } finally { await modeled.unmount() }
  data.pulls[0].goalForecast.percentComplete=0
  const starting=await compact([projectRow],runs,stations)
  try {
    assert.ok(starting.find({type:'Text',text:'100% left'}))
    assert.ok(starting.find({text:'Issue closure ETA 18 min left'}))
  } finally { await starting.unmount() }
  data.pulls[0].goalForecast=undefined
  data.pulls[0].goalEligible=true
  data.issues[0].subIssues={completed:2,total:3}
  data.issues[0].goalEta=now+14*60_000
  const measured=await compact([projectRow],runs,stations)
  try {
    assert.ok(measured.find({type:'Text',text:'33% left'}))
    assert.ok(measured.find({text:'Issue closure ETA 14 min left'}))
  } finally { await measured.unmount() }
})
