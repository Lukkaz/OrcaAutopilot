import {Stack} from 'orca'
import {assert,mount,test} from 'orca/testing'
import {agentRoster,type RosterStation} from './agent-roster'
import type {DashboardTask,OverviewProject,Ownership,ProjectInventory} from './protocol'
import type {NativeSession} from './project-inventory'

const station: RosterStation={key:'local',title:'This workstation',state:'Connected',tone:'success',detail:''}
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
    local:true,terminalId:'term',...overrides}
}
function render(projects:OverviewProject[], stations:RosterStation[]=[station], sessions:NativeSession[]=[], selected:string|null=null,paused?:string) {
  const inventory:ProjectInventory={partial:false,projects:[],nativeSessions:sessions}
  return mount(()=> <Stack>{agentRoster(stations,projects,inventory,selected,paused)}</Stack>)
}
test('two working chats with the same provider and no terminal or title both remain visible',async()=>{
  const chat=session('atlas','checkout',{terminalId:null,title:null})
  const v=await render([],[],[chat,{...chat}],'atlas')
  assert.equal(v.findAll({type:'Text',text:'Worktree'}).length,2)
  assert.equal(v.findAll({type:'Progress'}).length,0)
  assert.deepEqual(v.errors,[])
  await v.unmount()
})
test('workstations show scoped claims with live role estimates, including zero remaining',async()=>{
  const p=project('atlas',[task(5,'Rebuild index',{journal:true}),task(6,'Check index',{state:'REVIEWING',role:'reviewer',
    agent:'Claude',effort:{completedUnits:10,remainingUnits:0,percentRemaining:0,observedAt:Date.now()}})],
    [claim(5,'mine'),claim(6,'theirs')])
  const v=await render([p,project('private',[task(5,'Private project')],[claim(5,'theirs')])],[station],[],'atlas')
  assert.ok(v.find({text:'This workstation'}))
  assert.ok(v.find({text:'Mira'}))
  assert.ok(v.find({text:'#5 Rebuild index'}))
  assert.ok(v.find({text:'Claude Code · Reviewing'}))
  assert.equal(v.find({type:'Progress',label:/^#5 estimated implementation effort remaining,/})?.props.value,25)
  assert.equal(v.find({type:'Progress',label:/^#6 estimated review effort remaining,/})?.props.value,0)
  assert.equal(v.find({text:/Private project/}),null)
  assert.deepEqual(v.errors,[])
  await v.unmount()
})
test('expired or incomplete ownership cannot place an assignment on a workstation or draw a current estimate',async()=>{
  const expired=project('atlas',[task(7,'Expired')],[claim(7,'someone',{expiresAt:Date.now()-1})])
  const stale=project('tools',[task(7,'Cached')],[claim(7,'someone')],{sources:{tasks:'partial',claims:'partial',stations:'unavailable'}})
  const v=await render([expired,stale],[])
  assert.ok(v.find({text:'Workstation unconfirmed'}))
  assert.ok(v.find({text:'#7 Expired'}))
  assert.ok(v.find({text:'#7 Cached'}))
  assert.equal(v.findAll({text:'Last observed assignment'}).length,2)
  assert.equal(v.find({text:'This workstation'}),null)
  assert.equal(v.find({type:'Progress'}),null)
  await v.unmount()
})
test('after ownership changes no old role, estimate or provider follows a foreign claim',async()=>{
  const old=project('duplicate',[task(5,'Update search',{journal:true,agent:'Old Codex'})],[claim(5,'mine',{heartbeatAt:1})],{repository:'studio/atlas'})
  const current=project('atlas',[task(5,'Update search',{journal:true,agent:'Old Codex'})],[claim(5,'theirs')])
  const v=await render([old,current],[])
  assert.ok(v.find({text:'Mira'}))
  assert.ok(v.find({text:'Claimed'}))
  assert.equal(v.find({text:/Old Codex/}),null)
  assert.equal(v.find({type:'Progress'}),null)
  await v.unmount()
})
test('review terminal identity suppresses just its own session across separate author and reviewer trees',async()=>{
  const review=task(8,'Review parser',{state:'REVIEWING',role:'reviewer',journal:true,workspace:'author-tree',
    nativeSession:{workspace:'review-tree',terminal:'owned'}})
  const native=session('atlas','review-tree',{title:'Native title differs',terminalId:'owned'})
  const peer=session('atlas','review-tree',{title:'Unrelated same provider',terminalId:'other'})
  const p=project('atlas',[review],[claim(8,'mine')])
  const v=await render([p],[],[native,peer])
  assert.ok(v.find({text:'#8 Review parser'}))
  assert.equal(v.find({text:'Native title differs'}),null)
  assert.ok(v.find({text:'Unrelated same provider'}))
  await v.unmount()
  const legacy=await render([{...p,tasks:[{...review,nativeSession:undefined}]}],[],[native])
  assert.ok(legacy.find({text:'Native title differs'}))
  await legacy.unmount()
})
test('a later execution on the same machine cannot inherit the old percent or hide its independent terminal',async()=>{
  const old=task(8,'Old implementation',{journal:true,nativeSession:{workspace:'work',terminal:'term'}})
  const p=project('atlas',[old],[claim(8,'mine',{execution:'later-run-8'})])
  const v=await render([p],[],[session('atlas','work')])
  assert.ok(v.find({text:'Claimed'}))
  assert.ok(v.find({text:'Native task'}))
  assert.equal(v.find({type:'Progress'}),null)
  await v.unmount()
})
test('a paused local task retains its last estimate without a live bar',async()=>{
  const v=await render([project('atlas',[task(8,'Index',{journal:true})],[claim(8,'mine')])],[station],[],'atlas','atlas')
  assert.ok(v.find({text:'Paused · Last agent estimate'}))
  assert.equal(v.find({type:'Progress'}),null)
  await v.unmount()
})
test('native working, waiting and blocked sessions retain exact project, workspace and location evidence',async()=>{
  const p=project('atlas',[task(4,'Managed task',{journal:true,workspace:'same',nativeSession:{workspace:'same',terminal:'term'}})],[claim(4,'mine')])
  const native=session('atlas','same',{title:'Tracking native task'})
  const independent=session('atlas','same',{provider:'Claude',terminalId:'second',title:'Design system',state:'waiting'})
  const foreign=session('other','same',{title:'Pairing remote',state:'blocked',local:false})
  const unknown=session('other','orphan',{title:'Unknown location',local:null})
  const v=await render([p],[],[native,native,independent,independent,foreign,unknown,
    session('atlas','closed',{state:'done',title:'Old task'})])
  assert.ok(v.find({text:'This workstation'}))
  assert.ok(v.find({text:'Workstation unconfirmed'}))
  assert.equal(v.findAll({text:'Design system'}).length,1)
  assert.ok(v.find({text:'Claude Code · atlas · Waiting'}))
  assert.ok(v.find({text:'Codex · other · Blocked'}))
  assert.ok(v.find({text:'Unknown location'}))
  assert.equal(v.find({text:'Tracking native task'}),null)
  assert.equal(v.find({text:'Old task'}),null)
  assert.equal(v.findAll({type:'Progress'}).length,1)
  await v.unmount()
})
test('single-repository All omits redundant counts and repository names while multi-repository All preserves issue context',async()=>{
  const first=project('atlas',[task(5,'Index',{agent:'codex'})],[claim(5,'mine')])
  const row={...station,detail:'1 working'}
  const one=await render([first],[row])
  assert.ok(one.find({text:'Codex · Implementing'}))
  assert.equal(one.find({text:'1 working'}),null)
  assert.equal(one.find({text:/studio\/atlas/}),null)
  await one.unmount()
  const many=await render([first,project('tools',[],[])],[{...row,detail:'3 working'}])
  assert.ok(many.find({text:'Codex · Implementing · studio/atlas'}))
  assert.ok(many.find({text:'3 working'}))
  await many.unmount()
  const unknown=await render([],[{...row,detail:'1 working'}])
  assert.ok(unknown.find({text:'1 working'}))
  await unknown.unmount()
})
test('two assignments per workstation and three workstations per page retain accessible navigation',async()=>{
  const peers=Array.from({length:4},(_,i):RosterStation=>({...station,key:'peer'+i,title:'Developer '+i,state:'Idle'}))
  const tasks=Array.from({length:5},(_,i)=>task(i+1,'Item '+i))
  const v=await render([project('pager',tasks,tasks.map((_,i)=>claim(i+1,'mine')))],[station,...peers],[],'pager')
  assert.ok(v.find({text:'#1 Item 0'}))
  assert.equal(v.find({text:'#3 Item 2'}),null)
  await v.press({type:'Button',text:'Next assignments'})
  assert.ok(v.find({text:'#3 Item 2'}))
  await v.press({type:'Button',text:'Previous assignments'})
  assert.ok(v.find({text:'#1 Item 0'}))
  await v.press({type:'Button',text:'Next workstations'})
  assert.ok(v.find({text:'Developer 3'}))
  assert.equal(v.find({text:'This workstation'}),null)
  await v.press({type:'Button',text:'Previous workstations'})
  assert.ok(v.find({text:'This workstation'}))
  assert.deepEqual(v.errors,[])
  await v.unmount()
})
