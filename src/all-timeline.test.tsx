import {atom,read,set} from 'orca'
import { assert, mockHost, mount, test } from 'orca/testing'
import { timelineList, timelineRows } from './all-timeline'
import type { DashboardTask, OverviewProject } from './protocol'
import type { RepositoryActivity } from './repository-activity'

function project(name:string):OverviewProject {
  const repository='studio/'+name
  return {projectId:name,repository,tasks:[],claims:[],stations:[],sources:{tasks:'current',claims:'current',stations:'current'},
    repositoryActivity:{repository,base:'main',observedAt:1000,partial:false,issues:[],pulls:[]}}
}
const issue=(number:number,updatedAt?:number)=>({number,title:'Issue '+number,url:'',labels:[],assignees:[],updatedAt})
function pull(number:number,updatedAt:number,issues:number[]=[]):RepositoryActivity['pulls'][number] {
  return {number,title:'Pull '+number,url:'',updatedAt,issues,head:'a'.repeat(40),base:'main',
    draft:false,merged:false,review:'NONE',checks:'PENDING',author:'sam'}
}
function task(number:number,activityAt?:number):DashboardTask {
  return {id:'task-'+number,issue:'#'+number,title:'Managed '+number,state:'BLOCKED',stage:'blocked',
    actions:[],activity:[],dependencies:[],retries:0,validation:'',activityAt}
}

test('All uses strict item recency across projects, kinds and states, with undated tasks last',()=>{
  const tools=project('tools'), api=project('api')
  tools.tasks=[task(9),task(3,12)]
  tools.repositoryActivity!.issues=[issue(3,60),issue(2,90)]
  tools.repositoryActivity!.pulls=[pull(7,80)]
  tools.repositoryActivity!.closedPulls=[pull(4,70)]
  api.repositoryActivity!.closedIssues=[issue(3,65)]
  api.repositoryActivity!.observedAt=5000
  const list=()=>timelineRows([api,tools]).map(row=>row.key)
  const expected=['studio/tools/issues/2','studio/tools/pull/7','studio/tools/pull/4','studio/api/issues/3','studio/tools/issues/3','studio/tools/issues/9']
  assert.deepEqual(list(),expected)
  tools.repositoryActivity!.observedAt=10000
  assert.deepEqual(list(),expected)
})

test('All joins same-repository GitHub work, honors a managed PR binding, and deduplicates cloned projects',()=>{
  const tools=project('tools'), api=project('api')
  const tracked={...task(3,10),pr:'https://github.com/studio/tools/pull/6'}
  tools.tasks=[tracked]
  tools.repositoryActivity!.issues=[issue(3,11),issue(5,75)]
  tools.repositoryActivity!.pulls=[pull(6,95),pull(7,100,[3]),pull(8,68,[5])]
  api.repositoryActivity!.issues=[issue(3,98)]
  const clone={...tools,projectId:'clone'}
  const rows=timelineRows([tools,clone,api])
  assert.deepEqual(rows.map(row=>[row.key,row.updatedAt,row.pulls]),[
    ['studio/tools/pull/7',100,undefined],['studio/api/issues/3',98,undefined],
    ['studio/tools/issues/3',95,[6]],['studio/tools/issues/5',75,[8]]])
  assert.equal(rows[2].title,'Managed 3')
})

test('a newer closed PR retains the older open PR and a tracked task opens its actual checkout',()=>{
  const original=project('tools')
  original.repositoryActivity!.issues=[issue(8,20)]
  original.repositoryActivity!.pulls=[pull(11,40,[8])]
  original.repositoryActivity!.closedPulls=[pull(12,100,[8])]
  const clone={...original,projectId:'agent-checkout',tasks:[{...task(5,90),journal:true as const}]}
  const [joined,managed]=timelineRows([original,clone])
  assert.deepEqual(joined.pulls,[12,11])
  assert.equal(joined.status,'1 open PR')
  assert.equal(joined.updatedAt,100)
  assert.equal(managed.projectId,'agent-checkout')
})

