import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actor, compareRace, conflictReceipt, owns, title, verifyRaceCommit } from './studio-qualification.mjs'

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

const repo = 'Lukkaz/orcaautopilot-live-20261203'
const run = '20207b74-7aaf-4661-92c9-e3e987f3c6c8'
const base = 'a'.repeat(40)
const accepted = 'b'.repeat(40)
const conflictMessage = 'The branch is at ' + accepted + ' but expected ' + base

function ownedResponse(oid,claim,now=Date.now()) {
  const file=claim && {object:{text:JSON.stringify(claim),isTruncated:false}}
  return 'HTTP/2 200 OK\r\nDate: '+new Date(now).toUTCString()+'\r\n\r\n'+JSON.stringify({
    data:{repository:{defaultBranchRef:{name:'main'},ref:{target:{oid,file}}}}
  })
}

test('release retries only readbacks of its acknowledged commit parent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-release-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const owner = { installation: 'host', execution: 'run', branch: 'studio/run', developer: 'River' }
  await writeFile(join(dir, run + '-27.json'), JSON.stringify(owner))
  const now = Date.now()
  const active = { ...owner, repository: repo.toLowerCase(), issue: 27, generation: 2,
    claimedAt: now, heartbeatAt: now, expiresAt: now + 600000, state: 'active' }
  const released = { ...active, state: 'released' }
  const stale = { oid: base, claim: active }, visible = { oid: accepted, claim: released }
  const other = 'e'.repeat(40)
  async function check(observations, expectedError, mutationError) {
    let writes = 0, reads = 0, snapshot
    const request = async args => {
      if (args.includes('user')) return JSON.stringify({ id: 17, login: owner.developer, type: 'User' })
      if (args.includes('repos/' + repo + '/issues/27')) return JSON.stringify({ title: title(run, 'race'), state: 'open' })
      if (args.some(v => v.startsWith('query=mutation'))) {
        assert.ok(args.includes('oid=' + base))
        assert.deepEqual(JSON.parse(Buffer.from(args.find(v => v.startsWith('content=')).slice(8), 'base64')), released)
        writes++
        if (mutationError) throw mutationError
        return JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: accepted } } } })
      }
      if (args.some(v => v.includes('file(path:$path)'))) {
        assert.ok(args.includes('path=claims/27.json') && !writes)
        return ownedResponse(base,active,now)
      }
      if (args.some(v => v.includes('defaultBranchRef'))) {
        snapshot = writes ? observations[reads++] : stale
        assert.ok(snapshot, 'Unexpected extra read')
        return JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, ref: { target: { oid: snapshot.oid } } } } })
      }
      assert.ok(args.includes('--include') && args.includes('expr=' + snapshot.oid + ':claims/27.json'))
      const object = { text: JSON.stringify(snapshot.claim), isTruncated: false }
      return 'HTTP/2 200 OK\r\nDate: ' + new Date(now).toUTCString() + '\r\n\r\n' + JSON.stringify({ data: { repository: { object } } })
    }
    const result = actor(['release', run, 'race', '27', dir], request)
    if (expectedError) await assert.rejects(result, expectedError)
    else assert.deepEqual(await result, released)
    assert.equal(writes, 1)
    assert.equal(reads, observations.length)
  }
  await check([stale, visible])
  await check([stale, stale, stale, stale], /four reads still returned parent/)
  await check([{ oid: other, claim: active }], /differs at head/)
  await check([{ oid: accepted, claim: { ...released, execution: 'another' } }], /differs at head/)
  await check([{ oid: base, claim: { ...active, heartbeatAt: now + 1 } }], /pre-write record/)
  await check([], /delivery unknown/, new Error('delivery unknown'))
})

test('only a mutation-specific GitHub head mismatch supplies conflict evidence', () => {
  function output(message, path = 'createCommitOnBranch') {
    return JSON.stringify({ errors: [{ message, path: [path] }] })
  }
  assert.deepEqual(conflictReceipt(output(conflictMessage), base), { actual: accepted, message: conflictMessage })
  const singleHead = 'Expected branch to point to "' + base + '" but it did not. Pull and try again.'
  assert.deepEqual(conflictReceipt(output(singleHead), base), { message: singleHead })
  for (const invalid of [output(conflictMessage, 'otherField'), output('permission denied'), output('timeout ' + base), 'timeout']) {
    assert.equal(conflictReceipt(invalid, base), undefined)
  }
})

