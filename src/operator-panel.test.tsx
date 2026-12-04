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

const studio:TaskRepository={projectId:'studio',fullName:'example/studio',nodeId:'node-studio'}
const docs:TaskRepository={projectId:'docs',fullName:'example/docs',nodeId:'node-docs'}

function focusedProjects(initial:TaskRepository,initialSnapshot:()=>Promise<DashboardSnapshot>|DashboardSnapshot,
  select:(repository:TaskRepository)=>Promise<DashboardSnapshot>|DashboardSnapshot) {
  const targets=[studio,repo,docs]
  const registrations:{binding:string;repository:TaskRepository|null}[]=[]
  const accepted:OperatorIntent[]=[]
  const actions:string[]=[]
  const selected:string[]=[]
  const testingHost=mockHost({requests:{
    'dashboard.workspaceProject':({workspaceId})=>workspaceId ?? initial.projectId,
    'dashboard.inventory':()=>({partial:false,projects:targets.map(target=>({...inventory.projects[0],id:target.projectId,name:target.projectId}))}),
    'dashboard.get':initialSnapshot,'dashboard.overview':()=>({observedAt:1,partial:false,projects:[]}),
    'dashboard.repositoryActivity':({projectId})=>({repository:targets.find(t=>t.projectId===projectId)!.fullName,
      base:'main',observedAt:1,pulls:[],issues:[],partial:false}),
    'dashboard.action':action=>{
      actions.push(action.type)
      if (action.type!=='selectRepository') throw new Error('Unexpected coordinator operation')
      selected.push(action.repositoryId)
      return select(targets.find(t=>t.projectId===action.repositoryId)!)
    },
    'operator.selection':input=>{registrations.push(input);return null},
    'operator.accept':intent=>{accepted.push(intent);return true}
  }})
  return {testingHost,registrations,accepted,actions,selected}
}

function idleSnapshot(target:TaskRepository,revision:number):DashboardSnapshot {
  return {...data,revision,repositoryId:target.projectId,issueRepository:target,observedRepository:target.fullName}
}

test('a followed local project binds its own palette commands after a delayed idle snapshot',async()=>{
  let release!:(snapshot:DashboardSnapshot)=>void
  const idle=new Promise<DashboardSnapshot>(resolve=>{release=resolve})
  const fixture=focusedProjects(repo,()=>idle,target=>idleSnapshot(target,2))
  const mounting=mount(panel,{host:fixture.testingHost})
  await new Promise<void>(resolve=>setImmediate(resolve))
  release(idleSnapshot(studio,1))
  const view=await mounting
  assert.equal(view.valueOf(picker),'project:tools')
  const bound=fixture.registrations.flatMap(r=>r.repository?[r]:[])
  assert.ok(bound.length)
  assert.ok(bound.every(r=>r.repository?.nodeId===repo.nodeId))
  const intent=command(bound.at(-1)!.binding)
  await view.post('operator.open',intent)
  assert.deepEqual(fixture.accepted,[intent])
  assert.ok(view.find({label:'Automation mode'}))
  assert.ok(fixture.actions.every(action=>action==='selectRepository'))
  await view.unmount()
})

test('a delayed selection cannot bind commands to an intermediate workspace after focus moves on',async()=>{
  let release!:(snapshot:DashboardSnapshot)=>void
  const pending=new Promise<DashboardSnapshot>(resolve=>{release=resolve})
  const fixture=focusedProjects(studio,()=>idleSnapshot(studio,1),
    target=>target.projectId===repo.projectId ? pending : idleSnapshot(target,3))
  const view=await mount(panel,{host:fixture.testingHost})
  const before=fixture.registrations.length
  const focus=(target:TaskRepository)=>view.emit('workspace.changed',{context:{
    workspaceId:target.projectId,branch:'main',displayName:'Same checkout name',terminals:[]
  }})
  const middle=focus(repo)
  await new Promise<void>(resolve=>setImmediate(resolve))
  const pendingSelection=fixture.selected.at(-1)
  const last=focus(docs)
  await new Promise<void>(resolve=>setImmediate(resolve))
  release(idleSnapshot(repo,2))
  await Promise.all([middle,last])
  assert.equal(pendingSelection,repo.projectId)
  assert.equal(view.valueOf(picker),'project:docs')
  const bound=fixture.registrations.slice(before).filter(r=>r.repository)
  assert.ok(bound.length)
  assert.ok(bound.every(r=>r.repository?.nodeId===docs.nodeId))
  const intent={...command(bound.at(-1)!.binding),repository:docs}
  await view.post('operator.open',intent)
  assert.deepEqual(fixture.accepted,[intent])
  assert.ok(view.find({label:'Automation mode'}))
  await view.unmount()
})
