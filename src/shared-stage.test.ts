import { assert, test } from 'orca/testing'
import { stageDue, stageSample, parseSharedStage, taskEffort } from './shared-stage'
import type { PipelineConfig, PipelineTask } from './pipeline'

test('effort is scoped to the author or exact reviewed head, worktree and assignment, and the nonce stays private',()=>{
  const now=Date.now(),id='40a0f02d-d58b-4ca1-987e-e75ae0d99534', head='a'.repeat(40)
  const publicFields={completedUnits:4,remainingUnits:6,percentRemaining:60,observedAt:now}
  const task:PipelineTask={number:1,title:'a',dependsOn:[],phase:'working',workspace:'author',head,attempts:0,
    terminals:['author-terminal'],activity:[],effort:{...publicFields,assignment:id},
    assignment:{id,role:'author',workspace:'author',startHead:head,startedAt:now-10000,deadline:now+3600000}}
  assert.deepEqual(taskEffort(task,now),publicFields)
  const config:PipelineConfig={id:'run',projectId:'p',repository:'team/repo',base:'main',agent:'codex',maxRemediations:1}
  task.assignment!.startedAt=now-60_000
  task.effortHistory={assignment:id,activeSince:now-60_000,total:10,
    samples:[{at:now-60_000,completed:2},{at:now,completed:4}]}
  const published=stageSample(config,task)
  assert.deepEqual(published.effort,publicFields)
  assert.equal(published.eta,now+180_000)
  assert.ok(!JSON.stringify(published).includes(id))
  assert.equal(stageSample(config,{...task,head:'b'.repeat(40)}).eta,undefined)
  const paused=stageSample(config,{...task,paused:true})
  assert.equal(paused.effortState,'paused')
  assert.equal(paused.eta,undefined)
  assert.deepEqual(paused.effort,publicFields)
  for(const delta of [{phase:'blocked' as const},{workspace:'other'},{head:'b'.repeat(40)},
    {assignment:{...task.assignment!,id:'12341234-1234-4234-8234-123412341234'}}]) assert.equal(taskEffort({...task,...delta},now),undefined)
  assert.equal(taskEffort(task,now+16*60000),undefined)
  task.phase='reviewing'
  task.assignment={...task.assignment!,role:'reviewer',workspace:'review'}
  task.reviewer='review-terminal'
  assert.equal(taskEffort(task,now),undefined)
  task.reviewWorkspaces=[{workspace:'review',terminal:task.reviewer,branch:'review',head}]
  assert.deepEqual(taskEffort(task,now),publicFields)
  assert.equal(taskEffort({...task,reviewer:'old'},now),undefined)
})

test('stage reporting carries only controlled execution metadata and rate limits updates',()=>{
  const config:PipelineConfig={id:'run',repository:'team/repo',projectId:'local',base:'main',agent:'codex',roleAgents:{review:'claude'},maxRemediations:3}
  const task:PipelineTask={phase:'reviewing',title:'private title',body:'private task details',number:42,
    activity:['private output'],terminals:['private terminal'],workspace:'private path',dependsOn:[],attempts:1,head:'f'.repeat(40)}
  const sample=stageSample(config,task)
  assert.deepEqual(sample,{state:'REVIEWING',role:'reviewer',provider:'claude',attempts:1,head:task.head})
  assert.equal(stageSample(config,{...task,phase:'working'}).state,'REMEDIATING')
  const claim={issue:42,generation:2,execution:'run-42',heartbeatAt:1000}
  const record={...sample,version:1,issue:42,generation:2,execution:'run-42',at:1000}
  assert.deepEqual(parseSharedStage(record,claim),record)
  for (const extra of [{issue:41},{generation:1},{execution:'old'},{at:999},{at:2000},{role:'machine'},
    {head:'invalid'},{provider:'unset'},{body:'private'},{attempts:-1},{state:'invented'}]) {
    assert.equal(parseSharedStage({...record,...extra},claim),undefined)
  }
  const prior={execution:claim.execution,generation:2,time:1000}
  assert.equal(stageDue(claim,sample,null,1000),true)
  assert.equal(stageDue(claim,sample,prior,30999),false)
  assert.equal(stageDue(claim,sample,prior,31000),true)
  assert.equal(stageDue(claim,sample,{...prior,failures:3},31000),false)
  assert.equal(stageDue(claim,sample,{...prior,sent:JSON.stringify(sample)},99_000),false)
  assert.equal(stageDue({...claim,generation:3},sample,prior,1001),true)
})
