import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { task } from './task.mjs'

const repo = 'team/repo'
function host(permission = 'write', changeAfterComment = false) {
  const issue = { id: 11, number: 3, state: 'open', title: 'Deliver example', body: 'Acceptance criteria', labels: [] }
  const writes = []
  function run(args) {
    const path = args[3]
    if (path === 'user') return '{"login":"operator"}'
    if (path.endsWith('/permission')) return JSON.stringify({ permission })
    if (path.endsWith('/labels/ai%3Aready')) return '{"name":"ai:ready"}'
    if (path.endsWith('/issues/3')) return JSON.stringify(issue)
    if (!args.includes('POST')) throw new Error('Unexpected API call')
    writes.push(args)
    if (path.endsWith('/comments') && changeAfterComment) issue.body = 'changed'
    if (path.endsWith('/labels')) issue.labels.push({ name: 'ai:ready' })
    return '{}'
  }
  const { revision } = JSON.parse(task(['inspect', repo, '3'], run))
  return { run, issue, writes, revision }
}

test('creates an undesignated issue with literal title and local body-file arguments', () => {
  const title = '--foo $(echo nope)'
  const file = 'acceptance notes.md'
  assert.match(task(['template']), /Acceptance criteria/)
  task(['create', repo, title, file], args => {
    assert.deepEqual(args, ['issue', 'create', '--repo', 'github.com/team/repo', '--title=' + title, '--body-file', resolve(file)])
    return 'created'
  })
})

test('authorized operator records reviewed digest and then applies the existing label', () => {
  const { run, writes, revision } = host()
  assert.match(task(['ready', repo, '3', revision], run), /Designated reviewed/)
  assert.deepEqual(writes.map(args => args.at(-1)), ['body=Autopilot ready v1 ' + revision, 'labels[]=ai:ready'])
})

test('denies unauthorized, changed and already-designated issues before writes', () => {
  for (const scenario of ['read', 'changed', 'labeled']) {
    const { run, issue, writes, revision } = host(scenario === 'read' ? 'read' : 'write')
    if (scenario === 'changed') issue.title += ' changed'
    if (scenario === 'labeled') issue.labels.push({ name: 'ai:ready' })
    assert.throws(() => task(['ready', repo, '3', revision], run))
    assert.equal(writes.length, 0)
  }
})

test('edit between attestation and designation prevents label write', () => {
  const { run, writes, revision } = host('write', true)
  assert.throws(() => task(['ready', repo, '3', revision], run), /content changed/)
  assert.equal(writes.length, 1)
})
