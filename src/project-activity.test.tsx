import { assert, mount, test } from 'orca/testing'
import type { DashboardSnapshot, DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { projectActivity } from './project-activity'

const repo='team/desktop'
const instant=(day:number)=>Date.UTC(2026,10,day,12)
function issue(number:number,title:string,day?:number) {
  return {number,title,url:'',updatedAt:day===undefined ? undefined : instant(day),labels:[],assignees:[]}
}
function pull(number:number,title:string,day:number):RepositoryActivity['pulls'][number] {
  return {...issue(number,title,day),base:'main',head:'a'.repeat(40),author:'mira',review:'APPROVED',checks:'SUCCESS',draft:false,merged:false,issues:[]}
}
function activity(repository=repo):RepositoryActivity {
  return {repository,base:'main',issues:[],pulls:[],partial:false,observedAt:instant(29)}
}
function task(number:number,day:number):DashboardTask {
  return {id:'task-'+number,issue:'#'+number,title:'Work '+number,stage:'active',state:'IMPLEMENTING',activityAt:instant(day),
    retries:0,actions:[],activity:['Undated log text'],dependencies:[],validation:''}
}
function dashboard():DashboardSnapshot {
  return {repositoryId:'local',observedRepository:repo,onboarded:true,status:'Idle',mode:'observe',modes:[],controls:[],
    revision:instant(30),settingsEditable:false,readiness:[],permissions:[],tasks:[],activity:[],audit:[],repositories:[]}
}

test('project activity renders one chronological stream of scoped GitHub, task and audit observations',async()=>{
  const source=activity()
  const longTitle='Keep synchronized edits available when a developer reconnects after the repository has moved'
  source.issues=[issue(1,longTitle,11),issue(5,'Managed issue',14)]
  source.closedIssues=[issue(1,'Older copy of the same issue',10)]
  source.pulls=[pull(2,'Review the patch',9),{...pull(3,'Ship the fix',13),merged:true}]
  const data=dashboard()
  data.tasks=[task(5,14),task(5,10)]
  const note=new Date(instant(12)).toISOString()+' · Created issue #7'
  const switched=new Date(instant(28)).toISOString()+' · '
  data.audit=[switched+'selectRepository',switched+'Project selected',note,note,'undated entry','2026-02-31T00:00:00Z · impossible date']
  data.activity=['Raw heartbeat telemetry']
  const view=await mount(()=>projectActivity('Team/Desktop',source,data))
  const titles=()=>view.findAll({type:'Text'}).filter(node=>node.props.weight==='semibold').map(node=>node.text)
  const expected=['Work 5','Ship the fix','Created issue #7',longTitle,'Review the patch']
  assert.deepEqual(titles(),expected)
  assert.deepEqual(view.findAll({type:'Badge'}).map(node=>node.text),['Implementing','Merged','Recorded','Open','Approved'])
  assert.deepEqual(view.findAll({type:'Link'}).map(node=>node.props.href),['issues/5','pull/3','issues/7','issues/1','pull/2'].map(path=>'https://github.com/'+repo+'/'+path))
  assert.equal(view.find({type:'Text',text:longTitle})?.props.truncate ?? false,false)
  assert.ok(view.find({type:'Heading',text:'Project activity'}))
  assert.equal(view.find({type:'RelativeTime'}),null)
  assert.equal(view.find({type:'Button'}),null)
  source.observedAt=instant(31)
  data.revision=instant(32)
  await view.rerender()
  assert.deepEqual(titles(),expected)
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('project activity checks all repository identities and keeps matching partial observations',async()=>{
  let scope:string|undefined=repo
  const source=activity('another/desktop')
  source.pulls=[pull(1,'Other repository pull',25)]
  const data=dashboard()
  data.tasks=[{...task(1,18),pr:'https://github.com/another/desktop/pull/1'}]
  data.audit=[new Date(instant(8)).toISOString()+' · finishOnboarding',new Date(instant(7)).toISOString()+' · Prior origin action']
  const view=await mount(()=>projectActivity(scope,source,data))
  assert.deepEqual(view.findAll({type:'Link'}).map(node=>node.props.href),['https://github.com/team/desktop/issues/1'])
  assert.ok(view.find({text:'Repository activity unavailable.'}))
  assert.equal(view.find({text:'Other repository pull'}),null)
  assert.equal(view.find({text:'Prior origin action'}),null)
  source.repository='TEAM/DESKTOP'
  source.partial=true
  source.pulls=[{...pull(6,'Alternate origin',29),url:'https://github.com/another/desktop/pull/6'}]
  source.issues=[issue(22,'Available observation',10),{...issue(3,'Invalid link',11),url:'javascript:alert(1)'}]
  data.issueRepository={fullName:'another/desktop',projectId:'local',nodeId:'other'}
  await view.rerender()
  assert.deepEqual(view.findAll({type:'Link'}).map(node=>node.props.href),['https://github.com/team/desktop/issues/22'])
  assert.equal(view.find({text:'Showing partial project activity.'}),null)
  data.issueRepository={fullName:repo,projectId:'another-checkout',nodeId:'same'}
  await view.rerender()
  assert.equal(view.find({text:'Work 1'}),null)
  for (scope of [undefined,'team/..','team/desktop/extra']) {
    await view.rerender()
    assert.equal(view.find({type:'ListItem'}),null)
  }
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('paging keeps unverified times last, clamps after refresh and distinguishes unavailable from empty',async()=>{
  let source:RepositoryActivity|undefined=activity('team/paging')
  const options={loading:false,unavailable:false}
  source.closedIssues=Array.from({length:6},(_,i)=>issue(i+1,'Closed '+(i+1),i+1))
  source.closedPulls=[{...pull(10,'Undated PR',5),updatedAt:Infinity}]
  const view=await mount(()=>projectActivity('team/paging',source,null,options))
  assert.equal(view.findAll({type:'ListItem'}).length,6)
  assert.ok(view.find({type:'Button',text:'Newer'})?.props.disabled)
  await view.press({type:'Button',text:'Older'})
  assert.ok(view.find({text:'Undated PR'}))
  assert.ok(view.find({text:'Update time unavailable'}))
  assert.equal(view.find({type:'Badge'})?.text,'Closed')
  source.closedPulls=[]
  source.closedIssues=[issue(9,'Remaining',2)]
  options.unavailable=true
  await view.rerender()
  assert.ok(view.find({text:'Remaining'}))
  assert.ok(view.find({text:'Latest repository read unavailable. Showing the last observation.'}))
  assert.equal(view.find({type:'Button'}),null)
  source.closedIssues=[]
  options.unavailable=false
  await view.rerender()
  assert.ok(view.find({text:'No project activity observed.'}))
  source=undefined
  await view.rerender()
  assert.ok(view.find({text:'Repository activity unavailable.'}))
  assert.equal(view.find({text:'No project activity observed.'}),null)
  options.loading=true
  await view.rerender()
  assert.ok(view.find({text:'Reading repository activity…'}))
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('activity explains the whole-issue duration estimate and observed range of remaining time',async()=>{
  const source=activity(), at=source.observedAt
  source.pulls=[{...pull(12,'Update search',29),goalForecast:{samples:5,percentComplete:89,eta:at+18*60_000,
    etaLow:at+3*60_000,etaHigh:at+77*60_000}}]
  const v=await mount(()=>projectActivity(repo,source,null))
  try {
    assert.ok(v.find({text:/share of time remaining from issue creation to closure/}))
    assert.ok(v.find({text:/5 comparable completed issues took 3–77 more min/}))
  } finally {await v.unmount()}
})
