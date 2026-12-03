import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { GitHub } from '../src/github.ts'

const exec = promisify(execFile)
const script = fileURLToPath(import.meta.url)
const repo = 'Lukkaz/orcaautopilot-live-20261203'
const ghRepo = 'github.com/' + repo
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const ttl = 600000
const gitOid = /^[0-9a-f]{40}$/
const root = fileURLToPath(new URL('../', import.meta.url))

async function gh(args) {
  return (await exec('gh', args, { timeout: 30000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })).stdout
}
const client = new GitHub(repo, gh)

async function account(request = gh) {
  const { id, login, type } = JSON.parse(await request(['api', '--hostname', 'github.com', 'user']))
  assert.ok(type === 'User' && Number.isSafeInteger(id) && id > 0 && login?.trim(), 'Expected an authenticated GitHub user')
  return { id, login }
}

async function participant() {
  const [user, revision] = await Promise.all([account(), exec('git', ['-C', root, 'rev-parse', 'HEAD'])])
  const hash = createHash('sha256')
  for (const path of ['scripts/studio-qualification.mjs', 'src/github.ts', 'src/shared-stage.ts', 'src/effort.ts', 'src/metadata.ts', 'src/workflow.ts', 'src/labels.ts']) {
    hash.update(path).update('\0').update((await readFile(join(root, path), 'utf8')).replaceAll('\r\n', '\n')).update('\0')
  }
  return { user, host: hostname(), platform: process.platform, node: process.version, pid: process.pid,
    revision: revision.stdout.trim(), sourceDigest: hash.digest('hex') }
}

function headConflict(message, expected) {
  if (typeof message !== 'string' || message.match(/\bexpected\b[^\n]{0,100}?\b([0-9a-f]{40})\b/i)?.[1] !== expected) return
  const heads = [...new Set(message.match(/\b[0-9a-f]{40}\b/g) ?? [])]
  if (heads.length === 2) return { actual: heads.find(head => head !== expected), message }
  if (heads.length === 1 && /expected branch to point to/i.test(message)) return { message }
}

// gh api emits GraphQL errors on stdout. A network failure followed by someone
// else's successful claim is inconclusive: require GitHub's own conflict message.
export function conflictReceipt(output, expected) {
  let response
  try { response = JSON.parse(output) } catch { return }
  for (const error of response?.errors ?? []) {
    if (error.path?.at(-1) !== 'createCommitOnBranch') continue
    const conflict = headConflict(error.message, expected)
    if (conflict) return conflict
  }
}

export function compareRace(first, second, simulation = false) {
  const receipts = [first, second]
  for (const r of receipts) {
    assert.equal(r.repository, repo)
    assert.match(r.run, uuid)
    assert.equal(r.slot, 'race')
    assert.ok(Number.isSafeInteger(r.issue) && r.issue > 0)
    assert.ok(Number.isSafeInteger(r.at) && r.at > 0)
    assert.match(r.oid, gitOid)
    assert.match(r.revision, gitOid)
    assert.match(r.sourceDigest, /^[0-9a-f]{64}$/)
    assert.ok(r.host.trim() && Number.isSafeInteger(r.pid) && r.pid > 0)
    assert.ok(r.user.login.trim() && Number.isSafeInteger(r.user.id) && r.user.id > 0)
    assert.equal(r.user.login, r.owner.developer)
    assert.match(r.owner.installation, uuid)
    assert.match(r.owner.execution, uuid)
    assert.equal(r.owner.branch, 'studio/' + r.owner.execution)
    assert.equal(r.verified.repository, repo.toLowerCase())
    assert.equal(r.verified.issue, r.issue)
    assert.equal(r.verified.generation, 1)
    assert.equal(r.verified.state, 'active')
  }
  for (const key of ['run','issue','at','oid','revision','sourceDigest']) assert.equal(first[key], second[key], 'Different ' + key)
  for (const key of ['installation','execution','branch']) assert.notEqual(first.owner[key], second.owner[key], 'Duplicate ' + key)
  if (simulation) {
    assert.equal(first.host, second.host)
    assert.notEqual(first.pid, second.pid)
  } else {
    assert.notEqual(first.user.id, second.user.id, 'Both commands authenticated as the same GitHub user')
    assert.notEqual(first.user.login.toLowerCase(), second.user.login.toLowerCase(), 'Matching logins')
    assert.notEqual(first.host.toLowerCase(), second.host.toLowerCase(), 'Matching hostnames')
  }
  const winners = receipts.filter(r => r.claim && !r.rejected)
  const losers = receipts.filter(r => r.rejected === true && !r.claim)
  assert.equal(winners.length, 1, 'Expected one successful acquisition')
  assert.equal(losers.length, 1, 'Expected one rejected acquisition')
  const [winner] = winners, [loser] = losers
  assert.match(winner.commit, gitOid)
  assert.notEqual(winner.commit, winner.oid)
  if (loser.conflict.actual) assert.equal(loser.conflict.actual, winner.commit)
  assert.deepEqual(headConflict(loser.conflict.message, loser.oid), loser.conflict)
  assert.ok(owns(winner.claim, winner.owner))
  for (const receipt of receipts) assert.deepEqual(receipt.verified, winner.claim)
  return { mode: simulation ? 'same-machine simulation' : 'two-operator race', winner: winner.user, loser: loser.user,
    winnerHost: winner.host, loserHost: loser.host, run: first.run, issue: first.issue, head: winner.oid, commit: winner.commit }
}

