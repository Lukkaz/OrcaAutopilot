import assert from 'node:assert/strict'
import test from 'node:test'
import { owns, title } from './studio-qualification.mjs'

test('disposable issue titles bind run and slot', () => {
  const run = '20207b74-7aaf-4661-92c9-e3e987f3c6c8'
  assert.notEqual(title(run, 'race'), title(run, 'second'))
  assert.notEqual(title(run,'second'),title(run,'third'))
  assert.equal(title(run,'overflow').endsWith('overflow'),true)
  assert.throws(() => title('', 'race'))
  assert.throws(() => title(run, 'existing'))
})

test('cleanup requires every persisted ownership field', () => {
  const owner = { installation: 'host', developer: 'login', execution: 'attempt', branch: 'branch' }
  const current = { ...owner, state: 'active' }
  assert.ok(owns(current, owner))
  for (const key of Object.keys(owner)) {
    assert.ok(!owns(current, { ...owner, [key]: undefined }))
    assert.ok(!owns(current, { ...owner, [key]: 'another' }))
  }
  assert.ok(!owns({ ...current, state: 'released' }, owner))
  assert.ok(!owns(current, {}))
  assert.ok(!owns(null, owner))
})
