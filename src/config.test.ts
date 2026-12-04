import { test } from 'orca/testing'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { parseConfig, readConfig } from './config'

const base = 'a'.repeat(40)
const root = 'b'.repeat(40)
const dir = 'c'.repeat(40)
const blob = 'd'.repeat(40)
const repo = 'example/repo'
const commit = 'git/commits/' + base
const tree = 'git/trees/' + root
const sub = 'git/trees/' + dir
const contents = 'git/blobs/' + blob
function fixture() {
  const body = Buffer.from('{"maxConcurrency":30,"agent":"claude"}')
  return {
    [commit]: { sha: base, tree: { sha: root } },
    [tree]: { sha: root, truncated: false, tree: [{ path: '.autopilot', type: 'tree', mode: '040000', sha: dir }] },
    [sub]: { sha: dir, truncated: false, tree: [{ path: 'config.json', type: 'blob', mode: '100644', sha: blob }] },
    [contents]: { sha: blob, encoding: 'base64', size: body.length, content: body.toString('base64') }
  }
}
function reader(responses: Record<string, unknown>) {
  return async <T>(repository: string, path: string): Promise<T> => {
    assert.equal(repository, repo)
    if (!(path in responses)) throw new Error('GitHub request failed')
    return responses[path] as T
  }
}

test('loads only pinned commit, trees and blob', async () => {
  const result = await readConfig(repo, base, reader(fixture()))
  assert.ok(!('maxConcurrency' in result))
  assert.equal(result.agent, 'claude')
  await assert.rejects(readConfig(repo, 'main', reader({})), /base commit/)
})

test('defaults only after a complete tree establishes absence', async () => {
  for (const [path, sha] of [[tree, root], [sub, dir]]) {
    const result = await readConfig(repo, base, reader({ ...fixture(), [path]: { sha, truncated: false, tree: [] } }))
    assert.deepEqual(result, { readyLabel: 'ai:ready', requiredChecks: [], sensitivePaths: [], maxRemediations: 3, agent: 'codex', requireDisjointPaths:false })
  }
  await assert.rejects(readConfig(repo, base, reader({})), /GitHub request failed/)
})

test('fails closed on ambiguous trees, links and broken blobs', async () => {
  for (const patch of [
    { [tree]: { sha: root, truncated: true, tree: [] } },
    { [tree]: { sha: dir, truncated: false, tree: [] } },
    { [sub]: { sha: dir, truncated: false, tree: [{ path: 'config.json', type: 'blob', mode: '120000', sha: blob }] } },
    { [contents]: { sha: blob, encoding: 'base64', size: 1, content: '!!!!' } },
    { [contents]: { sha: blob, encoding: 'base64', size: 1, content: '/w==' } },
    { [contents]: { sha: blob, encoding: 'base64', size: 1, content: 'ew==' } }
  ]) {
    await assert.rejects(readConfig(repo, base, reader({ ...fixture(), ...patch })), /Invalid/)
  }
})

test('rejects unknown schema, overrides, malformed lists and unsafe bounds', () => {
  for (const value of [null, [], { schemaVersion: 2 }, { allowUnreviewed: true }, { readyLabel: '' },
    { maxRemediations: -1 }, { maxRemediations: 4 },
    { maxRemediations: null }, { agent: 'shell' }, { requiredChecks: ['ci', 'ci'] },
    { requiredChecks: [''] }, { sensitivePaths: ['../outside'] }, { sensitivePaths: ['!security'] }]) {
    assert.throws(() => parseConfig(value), /Invalid/)
  }
  assert.equal(parseConfig({ maxRemediations: 0 }).maxRemediations, 0)
  assert.deepEqual(parseConfig({maxConcurrency:150, providerCaps:{codex:80}}),parseConfig({}))
})

test('path admission requires an explicit boolean in the pinned configuration', () => {
  assert.equal(parseConfig({requireDisjointPaths:true}).requireDisjointPaths,true)
  assert.deepEqual(parseConfig({requireDisjointPaths:false}),parseConfig({}))
  for (const value of [null,1,'true',[]])
    assert.throws(()=>parseConfig({requireDisjointPaths:value}),/requireDisjointPaths/)
})

test('only the story branch convention can be selected in pinned team configuration',()=>{
  assert.equal(parseConfig({}).branchPrefix,undefined)
  assert.equal(parseConfig({branchPrefix:'story/'}).branchPrefix,'story/')
  for (const value of ['story','feature/','../story/','main',null,false])
    assert.throws(()=>parseConfig({branchPrefix:value}),/branchPrefix/)
})

test('guarded queue policy pins all checks and requires explicitly named reviewers',()=>{
  const guardedQueue = {humanReviewers:['Maintainer'],checks:[{name:'ci',appId:15368,workflowId:123}]}
  const config = parseConfig({guardedQueue})
  assert.deepEqual(config.requiredChecks,['ci'])
  assert.deepEqual(config.guardedQueue?.humanReviewers,['maintainer'])
  for(const q of [
    {...guardedQueue,humanReviewers:[]},{...guardedQueue,humanReviewers:['A','a']},
    {...guardedQueue,checks:[]},{...guardedQueue,checks:[{name:'ci',appId:15368}]},
    {...guardedQueue,checks:[{name:'ci',appId:0}]},{...guardedQueue,admin:true}
  ]) assert.throws(()=>parseConfig({guardedQueue:q}),/Invalid/)
  assert.throws(()=>parseConfig({guardedQueue,requiredChecks:['security']}),/Invalid/)
  assert.equal(parseConfig({}).guardedQueue,undefined)
})
