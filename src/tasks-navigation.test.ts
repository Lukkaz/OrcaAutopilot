import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { registerTasksNavigation } from './worker-tasks-navigation'
import { itemUrl, type TasksReturn } from './tasks-navigation'
import type { RepositoryActivity } from './repository-activity'

test('only an explicit request runs the fixed native Tasks action', async () => {
  const host=mockHost({capabilities:['workspace:write'],results:{'commands.run':{ran:true}}})
  const worker=await mountWorker({default:orca=>registerTasksNavigation(orca,()=>{throw new Error('Unexpected repository read')})},{host})
  try {
    assert.deepEqual(host.calls,[])
    assert.deepEqual(await worker.request('dashboard.openTasks'),{ran:true})
    assert.deepEqual(host.calls,[{method:'commands.run',params:{action:'view.tasks'}}])
  } finally { await worker.deactivate() }
})

test('Tasks return is single-use, expires, and requires the same workspace, origin, kind and head', async () => {
  let workspaceId='desk'
  let cannotOpen=false
  const host=mockHost({capabilities:['workspace:read','workspace:write'],results:{
    'workspace.readContext':()=>({workspaceId,branch:'main',displayName:'Desk',terminals:[]}),
    'commands.run':()=>{if (cannotOpen) throw new Error('Desktop unavailable');return {ran:true}}}})
  const head='a'.repeat(40)
  const target:TasksReturn={projectId:'p',repository:'team/app',group:'merged',number:4,head,page:1}
  const activity:RepositoryActivity={repository:'team/app',base:'main',observedAt:1,partial:false,issues:[],
    pulls:[{number:4,title:'Build',url:'',author:'dev',head,base:'main',draft:false,merged:true,review:'',checks:'',issues:[]}]}
  let moveDuringRead=false
  const worker=await mountWorker({default:orca=>registerTasksNavigation(orca,async()=>{
    if (moveDuringRead) workspaceId='changed while GitHub was responding'
    return activity
  })},{host})
  const now=Date.now
  try {
    await worker.request('dashboard.openTasks',target)
    const [a,b]=await Promise.all([worker.request('dashboard.takeTasksReturn'),worker.request('dashboard.takeTasksReturn')])
    assert.deepEqual([a,b].filter(Boolean).map(back=>back!.target),[target])
    await worker.request('dashboard.openTasks',target)
    workspaceId='other desk'
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    await worker.request('dashboard.openTasks',target)
    moveDuringRead=true
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    moveDuringRead=false
    for (const mismatch of [{repository:'team/other'},{head:'b'.repeat(40)},{group:'open' as const},{number:5}]) {
      await worker.request('dashboard.openTasks',{...target,...mismatch})
      assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    }
    await worker.request('dashboard.openTasks',target)
    Date.now=()=>now()+11*60_000
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    cannotOpen=true
    await assert.rejects(worker.request('dashboard.openTasks',target),/Desktop unavailable/)
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
  } finally { Date.now=now; await worker.deactivate() }
})

test('item handoffs preserve repository, type and number and reject ambiguous URLs', () => {
  assert.equal(itemUrl('team/app','issues',14),'https://github.com/team/app/issues/14')
  assert.equal(itemUrl('team/docs','pull',14),'https://github.com/team/docs/pull/14')
  for (const repo of ['team/..','team/.','team/docs/sub','team/docs?x=1','https://github.com/team/docs'])
    assert.equal(itemUrl(repo,'issues',1),undefined)
  for (const number of [0,-1,1.2,Infinity,Number.MAX_SAFE_INTEGER+1])
    assert.equal(itemUrl('team/app','pull',number),undefined)
})

test('return from a later issue page verifies current repository, viewer and continued issue membership',async()=>{
  const host=mockHost({capabilities:['workspace:read','workspace:write'],results:{
    'workspace.readContext':{workspaceId:'desk',branch:'main',displayName:'Desk',terminals:[]},'commands.run':{ran:true}}})
  const target:TasksReturn={projectId:'p',repository:'team/app',group:'issues',number:91,page:18,
    issueWindow:{after:'c80',offset:80,repositoryId:'R1',viewerId:'V1'}}
  const info={total:94,after:'c40',viewerId:'V1',repositoryId:'R1'}
  const activity:RepositoryActivity={repository:target.repository,base:'main',observedAt:1,partial:true,issues:[],pulls:[],issuePage:info}
  let reads=0
  const issue={number:91,title:'Later issue',url:'https://github.com/team/app/issues/91',labels:[],assignees:[]}
  const worker=await mountWorker({default:orca=>registerTasksNavigation(orca,async()=>activity,async input=>{
    assert.equal(input.after,'c80')
    reads++
    return {repository:target.repository,issues:[issue],issuePage:{...info,after:null}}
  })},{host})
  try {
    await worker.request('dashboard.openTasks',target)
    const back=await worker.request('dashboard.takeTasksReturn')
    assert.equal(back?.issueContinuation?.issues[0].number,91)
    assert.equal(back?.target.issueWindow?.offset,80)
    issue.number=92
    await worker.request('dashboard.openTasks',target)
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    info.viewerId='V2'
    await worker.request('dashboard.openTasks',target)
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    assert.equal(reads,2)
  } finally {await worker.deactivate()}
})

test('a later merged PR returns only on its verified current head, viewer and repository',async()=>{
  const host=mockHost({capabilities:['workspace:read','workspace:write'],results:{
    'workspace.readContext':{workspaceId:'desk',branch:'main',displayName:'Desk',terminals:[]},'commands.run':{ran:true}}})
  const info={total:47,after:'cursor20',viewerId:'V1',repositoryId:'R1'}
  const target:TasksReturn={projectId:'p',repository:'team/app',group:'merged',number:7,head:'a'.repeat(40),page:8,
    mergedWindow:{after:'cursor40',offset:40,repositoryId:'R1',viewerId:'V1'}}
  const activity:RepositoryActivity={repository:target.repository,base:'main',observedAt:1,partial:true,issues:[],pulls:[],mergedPage:info}
  const pull={number:7,head:target.head!,title:'Merged change',merged:true,draft:false,issues:[],url:'',base:'main',author:'dev',review:'APPROVED',checks:'SUCCESS'}
  let reads=0
  const worker=await mountWorker({default:orca=>registerTasksNavigation(orca,async()=>activity,undefined,async input=>{
    assert.equal(input.after,'cursor40')
    reads++
    return {repository:target.repository,pulls:[pull],mergedPage:{...info,after:null}}
  })},{host})
  try {
    await worker.request('dashboard.openTasks',target)
    assert.equal((await worker.request('dashboard.takeTasksReturn'))?.mergedContinuation?.pulls[0].number,7)
    pull.head='b'.repeat(40)
    await worker.request('dashboard.openTasks',target)
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    info.viewerId='V2'
    await worker.request('dashboard.openTasks',target)
    assert.equal(await worker.request('dashboard.takeTasksReturn'),null)
    assert.equal(reads,2)
  } finally {await worker.deactivate()}
})
