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