export async function verifyRaceCommit(comparison, claim, request = gh) {
  const api = 'repos/' + repo
  const read = async path => JSON.parse(await request(['api', '--hostname', 'github.com', api + path]))
  const [commit, file] = await Promise.all([
    read('/commits/' + comparison.commit), read('/contents/claims/' + comparison.issue + '.json?ref=' + comparison.commit)
  ])
  assert.equal(commit.sha, comparison.commit)
  assert.deepEqual(commit.parents.map(parent => parent.sha), [comparison.head], 'GitHub commit has a different parent')
  assert.equal(commit.author?.id, comparison.winner.id, 'GitHub commit author differs from the winning account')
  assert.ok(file.type === 'file' && file.encoding === 'base64')
  assert.deepEqual(JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')), claim)
}
export function title(run, slot) {
  assert.match(run, uuid)
  assert.ok(['race', 'second', 'third', 'overflow'].includes(slot))
  return '[disposable studio qualification ' + run + '] ' + slot
}

export function owns(current, owner) {
  return current?.state === 'active' && ['installation','developer','execution','branch'].every(
    key => typeof owner?.[key] === 'string' && owner[key].length > 0 && owner[key] === current[key])
}

async function checkIssue(run, slot, number, allowClosed = false, request = gh) {
  assert.match(String(number), /^[1-9][0-9]*$/)
  const issue = JSON.parse(await request(['api', '--hostname', 'github.com', 'repos/' + repo + '/issues/' + number]))
  assert.ok(!issue.pull_request && (issue.state === 'open' || (allowClosed && issue.state === 'closed')) && issue.title === title(run, slot))
  return issue
}

async function prepare(run, slot) {
  const name = title(run, slot)
  const url = (await gh(['issue', 'create', '-R', ghRepo, '--title', name, '--body',
    'Disposable GitHub claim qualification fixture. Acceptance requires verified claim release and issue closure.'])).trim()
  const number = Number(url.split('/').pop())
  console.error(url)
  return number
}

async function close(run, slot, number) {
  const issue = await checkIssue(run, slot, number, true)
  assert.equal(issue.user.id, (await account()).id)
  assert.ok((await client.readClaim(+number))?.state !== 'active', 'Release the active owner first')
  if (issue.state === 'open') await gh(['issue','close',String(number),'-R',ghRepo])
  assert.equal((await checkIssue(run, slot, number, true)).state, 'closed')
  assert.ok((await client.readClaim(+number))?.state !== 'active', 'Fixture closed with an active claim; release its owner')
  return { run, slot, issue: +number, closed: true }
}

export async function actor([action, run, slot, number, state, extra], request = gh, identify = participant) {
  const at = action === 'acquire' ? extra : undefined
  await checkIssue(run, slot, number, action === 'release', request)
  const issue = +number
  const file = join(state, run + '-' + issue + '.json')
  let oid
  let commit
  let conflict
  const adapter = new GitHub(repo, async args => {
    if (args.some(v => v.startsWith('query=mutation') && v.includes('createCommitOnBranch'))) {
      assert.notEqual(action, 'stale', 'Stale owner reached a write')
      if (action === 'acquire' || action === 'handoff') {
        const content = args.find(v => v.startsWith('content=')).slice(8)
        const proposed = JSON.parse(Buffer.from(content, 'base64').toString('utf8'))
        assert.equal(proposed.generation, action === 'acquire' ? 1 : 2, 'Unexpected fixture generation')
      }
      oid = args.find(v => v.startsWith('oid=')).slice(4)
      if (at) {
        const wait = +at - Date.now()
        assert.ok(wait > 0 && wait < 120000, 'Missed or invalid UTC barrier')
        await delay(wait)
      }
      let response
      try { response = await request(args) } catch (error) {
        conflict = conflictReceipt(error.stdout, oid)
        throw error
      }
      const result = JSON.parse(response)
      if (result.errors) conflict = conflictReceipt(response, oid)
      commit = result.data?.createCommitOnBranch?.commit?.oid
      return response
    }
    return request(args)
  })
  if (action === 'acquire' || action === 'handoff') {
    const identity = await identify()
    if (action === 'handoff' && extra) {
      const lost = JSON.parse(await readFile(extra, 'utf8'))
      assert.ok(lost.rejected === true && lost.repository === repo && lost.run === run && lost.slot === slot && lost.issue === issue)
      for (const key of ['host', 'user', 'revision', 'sourceDigest']) assert.deepEqual(lost[key], identity[key], 'Use the original losing operator')
      const released = await adapter.readClaim(issue)
      assert.deepEqual(released, { ...lost.verified, state: 'released' }, 'Winner must first release the verified generation-one claim')
    }
    const execution = randomUUID()
    const owner = { installation: randomUUID(), developer: identity.user.login,
      execution, branch: 'studio/' + execution }
    const evidence = { ...identity, repository: repo, run, slot, issue, at: at ? Number(at) : null, owner }
    await writeFile(file, JSON.stringify(owner), { flag: 'wx', mode: 0o600 })
    let result
    try {
      const claim = await adapter.acquire(issue, owner, ttl)
      const verified = await adapter.verify(claim)
      assert.deepEqual(verified, claim)
      await writeFile(file + '.claim', JSON.stringify(claim), { flag: 'wx', mode: 0o600 })
      result = { ...evidence, oid, commit, claim, verified }
    } catch (err) {
      if (!conflict || err.message !== 'Coordination head changed before acquisition') throw err
      const remote = await adapter.readClaim(issue)
      if (remote?.execution === execution || remote?.state !== 'active') throw err
      result = { ...evidence, oid, rejected: true, reason: err.message, conflict, verified: await adapter.verify(remote) }
    }
    await writeFile(file + '.result', JSON.stringify(result), { flag: 'wx', mode: 0o600 })
    return result
  }
  const owner = JSON.parse(await readFile(file, 'utf8'))
  assert.equal((await account(request)).login, owner.developer, 'Use the account that created this state directory')
  if (action === 'release') {
    const current = await adapter.readClaim(issue)
    if (owns(current, owner)) {
      const released = await adapter.release(current)
      assert.match(commit, gitOid)
      assert.notEqual(commit, oid, 'Release mutation returned its own parent')
      // Acknowledged expected-head mutation: only its exact parent is known stale.
      for (const pause of [0, 250, 750, 1500]) {
        if (pause) await delay(pause)
        const snapshot = await adapter.claimSnapshot(issue)
        if (snapshot.oid !== oid) {
          assert.deepEqual(snapshot.claim, released, 'Release readback differs at head ' + snapshot.oid)
          return released
        }
        assert.deepEqual(snapshot.claim, current, 'Release parent no longer matches the pre-write record')
      }
      throw new Error('Release of issue ' + issue + ' acknowledged at ' + commit + '; four reads still returned parent ' + oid)
    }
    return { owned: false }
  }
  assert.equal(action, 'stale')
  const old = JSON.parse(await readFile(file + '.claim', 'utf8'))
  const current = await adapter.readClaim(issue)
  assert.ok(owns(old, owner) && old.issue === issue && old.repository === repo.toLowerCase() && old.generation === 1 &&
    current?.generation === 2 && current.execution !== old.execution)
  if (extra) {
    const handoff = JSON.parse(await readFile(extra, 'utf8'))
    assert.ok(handoff.repository === repo && handoff.run === run && handoff.slot === slot && handoff.issue === issue)
    assert.deepEqual(handoff.claim, current)
    assert.deepEqual(handoff.verified, current)
    assert.ok(owns(current, handoff.owner))
  }
  await assert.rejects(adapter.renew(old, ttl), /Current ownership could not be verified/)
  await assert.rejects(adapter.release(old), /Current ownership could not be verified/)
  return { staleRejected: true, prior: old, verified: await adapter.verify(current) }
}

async function local() {
  const run = randomUUID()
  const state = await Promise.all(Array.from({ length: 4 }, () => mkdtemp(join(tmpdir(), 'studio-'))))
  const issues = new Map()
  let raceReleaseUnconfirmed = false
  console.error(JSON.stringify({ mode: 'same-machine simulation', run, state }))
  async function child(action, slot, index, at) {
    const args = [script, action, run, slot, String(issues.get(slot)), state[index]]
    if (at) args.push(String(at))
    return JSON.parse((await exec(process.execPath, args, { cwd: state[index], windowsHide: true })).stdout)
  }
  try {
    for (const slot of ['race','second','third']) issues.set(slot, await prepare(run, slot))
    const at = Date.now() + 45000
    const results = await Promise.allSettled([child('acquire','race',0,at),child('acquire','race',1,at)])
    const race = results.map(result => { if (result.status === 'rejected') throw result.reason; return result.value })
    const comparison = compareRace(...race, true)
    const winner = race.findIndex(r => r.claim)
    await verifyRaceCommit(comparison, race[winner].claim)
    console.log(JSON.stringify({ race, comparison }))
    assert.ok((await child('acquire','second',2)).claim)
    assert.ok((await child('acquire','third',3)).claim)
    raceReleaseUnconfirmed = true
    assert.equal((await child('release','race',winner)).state, 'released')
    raceReleaseUnconfirmed = false
    const handoff = (await child('handoff','race',2)).claim
    assert.equal(handoff.generation, race[winner].claim.generation + 1)
    assert.ok((await child('stale','race',winner)).staleRejected)
    assert.deepEqual(await client.verify(handoff), handoff)
    console.log(JSON.stringify({ handoff, thirdIssueAdmitted: true, staleRenewAndReleaseRejected: true }))
  } finally {
    const errors = []
    for (const [slot, issue] of issues) {
      // The failed child may have delivered the release. Preserve its state for recovery.
      if (slot === 'race' && raceReleaseUnconfirmed) continue
      const errorsBeforeRelease = errors.length
      for (const dir of state) {
        try { await readFile(join(dir, run + '-' + issue + '.json')) } catch (err) {
          if (err.code !== 'ENOENT') errors.push(err)
          continue
        }
        try { await actor(['release', run, slot, String(issue), dir]) } catch (err) { errors.push(err); break }
      }
      if (errors.length > errorsBeforeRelease) continue
      try { await close(run, slot, issue) } catch (err) { errors.push(err) }
    }
    if (errors.length) throw new AggregateError(errors, 'Cleanup needs attention: ' + errors.map(e => e.message).join(', '))
  }
}

async function main([action, ...args]) {
  if (action === 'local' && !args.length) return local()
  if (action === 'prepare' && !args.length) {
    const run = randomUUID()
    console.error(JSON.stringify({ run, slot: 'race', repository: repo }))
    return { run, issue: await prepare(run, 'race') }
  }
  if (action === 'compare' && args.length === 2) {
    const receipts = await Promise.all(args.map(async path => JSON.parse(await readFile(path, 'utf8'))))
    const result = compareRace(...receipts)
    await checkIssue(result.run, 'race', result.issue)
    await verifyRaceCommit(result, receipts[0].verified)
    assert.deepEqual(await client.verify(receipts[0].verified), receipts[0].verified)
    return result
  }
  if (action === 'close' && args.length === 3) return close(...args)
  assert.ok(['release','acquire','handoff','stale'].includes(action) && (args.length === 4 || (action !== 'release' && args.length === 5)))
  return actor([action,...args])
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(result => { if (result) console.log(JSON.stringify(result)) }).catch(err => { console.error(err); process.exitCode = 1 })
}
