import assert from 'node:assert/strict'
import { test, mockHost, mountWorker } from 'orca/testing'
import { StopInterlock, stopScope } from './interlock'
import { PipelineController, type PipelineRun } from './pipeline'
import { engineFor } from './engine'
import type { OrcaWorkerApi } from 'orca/worker'
import { register } from './worker'

test('stop during first launch persists that terminal and prevents a queued second launch',async()=>{
  const scope=stopScope('project','team/repo')
  const values=new Map<string,boolean>()
  const stop=new StopInterlock(async k=>values.get(k),async(k,v)=>{values.set(k,v)})
  let entered!:()=>void, complete!:()=>void
  const started=new Promise<void>(resolve=>{entered=resolve})
  const wait=new Promise<void>(resolve=>{complete=resolve})
  let state:PipelineRun={config:{id:'run',repository:'team/repo',projectId:'project',base:'main',agent:'codex',maxRemediations:1,concurrency:2},
    status:'running',tasks:[1,2].map(number=>({number,title:'Work',dependsOn:[],phase:'implement',attempts:0,activity:[],terminals:[]}))}
  const launches:number[]=[]
  const unexpected=async():Promise<never>=>{throw Error('Unexpected operation')}
  const c=new PipelineController({load:async()=>structuredClone(state),save:async r=>{state=structuredClone(r)}},{
    create:unexpected,launch:async(_c,t)=>{launches.push(t.number);entered();await wait;return 'terminal-1'},
    poll:unexpected,cleanup:unexpected
  },{claim:async()=>{},release:unexpected,pull:unexpected,inspect:unexpected,merge:unexpected},undefined,()=>stop.check(scope))
  const tick=c.tick()
  await started
  await stop.request(scope)
  complete()
  await assert.rejects(tick,/Emergency stop/)
  assert.deepEqual(launches,[1])
  assert.equal(state.tasks[0].author,'terminal-1')
  assert.equal(state.tasks[1].phase,'implement')
})

test('stop survives restart in its original scope and clears after confirmed completion',async()=>{
  const store=new Map<string,boolean>()
  const fresh=()=>new StopInterlock(async k=>store.get(k),async(k,v)=>{store.set(k,v)})
  const key=stopScope('p','Team/Repo'), other=stopScope('p2','team/repo')
  await fresh().request(key)
  const restarted=fresh()
  assert.equal(await restarted.restore(other),false)
  restarted.check(other)
  assert.equal(await restarted.restore(key),true)
  assert.throws(()=>restarted.check(key),/stop/)
  await restarted.finish(key)
  restarted.check(key)
  assert.equal(await fresh().restore(key),false)
})

test('stopping after confirmed worktree removal needs no host terminal access',async()=>{
  const run={status:'complete',tasks:[{phase:'complete',workspace:'gone',terminals:[],cleanupJournal:{gone:{confirmed:true}}}]}
  const orca={storage:{get:async()=>run,set:async()=>{}},host:{call:async()=>{throw Error('Removed workspace')}}} as unknown as OrcaWorkerApi
  await engineFor(orca,'project','team/repo').stop()
})

test('worker restart finishes a persisted stop before polling a missing project',async()=>{
  const scope=stopScope('gone','team/repo')
  const host=mockHost({storage:{[scope]:true,'dashboard.v1':{project:'gone',consent:'team/repo',
    revision:2,status:'Running',audit:[]}},results:{'project.list':{projects:[],truncated:false}}})
  let runtime!:ReturnType<typeof register>
  const worker=await mountWorker({default(orca){runtime=register(orca)}},{host})
  try {
    await assert.rejects(worker.request('dashboard.action',{type:'emergencyStop',projectId:'other'}),/matching active/)
    await runtime.poll()
    assert.equal((await worker.request('dashboard.get')).status,'Stopped')
    assert.equal(host.data().storage[scope],false)
  } finally {await runtime.close();await worker.deactivate()}
})
