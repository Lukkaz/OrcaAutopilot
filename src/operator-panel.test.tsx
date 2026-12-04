import {assert,mockHost,mount,test} from 'orca/testing'
import type {DashboardSnapshot,OperatorIntent,ProjectInventory,TaskRepository} from './protocol'
import * as panel from './panel'

const repo:TaskRepository={projectId:'tools',fullName:'example/tools',nodeId:'node-tools'}
const inventory:ProjectInventory={partial:false,projects:[{id:'tools',name:'Tools',local:true,kind:'git',hidden:false,
  workspaces:0,working:0,waiting:0,partial:false}]}
const data:DashboardSnapshot={repositoryId:'tools',issueRepository:repo,onboarded:true,observedRepository:repo.fullName,
  revision:1,repositories:[],readiness:[],permissions:[],modes:['observe','assisted'],mode:'observe',controls:[],
  status:'Idle',settingsEditable:true,tasks:[],audit:[],activity:[]}
const picker={type:'Select' as const,label:'Orca project'}

function host(accept:(intent:OperatorIntent)=>Promise<boolean>|boolean, onClear?:()=>void) {
  const registrations:{binding:string;repository:TaskRepository|null}[]=[]
  return {registrations,host:mockHost({requests:{
    'operator.selection':input=>{registrations.push(input);if (!input.repository) onClear?.();return null},'operator.accept':accept,
    'dashboard.get':()=>data,'dashboard.overview':()=>({observedAt:1,projects:[],partial:false}),
    'dashboard.inventory':()=>inventory,'dashboard.repositoryActivity':()=>({repository:repo.fullName,base:'main',observedAt:1,
      pulls:[],issues:[],partial:false})
  }})}
}
function command(binding:string):OperatorIntent {
  return {binding,repository:repo,kind:'mode',expiresAt:Date.now()+60_000,token:crypto.randomUUID()}
}

test('a late palette acknowledgement cannot reopen a project after switching to All or after reselecting it',async()=>{
  let started!:()=>void,release!:(ok:boolean)=>void
  const accepting=new Promise<void>(resolve=>{started=resolve})
  const result=new Promise<boolean>(resolve=>{release=resolve})
  let switched!:()=>void
  const setup=host(()=>{started();return result},()=>switched?.())
  const view=await mount(panel,{host:setup.host})
  await view.select(picker,'project:tools')
  const active=setup.registrations.at(-1)!
  assert.deepEqual(active.repository,repo)
  const intent=command(active.binding)
  const opening=view.post('operator.open',intent)
  await accepting
  const cleared=new Promise<void>(resolve=>{switched=resolve})
  const switching=view.select(picker,'all')
  await cleared
  release(true)
  await Promise.all([opening,switching])
  await view.select(picker,'project:tools')
  assert.notEqual(setup.registrations.at(-1)?.binding,intent.binding)
  assert.equal(view.find({label:'Automation mode'}),null)
  await view.post('operator.open',intent)
  assert.equal(view.find({label:'Automation mode'}),null)
  await view.unmount()
  assert.equal(setup.registrations.at(-1)?.repository,null)
})

test('unchanged observations preserve one binding and fresh identity changes revoke its form',async()=>{
  const accepted:OperatorIntent[]=[]
  const setup=host(intent=>{accepted.push(intent);return true})
  const view=await mount(panel,{host:setup.host})
  await view.select(picker,'project:tools')
  const before=setup.registrations.length
  const intent=command(setup.registrations.at(-1)!.binding)
  await view.post('dashboard.inventoryChanged',inventory)
  await view.post('dashboard.changed',{...data,revision:2})
  assert.equal(setup.registrations.length,before)
  await view.post('operator.open',{...intent,expiresAt:Date.now()-1})
  await view.post('operator.open',{...intent,repository:{...repo,nodeId:'unknown'}})
  assert.equal(accepted.length,0)
  await view.post('operator.open',intent)
  assert.ok(view.find({label:'Automation mode'}))
  await view.post('dashboard.changed',{...data,revision:3,issueRepository:{...repo,nodeId:'new-tools'}})
  assert.equal(view.find({label:'Automation mode'}),null)
  assert.notEqual(setup.registrations.at(-1)?.binding,intent.binding)
  await view.post('dashboard.inventoryChanged',{...inventory,projects:[{...inventory.projects[0],hidden:true}]})
  assert.equal(setup.registrations.at(-1)?.repository,null)
  assert.equal(view.find({label:'Automation mode'}),null)
  assert.deepEqual(view.errors,[])
  await view.unmount()
})
