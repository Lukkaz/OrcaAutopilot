import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { ingest, nextScan } from './intake'
import type { PipelineRun } from './pipeline'

function empty(): PipelineRun {
  return {config:{id:'run',agent:'codex',projectId:'p',repository:'team/repo',base:'main',maxRemediations:1},status:'complete',tasks:[]}
}
const candidate = (number: number, body = '') => ({number,title:'Issue ' + number,body})
const valid = async () => {}
const open = async () => false

test('eligible work is admitted once across scans despite invalid and cyclic peers',async () => {
  const run = empty()
  const input = [candidate(8,'Depends on: #9'),candidate(9,'Depends on: #8'),candidate(3,'Depends on: #5'),
    candidate(4,'Depends on: invalid'),candidate(2),candidate(5),candidate(6,'Depends on: #90')]
  const verify = async (c: {number:number}) => { if (c.number === 2) throw new Error('Authorization revoked') }
  await ingest(run,input,verify,open)
  assert.deepEqual(run.tasks.map(t=>t.number),[3,5])
  run.tasks[1].phase = 'working'
  run.tasks[1].author = 'terminal'
  await ingest(run,input,verify,open)
  assert.equal(run.tasks.length,2)
  assert.equal(run.tasks[1].author,'terminal')
  assert.equal(run.status,'running')
})

test('externally completed dependencies unblock waiting work deterministically',async () => {
  const run = empty()
  const input = [candidate(3,'Depends on: #5'),candidate(7,'Depends on: #99'),candidate(5)]
  await ingest(run,input,valid,open)
  run.tasks[1].phase = 'blocked'
  run.status = 'blocked'
  await ingest(run,input,valid,async () => true)
  assert.deepEqual(run.tasks.map(t=>[t.number,t.dependsOn]),[[3,[]],[5,[]],[7,[]]])
  assert.equal(run.tasks[1].phase,'blocked')
  assert.equal(run.status,'running')
})

test('rate limits stop the scan and exponential polling delays stay bounded',async () => {
  const run = empty()
  const calls: number[] = []
  assert.equal(await ingest(run,[candidate(1),candidate(2)],async c=>{
    calls.push(c.number)
    throw new Error('rate limit')
  },open),true)
  assert.deepEqual(calls,[1])
  let clock = nextScan(0,null,true)
  assert.equal(clock.next,60_000)
  for (let i=0;i<10;i++) clock = nextScan(0,clock,true)
  assert.equal(clock.next,900_000)
  assert.deepEqual(nextScan(0,clock,false),{next:30_000,failures:0})
})
