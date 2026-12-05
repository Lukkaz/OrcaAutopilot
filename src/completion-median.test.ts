import assert from 'node:assert/strict'
import test from 'node:test'
import {completionMedian} from './completion-median.ts'

test('the survival median uses actual event times and keeps long-running peers at risk',()=>{
  assert.equal(completionMedian([10,12,900],[]),12)
  assert.equal(completionMedian([10,12,900],[950,1450]),900)
  assert.equal(completionMedian([10,12,900],[1,2]),12)
  assert.equal(completionMedian([10,12,900],[950,1000,1200,1450]),undefined)
})

test('counts completions before tied censoring and rejects sparse or malformed evidence',()=>{
  assert.equal(completionMedian([3,3,7,9],[3,3]),7)
  assert.equal(completionMedian([10,11],[]),undefined)
  assert.equal(completionMedian([10,12,900],[NaN]),undefined)
})
