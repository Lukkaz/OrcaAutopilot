import assert from 'node:assert/strict'
import test from 'node:test'
import {forecastStage,preferRepositoryMedian,readIssued,type IssuedForecast} from './pr-forecast-journal.ts'

test('chooses a checkpoint model from independent outcomes known before the prediction',()=>{
  const now=10_000
  const scored:IssuedForecast[]=Array.from({length:5},(_,index)=>({pull:index+1,issue:index+20,stage:'20-minute',
    opened:1,at:20,modelEta:9000,simpleEta:7800,closed:8000}))
  assert.equal(preferRepositoryMedian(scored,'20-minute',now),true)
  assert.equal(preferRepositoryMedian(scored,'later',now),false)
  assert.equal(preferRepositoryMedian(scored,'20-minute',7999),false)
  assert.equal(preferRepositoryMedian([...scored.slice(1),scored[1]],'20-minute',now),false)
  assert.equal(preferRepositoryMedian(scored.map(r=>({...r,modelEta:8000})),'20-minute',now),false)
  assert.equal(forecastStage(20*60_000),'20-minute')
  assert.equal(forecastStage(40*60_000),'later')
  assert.throws(()=>readIssued([{...scored[0],simpleEta:-50}]))
})
