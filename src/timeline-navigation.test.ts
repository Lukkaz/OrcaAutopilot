import {assert,mockHost,mountWorker,test} from 'orca/testing'
import {registerTimelineNavigation} from './timeline-navigation'
import type {TimelineItem} from './timeline-item'
import type {TasksReturn} from './tasks-navigation'

const item:TimelineItem={projectId:'p',repository:'studio/app',kind:'pr',number:7}
function fixture() {
  const state={visible:true,terminal:'review-pane',focuses:[] as string[],opened:[] as TasksReturn[],detail:false}
  const host=mockHost({capabilities:['workspace:read','workspace:write','agent:read']})
  const worker=mountWorker({default:orca=>registerTimelineNavigation(orca,{
    async project(target) {
      if (!state.visible || target.projectId!==item.projectId || target.repository!==item.repository) throw new Error('Project changed')
      return {name:'Studio'}
    },
    async journal(){return []}
  },async target=>{state.opened.push(target);return {ran:true}},{
    async resolve(){return {workspace:'w',terminal:state.terminal}},
    async focus(_orca,match){if (match.kind==='chat') return false;state.focuses.push(match.terminal);return true},
    async readItem(){return {title:'Review fixes',state:'merged'}},
    async detail(target){
      assert.deepEqual(target,{repository:'studio/app',number:7,kind:'pr',title:'Review fixes',state:'merged',projectName:'Studio'})
      return state.detail
    }
  })},{host})
  return {state,worker}
}

test('the agent action rechecks the exact pane, item and visible project before focusing',async()=>{
  const f=fixture(), worker=await f.worker
  try {
    const token=await worker.request('timeline.agent',item)
    assert.equal(typeof token,'string')
    assert.deepEqual(f.state.focuses,[])
    assert.ok(await worker.request('timeline.focusAgent',{item,token:token!}))
    assert.equal(await worker.request('timeline.focusAgent',{item:{...item,number:42},token:token!}),false)
    f.state.terminal='successor'
    assert.equal(await worker.request('timeline.focusAgent',{item,token:token!}),false)
    f.state.visible=false
    await assert.rejects(worker.request('timeline.focusAgent',{item,token:token!}),/Project changed/)
    assert.deepEqual(f.state.focuses,['review-pane'])
  } finally {await worker.deactivate()}
})

test('native task handoff reports whether the exact item opened and retains its All view identity',async()=>{
  const f=fixture(), worker=await f.worker
  try {
    for (const confirmed of [true,false]) {
      f.state.detail=confirmed
      assert.deepEqual(await worker.request('timeline.openTask',{item,page:1}),{opened:confirmed?'item':'module'})
    }
    assert.deepEqual(f.state.opened[0],{surface:'all',group:'merged',number:7,page:1,repository:'studio/app',projectId:'p'})
    await assert.rejects(worker.request('timeline.openTask',{item:{...item,kind:'ticket' as 'pr'},page:0}),/unavailable/)
    f.state.visible=false
    await assert.rejects(worker.request('timeline.openTask',{item,page:0}),/Project changed/)
    assert.equal(f.state.opened.length,2)
  } finally {await worker.deactivate()}
})
