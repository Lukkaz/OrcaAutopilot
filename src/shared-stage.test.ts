import { assert, test } from 'orca/testing'
import { stageDue, stageSample, parseSharedStage } from './shared-stage'
import type { PipelineConfig, PipelineTask } from './pipeline'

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
