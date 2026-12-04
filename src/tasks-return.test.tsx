import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { DashboardSnapshot } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import type { TasksReturn, TasksReturnResult } from './tasks-navigation'

const select={type:'Select' as const,label:'Orca project'}
const tabs={type:'Tabs' as const,label:'Repository work'}
const project={id:'p',name:'Example',kind:'git' as const,local:true,hidden:false,workspaces:1,working:0,waiting:0,partial:false}
const snapshot:DashboardSnapshot={revision:1,repositories:[],repositoryId:'p',onboarded:false,mode:'observe',
  settingsEditable:false,status:'Idle',readiness:[],permissions:[],modes:[],controls:[],tasks:[],activity:[],audit:[]}

function activity():RepositoryActivity {
  return {repository:'team/app',base:'main',observedAt:Date.now(),partial:false,pulls:[],
    issues:Array.from({length:7},(_,index)=>({number:index+1,title:'Issue '+(index+1),labels:[],assignees:[],url:''}))}
}

function requests(data:RepositoryActivity,hidden=false) {
  return {
    'dashboard.get':()=>snapshot,
    'dashboard.inventory':()=>({projects:[{...project,hidden}],partial:false}),
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.repositoryActivity':()=>data
  }
}

test('Close tasks can restore a verified project, page and disclosure exactly once without a coordinator action',async()=>{
  const data=activity()
  let saved:TasksReturn|null=null
  const host=mockHost({requests:{...requests(data),
    'dashboard.openTasks':target=>{saved=target ?? null;return {ran:true as const}},
    'dashboard.takeTasksReturn':()=>{
      const target=saved
      saved=null
      return target && {target,activity:data,expiresAt:Date.now()+60_000}
    }}})
  const first=await mount(panel,{host})
  await first.select(select,'project:p')
  await first.press({text:'Next items'})
  await first.press({type:'ListItem',text:/^#7 /})
  await first.press({type:'Button',text:'Open Orca Tasks'})
  assert.deepEqual(saved,{projectId:'p',repository:'team/app',number:7,group:'issues',page:1})
  await first.unmount()

  const returned=await mount(panel,{host})
  assert.equal(returned.valueOf(select),'project:p')
  assert.equal(returned.valueOf(tabs),'issues')
  assert.ok(returned.find({text:'Issues, results 6 to 7 of 7'}))
  assert.ok(returned.find({type:'ListItem',text:/^#7 Issue 7/})?.props.current)
  assert.ok(returned.find({type:'Row',text:'Open Orca Tasks View on GitHub'}))
  await returned.unmount()

  const next=await mount(panel,{host})
  assert.equal(next.valueOf(select),'all')
  assert.equal(next.find(tabs),null)
  assert.equal(host.callsOf('plugin.request').some(call=>(call as {name:string}).name==='dashboard.action'),false)
  await next.unmount()
})

test('hidden projects, changed origins, missing items and expired returns leave the panel on All',async()=>{
  const data=activity()
  const target:TasksReturn={projectId:'p',repository:data.repository,number:7,group:'issues',page:1}
  for(const scenario of ['hidden','origin','missing','expired']) {
    const back:TasksReturnResult={target,activity:{...data},expiresAt:Date.now()+60_000}
    if (scenario==='origin') back.activity.repository='team/other'
    if (scenario==='missing') back.activity.issues=[]
    if (scenario==='expired') back.expiresAt=Date.now()-1
    const view=await mount(panel,{host:mockHost({requests:{...requests(data,scenario==='hidden'),
      'dashboard.takeTasksReturn':()=>back}})})
    assert.equal(view.valueOf(select),'all')
    assert.equal(view.find(tabs),null)
    await view.unmount()
  }
})

test('returning from a closed timeline PR restores its expanded All row and resolves the agent again',async()=>{
  const data=activity()
  data.closedPulls=[{number:99,title:'Old fix',url:'',author:'alex',head:'a'.repeat(40),base:'main',draft:false,
    merged:false,review:'',checks:'',issues:[]}]
  const target:TasksReturn={surface:'all',projectId:'p',repository:data.repository,group:'open',number:99,page:0}
  const view=await mount(panel,{host:mockHost({requests:{...requests(data),
    'dashboard.workspaceProject':()=>'p',
    'dashboard.overview':()=>({observedAt:1,partial:false,projects:[{projectId:'p',repository:data.repository,repositoryActivity:data,
      observationOnly:true as const,stations:[],claims:[],tasks:[],sources:{tasks:'current' as const,stations:'current' as const,claims:'current' as const}}]}),
    'dashboard.takeTasksReturn':()=>({target,activity:data,expiresAt:Date.now()+60_000}),
    'timeline.agent':()=>null}})})
  assert.equal(view.valueOf(select),'all')
  assert.ok(view.find({type:'ListItem',text:/Old fix/})?.props.current)
  assert.ok(view.find({type:'Button',text:'Open agent'})?.props.disabled)
  assert.ok(view.find({type:'Button',text:'Orca Tasks'}))
  await view.unmount()
})