test('All shows a newly merged bound PR while its managed journal still shows review',()=>{
  const repo=project('tools')
  const pr=pull(6,20,[3])
  const tracked:DashboardTask={...task(3,10),state:'REVIEWING',stage:'review',head:pr.head,pr:'https://github.com/studio/tools/pull/6'}
  repo.tasks=[tracked]
  repo.repositoryActivity!.pulls=[pr]
  const issue=()=>timelineRows([repo]).find(row=>row.key==='studio/tools/issues/3')!
  assert.equal(issue().status,'Reviewing')
  pr.merged=true
  assert.equal(issue().status,'PR merged')
  assert.equal(issue().tone,'success')
  assert.equal(issue().updatedAt,20)
  assert.equal(tracked.state,'REVIEWING')
  for (const clock of [20,30,undefined]) {
    tracked.activityAt=clock
    assert.equal(issue().status,'Reviewing')
  }
  tracked.activityAt=10
  pr.updatedAt=undefined
  assert.equal(issue().status,'Reviewing')
  pr.updatedAt=20
  tracked.head='b'.repeat(40)
  assert.equal(issue().status,'Reviewing')
  tracked.head=pr.head
  for (const other of ['https://github.com/studio/tools/pull/7','https://github.com/studio/other/pull/6',undefined]) {
    tracked.pr=other
    assert.equal(issue().status,'Reviewing')
  }
  tracked.pr='https://github.com/studio/tools/pull/6'
  tracked.stage='active'
  tracked.state='CLEANUP_PENDING'
  assert.equal(issue().status,'Cleanup pending')
  tracked.stage='blocked'
  tracked.state='RECOVERY_REQUIRED'
  assert.equal(issue().status,'Recovery required')
})

test('All drops repository observations after an origin mismatch and rejects invalid repository identities',()=>{
  const projectA=project('tools')
  projectA.repositoryActivity!.issues=[issue(1,123)]
  assert.deepEqual(timelineRows([{...projectA,repository:'studio/replacement'},{...projectA,repository:'untrusted/path/extra'}]),[])
})

test('an expanded timeline row offers three separate actions on its canonical issue or PR',async()=>{
  const repo=project('tools'), expanded=atom<string|null>(null)
  repo.repositoryActivity!.issues=[{...issue(3,90),url:'https://outside.invalid/path'}]
  repo.repositoryActivity!.pulls=[pull(5,91,[3]),pull(6,92)]
  const requests:unknown[]=[]
  const host=mockHost({results:{'shell.openExternal':{opened:true}},requests:{
    'timeline.agent':item=>item.kind==='issue'?'verified':null,
    'timeline.focusAgent':input=>{requests.push(input);return true},
    'timeline.openTask':input=>{requests.push(input);return {opened:'item' as const}}
  }})
  const view=await mount(()=>timelineList(timelineRows([repo]),new Map(),read(expanded),key=>set(expanded,key),1),{host})
  assert.equal(view.find({type:'Button',text:'Open agent'}),null)
  await view.press({type:'ListItem',text:/Issue 3/})
  assert.deepEqual(view.findAll({type:'Button'}).map(b=>b.text),['Open agent','View on GitHub','Orca Tasks'])
  assert.equal(view.find({type:'Link'}),null)
  assert.deepEqual(requests,[])
  const item={projectId:'tools',repository:'studio/tools',kind:'issue',number:3}
  await view.press({type:'Button',text:'Open agent'})
  await view.press({type:'Button',text:'View on GitHub'})
  await view.press({type:'Button',text:'Orca Tasks'})
  assert.deepEqual(requests,[{item,token:'verified'},{item,page:1}])
  assert.deepEqual(host.callsOf('shell.openExternal'),[{url:'https://github.com/studio/tools/issues/3'}])
  await view.press({type:'ListItem',text:/Pull 6/})
  assert.ok(view.find({type:'Button',text:'Open agent'})?.props.disabled)
  await view.press({type:'Button',text:'View on GitHub'})
  assert.deepEqual(host.callsOf('shell.openExternal')[1],{url:'https://github.com/studio/tools/pull/6'})
  await view.unmount()
})

test('a late agent lookup cannot enable Open agent on the next item',async()=>{
  const repo=project('tools'), expanded=atom<string|null>(null)
  repo.repositoryActivity!.issues=[issue(1,10),issue(2,20)]
  let begin!:()=>void, finish!:(value:string)=>void
  const started=new Promise<void>(resolve=>{begin=resolve})
  const pending=new Promise<string>(resolve=>{finish=resolve})
  const host=mockHost({requests:{'timeline.agent':item=>{
    if (item.number===2) return null
    begin()
    return pending
  }}})
  const view=await mount(()=>timelineList(timelineRows([repo]),new Map(),read(expanded),key=>set(expanded,key),0),{host})
  const first=view.press({type:'ListItem',text:/Issue 1/})
  await started
  const second=view.press({type:'ListItem',text:/Issue 2/})
  finish('old-pane')
  await Promise.all([first,second])
  assert.ok(view.find({type:'ListItem',text:/Issue 2/})?.props.current)
  assert.ok(view.find({type:'Button',text:'Open agent'})?.props.disabled)
  await view.unmount()
})