test('independent runner receipts bind both identities, verified reads, conflict, barrier and source', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dirs = await Promise.all([0, 1].map(() => mkdtemp(join(dir, 'actor-'))))
  const snapshots = new Map([[base, null]])
  const commitIds = [accepted, 'c'.repeat(40), 'd'.repeat(40), 'e'.repeat(40)]
  let head = base
  const identities = ['River', 'Sky'].map((login, i) => ({ user: { id: 100 + i, login }, host: 'host-' + i,
    platform: 'test', node: process.version, pid: 123, revision: 'c'.repeat(40), sourceDigest: 'd'.repeat(64) }))
  const requests = identities.map(identity => async args => {
    if (args.includes('user')) return JSON.stringify({ ...identity.user, type: 'User' })
    if (args.includes('repos/' + repo + '/issues/1')) return JSON.stringify({ title: title(run, 'race'), state: 'open' })
    const field = key => args.find(x => x.startsWith(key + '='))?.slice(key.length + 1)
    const query = field('query')
    if (query?.includes('file(path:$path)')) {
      assert.equal(field('path'),'claims/1.json')
      return ownedResponse(head,snapshots.get(head))
    }
    if (query?.includes('defaultBranchRef')) return JSON.stringify({
      data: { repository: { defaultBranchRef: { name: 'main', target: { oid: base } }, ref: { target: { oid: head } } } }
    })
    const tree = '1'.repeat(40), blob = '2'.repeat(40)
    if (field('expr')?.endsWith(':claims')) {
      const object = snapshots.get(head) ? { __typename: 'Tree', oid: tree } : null
      return JSON.stringify({ data: { repository: { object } } })
    }
    if (args.includes('repos/' + repo + '/git/trees/' + tree) || query?.includes('c0:object')) {
      const text = JSON.stringify(snapshots.get(head)), size = Buffer.byteLength(text)
      if (query) return JSON.stringify({ data: { repository: { c0: { oid: blob, byteSize: size, text, isTruncated: false } } } })
      return JSON.stringify({ sha: tree, truncated: false, tree: [{ path: '1.json', mode: '100644', type: 'blob', size, sha: blob }] })
    }
    if (args.includes('--include')) {
      const record = snapshots.get(field('expr').split(':')[0])
      assert.notEqual(record, undefined)
      const object = record && { text: JSON.stringify(record), isTruncated: false }
      return 'HTTP/2 200 OK\r\nDate: ' + new Date().toUTCString() + '\r\n\r\n' + JSON.stringify({ data: { repository: { object } } })
    }
    assert.ok(query.includes('createCommitOnBranch'))
    if (field('oid') !== head) {
      throw Object.assign(new Error('gh: ' + conflictMessage), {
        stdout: JSON.stringify({ errors: [{ path: ['createCommitOnBranch'], message: conflictMessage }] })
      })
    }
    const claim = JSON.parse(Buffer.from(field('content'), 'base64'))
    head = commitIds.shift()
    snapshots.set(head, claim)
    return JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: head } } } })
  })
  const at = String(Date.now() + 500)
  const results = await Promise.all(identities.map((id, i) =>
    actor(['acquire', run, 'race', '1', dirs[i], at], requests[i], async () => id)))
  const win = results.findIndex(r => r.claim), lose = 1 - win
  const winner = results[win], loser = results[lose]
  const decision = compareRace(loser, winner)
  assert.deepEqual(decision.winner, identities[win].user)
  assert.deepEqual(decision.loser, identities[lose].user)
  assert.equal(decision.mode, 'two-operator race')
  assert.equal(decision.commit, accepted)
  const apiCommit = { sha: accepted, parents: [{ sha: base }], author: { id: winner.user.id } }
  const content = { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(winner.claim)).toString('base64') }
  const immutableRead = (commit, file) => async args => {
    const url = args.at(-1)
    if (url === 'repos/' + repo + '/commits/' + accepted) return JSON.stringify(commit)
    assert.equal(url, 'repos/' + repo + '/contents/claims/1.json?ref=' + accepted)
    return JSON.stringify(file)
  }
  await verifyRaceCommit(decision, winner.claim, immutableRead(apiCommit, content))
  for (const override of [{ sha: base }, { parents: [] }, { author: { id: loser.user.id } }]) {
    await assert.rejects(verifyRaceCommit(decision, winner.claim, immutableRead({ ...apiCommit, ...override }, content)))
  }
  await assert.rejects(verifyRaceCommit(decision, winner.claim, immutableRead(apiCommit, { ...content, content: 'e30=' })))
  for (const i of [win, lose]) {
    assert.deepEqual(JSON.parse(await readFile(join(dirs[i], run + '-1.json.result'), 'utf8')), results[i])
  }
  for (const override of [
    { user: { ...loser.user, id: winner.user.id } }, { host: winner.host.toUpperCase() },
    { verified: { ...winner.claim, developer: loser.user.login } }, { oid: accepted },
    { at: loser.at + 1 }, { run: loser.owner.execution }, { issue: 2 }, { slot: 'third' },
    { conflict: { ...loser.conflict, actual: base } }, { revision: base }, { sourceDigest: '0'.repeat(64) },
    { rejected: false }, { owner: winner.owner }
  ]) assert.throws(() => compareRace(winner, { ...loser, ...override }))
  const simulated = { ...loser, host: winner.host, user: winner.user, owner: { ...loser.owner, developer: winner.user.login },
    pid: winner.pid + 1 }
  assert.throws(() => compareRace(winner, simulated))
  assert.equal(compareRace(winner, simulated, true).mode, 'same-machine simulation')

  await assert.rejects(actor(['release', run, 'race', '1', dirs[win]], requests[lose]), /account/)
  assert.deepEqual(await actor(['release', run, 'race', '1', dirs[lose]], requests[lose]), { owned: false })
  const next = await mkdtemp(join(dir, 'handoff-'))
  const handoffArgs = ['handoff', run, 'race', '1', next, join(dirs[lose], run + '-1.json.result')]
  await assert.rejects(actor(handoffArgs, requests[win], async () => identities[win]), /losing operator/)
  await assert.rejects(actor(handoffArgs, requests[lose], async () => identities[lose]), /first release/)
  assert.equal((await actor(['release', run, 'race', '1', dirs[win]], requests[win])).state, 'released')
  const handoff = await actor(handoffArgs, requests[lose], async () => identities[lose])
  assert.equal(handoff.claim.generation, 2)
  assert.deepEqual(handoff.user, loser.user)
  const ownerPath = join(next, run + '-1.json')
  const stale = await actor(['stale', run, 'race', '1', dirs[win], ownerPath + '.result'], requests[win])
  assert.ok(stale.staleRejected)
  assert.deepEqual(stale.verified, handoff.claim)
  // Recover with only the pre-write owner file, as after a lost mutation response.
  await rm(ownerPath + '.claim')
  await rm(ownerPath + '.result')
  assert.equal((await actor(['release', run, 'race', '1', next], requests[lose])).state, 'released')
  assert.equal(snapshots.get(head).state, 'released')
})
