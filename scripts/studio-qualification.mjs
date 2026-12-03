import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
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

async function gh(args) {
  return (await exec('gh', args, { timeout: 30000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' } })).stdout
}
const client = new GitHub(repo, gh)
export function title(run, slot) {
  assert.match(run, uuid)
  assert.ok(['race', 'second', 'overflow'].includes(slot))
  return '[disposable studio qualification ' + run + '] ' + slot
}

export function owns(current, owner) {
  return current?.state === 'active' && ['installation','developer','execution','branch'].every(
    key => typeof owner?.[key] === 'string' && owner[key].length > 0 && owner[key] === current[key])
}

async function checkIssue(run, slot, number) {
  assert.match(String(number), /^[1-9][0-9]*$/)
  const issue = JSON.parse(await gh(['api', '--hostname', 'github.com', 'repos/' + repo + '/issues/' + number]))
  assert.ok(!issue.pull_request && issue.state === 'open' && issue.title === title(run, slot))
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
  const issue = await checkIssue(run, slot, number)
  assert.equal(issue.user.login, (await gh(['api','--hostname','github.com','user','--jq','.login'])).trim())
  assert.ok((await client.readClaim(+number))?.state !== 'active', 'Release the active owner first')
  await gh(['issue','close',String(number),'-R',ghRepo])
}

async function actor([action, run, slot, number, state, at]) {
  await checkIssue(run, slot, number)
  const issue = +number
  const file = join(state, run + '-' + issue + '.json')
  let oid
  const adapter = new GitHub(repo, async args => {
    if (args.some(v => v.startsWith('query=mutation') && v.includes('createCommitOnBranch'))) {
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
    }
    return gh(args)
  })
  if (action === 'acquire' || action === 'handoff') {
    const execution = randomUUID()
    const owner = { installation: randomUUID(), developer: (await gh(['api','--hostname','github.com','user','--jq','.login'])).trim(),
      execution, branch: 'studio/' + execution }
    await writeFile(file, JSON.stringify(owner), { flag: 'wx' })
    try {
      const claim = await adapter.acquire(issue, owner, ttl, undefined, 2)
      await writeFile(file + '.claim', JSON.stringify(claim), { flag: 'wx' })
      return { pid: process.pid, oid, claim }
    } catch (err) {
      const remote = await adapter.readClaim(issue)
      if (remote?.execution === execution) throw err
      if (err.message === 'Repository concurrency limit reached') return { capacity: true }
      if (oid && remote?.state === 'active' && (err.stderr || '').includes('expected ' + oid)) return { pid: process.pid, oid, rejected: true, reason: err.stderr.trim() }
      throw err
    }
  }
  const owner = JSON.parse(await readFile(file, 'utf8'))
  if (action === 'release') {
    const current = await adapter.readClaim(issue)
    if (owns(current, owner)) return adapter.release(current)
    return { owned: false }
  }
  assert.equal(action, 'stale')
  const old = JSON.parse(await readFile(file + '.claim', 'utf8'))
  await assert.rejects(adapter.renew(old, ttl), /Current ownership could not be verified/)
  await assert.rejects(adapter.release(old), /Current ownership could not be verified/)
  return { staleRejected: true }
}

async function local() {
  const run = randomUUID()
  const state = await Promise.all(Array.from({ length: 4 }, () => mkdtemp(join(tmpdir(), 'studio-'))))
  const issues = new Map()
  console.error(JSON.stringify({ run, state }))
  async function child(action, slot, index, at) {
    const args = [script, action, run, slot, String(issues.get(slot)), state[index]]
    if (at) args.push(String(at))
    return JSON.parse((await exec(process.execPath, args, { cwd: state[index], windowsHide: true })).stdout)
  }
  try {
    for (const slot of ['race','second','overflow']) issues.set(slot, await prepare(run, slot))
    const at = Date.now() + 20000
    const results = await Promise.allSettled([child('acquire','race',0,at),child('acquire','race',1,at)])
    const race = results.map(result => { if (result.status === 'rejected') throw result.reason; return result.value })
    console.log(JSON.stringify({ race }))
    const winner = race.findIndex(r => r.claim)
    assert.ok(winner >= 0 && race[1-winner].rejected && race[winner].oid === race[1-winner].oid && race[0].pid !== race[1].pid)
    assert.ok((await child('acquire','second',2)).claim)
    assert.ok((await child('acquire','overflow',3)).capacity)
    assert.equal((await child('release','race',winner)).state, 'released')
    const handoff = (await child('handoff','race',2)).claim
    assert.equal(handoff.generation, race[winner].claim.generation + 1)
    assert.ok((await child('stale','race',winner)).staleRejected)
    assert.deepEqual(await client.verify(handoff), handoff)
    console.log(JSON.stringify({ handoff, capacityRejected: true, staleRenewAndReleaseRejected: true }))
  } finally {
    const errors = []
    for (const [slot, issue] of issues) {
      try {
        for (const dir of state) {
          try { await readFile(join(dir, run + '-' + issue + '.json')) } catch (err) { if (err.code === 'ENOENT') continue; throw err }
          await actor(['release', run, slot, String(issue), dir])
        }
        await close(run, slot, issue)
      } catch (err) { errors.push(err) }
    }
    if (errors.length) throw new AggregateError(errors, 'Cleanup needs attention: ' + errors.map(e => e.message).join(', '))
  }
}

async function main([action, ...args]) {
  if (action === 'local' && !args.length) return local()
  if (action === 'prepare' && !args.length) {
    const run = randomUUID()
    return { run, issue: await prepare(run, 'race') }
  }
  if (action === 'close' && args.length === 3) return close(...args)
  assert.ok(['release','acquire','handoff','stale'].includes(action) && (args.length === 4 || (action === 'acquire' && args.length === 5)))
  return actor([action,...args])
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(result => { if (result) console.log(JSON.stringify(result)) }).catch(err => { console.error(err); process.exitCode = 1 })
}
