import { Buffer } from 'node:buffer'
import { assert, test } from 'orca/testing'
import { readRepositoryActivity } from './repository-activity'

const head = 'a'.repeat(40)
const page = (nodes: unknown[], hasNextPage = false) => ({nodes, pageInfo: {hasNextPage}})
const updatedAt = "2025-10-01T10:11:12Z"
const issue = {updatedAt, number: 7, title: '<b>[run](bad)</b>', assignees: page([{login: 'alice'}]), labels: page([{name: 'ai:ready'}])}
const successful = {__typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS'}
const commit = (oid = head, contexts: unknown[] = [successful], more = false, state = 'SUCCESS') =>
  ({nodes: [{commit: {oid, statusCheckRollup: {state, contexts: {...page(contexts, more), totalCount: contexts.length}}}}]})
const pull = {
  updatedAt, number: 12, title: 'Manual contribution', author: {login: 'bob'}, headRefOid: head,
  baseRefName: 'release', isDraft: true, mergedAt: null, reviewDecision: 'REVIEW_REQUIRED',
  commits: commit(), latestReviews: page([]), latestOpinionatedReviews: page([]), files: page([]), closingIssuesReferences: page([
    {number: 7, repository: {nameWithOwner: 'Team/Repo'}},
    {number: 8, repository: {nameWithOwner: 'Else/Repo'}}
  ])
}
const repo = {nameWithOwner: 'Team/Repo', defaultBranchRef: {name: 'main'}, issues: page([issue]), closedIssues: page([]), closedPulls: page([]), open: page([pull]), merged: page([])}
const read = (fields: Record<string, unknown>) => readRepositoryActivity('team/repo', async () =>
  JSON.stringify({data: {repository: {...repo, ...fields}}}))

test('a null top-level feed marks only its category unavailable and preserves sibling observations', async () => {
  const activity = await readRepositoryActivity('team/repo', async () => JSON.stringify({
    data: {repository: {...repo, issues: null}},
    errors: [{path:['repository','issues'],message:'Issue records unavailable'}]
  }))
  assert.deepEqual(activity.unavailableGroups,['issues'])
  assert.equal(activity.partial,true)
  assert.deepEqual(activity.pulls.map(p=>p.number),[12])
  const knownEmpty=await read({issues:page([])})
  assert.deepEqual(knownEmpty.unavailableGroups ?? [],[])
})

test('uses one host-pinned read with independent PR feeds and literal observational GitHub rows', async () => {
  let calls = 0
  const activity = await readRepositoryActivity('TEAM/Repo', async args => {
    calls++
    assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', 'graphql', '-f'])
    assert.deepEqual(args.slice(6), ['-f', 'owner=team', '-f', 'name=repo'])
    assert.ok(args[5].startsWith('query=query '))
    assert.ok(args[5].includes('states:[OPEN]') && args[5].includes('states:[MERGED]'))
    assert.ok(!/mutation|headRefName|labels:\s*\[/i.test(args[5]))
    return JSON.stringify({data: {repository: {...repo,
      merged: page([{...pull, number: 13, mergedAt: new Date().toISOString()}, {...pull, number: 14, mergedAt: '2001-01-01T00:00:00Z'}])}}})
  })
  assert.equal(calls, 1)
  assert.equal(activity.repository, 'team/repo')
  assert.equal(activity.partial, false)
  assert.equal(activity.base, 'main')
  assert.deepEqual(activity.issues, [{updatedAt:Date.parse(updatedAt), number: 7, title: issue.title, assignees: ['alice'], labels: ['ai:ready'], url: 'https://github.com/team/repo/issues/7'}])
  assert.equal(activity.pulls.length, 2)
  assert.deepEqual(activity.pulls[0], {updatedAt:Date.parse(updatedAt), number: 12, title: pull.title, author: 'bob', head, base: 'release', draft: true, merged: false,
    review: 'REVIEW_REQUIRED', checks: 'SUCCESS', issues: [7], url: 'https://github.com/team/repo/pull/12', overlaps: [], pathsPartial: false})
  assert.equal(activity.pulls[1].merged, true)
  assert.equal(activity.pulls[1].base, 'release')
})

test('invalid inputs never execute gh and a different returned repository cannot supply rows', async () => {
  let calls = 0
  for (const id of ['https://github.com/team/repo', 'team/..', 'team/repo/issues', 'team/repo?x', 'team/repo\n', 'team/☃'])
    await assert.rejects(readRepositoryActivity(id, async () => { calls++; return '{}' }), /Invalid GitHub repository/)
  assert.equal(calls, 0)
  await assert.rejects(read({nameWithOwner: 'other/repo'}), /identity/)
  await assert.rejects(readRepositoryActivity('team/repo', async () => '🦦'.repeat(530000)), /read limit/)
})

test('missing checks and other commits never report successful head checks', async () => {
  const activity = await read({open: page([
    {...pull, commits: commit('b'.repeat(40))}, {...pull, number: 13, commits: commit(head, [])},
    {...pull, number: 14, commits: {nodes: [{commit: {oid: head, statusCheckRollup: null}}]}, reviewDecision: null}
  ])})
  assert.deepEqual(activity.pulls.map(row => row.checks), ['UNKNOWN', 'UNKNOWN', 'UNKNOWN'])
  assert.equal(activity.pulls[2].review, 'NONE')
  assert.equal(activity.partial, true)
})

function reviewRow(login: string, state = 'APPROVED', oid = head, __typename = 'User') {
  return {author: {login, __typename}, state, commit: {oid}}
}

test('a conflict with the current base survives successful head checks and independent approval', async () => {
  const approved = {...pull, reviewDecision: 'APPROVED', latestReviews: page([reviewRow('alice')])}
  const activity = await read({open: page([
    {...approved, number: 1, mergeable: 'CONFLICTING', mergeStateStatus: 'UNKNOWN'},
    {...approved, number: 2, mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY'},
    {...approved, number: 3, mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND'},
    {...approved, number: 4, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN'},
  ])})
  assert.deepEqual(activity.pulls.map(row=>row.baseStatus), ['conflict', 'conflict', 'behind', undefined])
  assert.equal(activity.pulls[0].review, 'APPROVED')
  assert.equal(activity.pulls[0].checks, 'SUCCESS')
})
const withReviews = (latest: unknown[], opinions: unknown[] = latest, decision: string | null = null, more = false) =>
  ({...pull, latestReviews: page(latest), latestOpinionatedReviews: page(opinions, more), reviewDecision: decision})

test('only distinct human current-head reviews support an approval when branch rules have no decision', async () => {
  const rows = [
    withReviews([reviewRow('ann')]),
    withReviews([reviewRow('bob', 'COMMENTED'), reviewRow('BOT[bot]', 'APPROVED', head, 'Bot')]),
    withReviews([reviewRow('BOB')]),
    withReviews([reviewRow('ann', 'APPROVED', 'b'.repeat(40))], [], 'APPROVED'),
    withReviews([reviewRow('ann', 'COMMENTED')], []),
    withReviews([reviewRow('ann', 'DISMISSED')], [reviewRow('ann')]),
    withReviews([reviewRow('ann')], [reviewRow('ann')], 'REVIEW_REQUIRED')
  ]
  const activity = await read({open: page(rows.map((row, i) => ({...row, number: i + 1})))})
  assert.deepEqual(activity.pulls.map(row => row.review),
    ['APPROVED','NO_CURRENT_HEAD_APPROVAL','NO_CURRENT_HEAD_APPROVAL','NO_CURRENT_HEAD_APPROVAL','COMMENTED','NO_CURRENT_HEAD_APPROVAL','REVIEW_REQUIRED'])
  assert.deepEqual(activity.pulls[0].reviewers, ['ann'])
  assert.equal(activity.partial, false)
})

test('unresolved requests and incomplete review evidence take precedence over approval', async () => {
  const yes = reviewRow('ann'), no = reviewRow('lee','CHANGES_REQUESTED'), comment = reviewRow('lee','COMMENTED')
  const rows = [
    withReviews([yes, comment], [yes, no], 'APPROVED'),
    withReviews([yes], [yes], 'CHANGES_REQUESTED'),
    withReviews([yes], [yes], 'APPROVED', true),
    withReviews([yes], [yes, reviewRow('lee','CHANGES_REQUESTED', 'b'.repeat(40))]),
    {...withReviews([yes]), latestReviews: page([yes], true)},
    {...withReviews([yes]), author: null},
    withReviews([yes], [yes, {...no, commit: null}]),
    withReviews([yes, reviewRow('ci[bot]', 'CHANGES_REQUESTED', head, 'Bot')])
  ]
  const activity = await read({open: page(rows.map((row, i) => ({...row, number: i + 1})))})
  assert.deepEqual(activity.pulls.map(row => row.review), ['CHANGES_REQUESTED','CHANGES_REQUESTED','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN'])
  assert.deepEqual(activity.pulls[0].reviewers, ['lee'])
  assert.equal(activity.partial, true)
})

test('individual head checks disclose skipped, failed and pending jobs even under a successful rollup', async () => {
  const skipped = {...successful, conclusion: 'SKIPPED'}
  const pending = {__typename: 'StatusContext', state: 'PENDING'}
  const failed = {...successful, conclusion: 'TIMED_OUT'}
  const rows = [
    commit(head, [successful, skipped]), commit(head, [skipped, pending, failed]), commit(head, [pending]),
    commit(head, [successful], true), commit(head, [failed], true), commit(head, [{__typename: 'Other'}]),
    commit(head, [successful], false, 'FAILURE'), commit('b'.repeat(40), [skipped])
  ]
  const activity = await read({open: page(rows.map((commits, i) => ({...pull, number: i + 1, commits})))})
  assert.deepEqual(activity.pulls.map(row => row.checks), ['SOME_SKIPPED','FAILURE','PENDING','UNKNOWN','FAILURE','UNKNOWN','FAILURE','UNKNOWN'])
  assert.deepEqual(activity.pulls.map(row => row.checkNote), ['1 skipped','1 failed, 1 pending, 1 skipped','1 pending',
    'Incomplete check details','1 failed, Incomplete check details','Incomplete check details',undefined,undefined])
  assert.equal(activity.partial, true)
})

test('reports only exact case-insensitive paths on the same target and discloses incomplete comparisons', async () => {
  const withFiles = (number: number, baseRefName: string, names: string[], more = false) =>
    ({...pull, number, baseRefName, files: page(names.map(path => ({path})), more)})
  const open = [withFiles(12, 'main', ['Docs/Café', 'src/app.ts']), withFiles(13, 'main', ['docs/cafe\u0301']),
    withFiles(14, 'main', ['src/app.tsx'], true), withFiles(15, 'release', ['src/app.ts'])]
  const activity = await read({open: page(open)})
  assert.deepEqual(activity.pulls.map(row => [row.overlaps, row.pathsPartial]), [[[13], true], [[12], true], [[], true], [[], false]])
  assert.equal(activity.partial, true)
  const truncated = await read({open: page(open, true)})
  assert.ok(truncated.pulls.every(row => row.pathsPartial))
  assert.ok(!JSON.stringify(activity).includes('src/app.ts'))
})

test('each nested and top-level activity cap is visible as partial and malformed identity rows are discarded', async () => {
  for (const fields of [{issues: page([], true)}, {open: page([], true)}, {merged: page([], true)},
    {issues: page([{...issue, labels: page([], true)}])}, {issues: page([{...issue, assignees: page([], true)}])},
    {open: page([{...pull, closingIssuesReferences: page([], true)}])}, {open: null}])
    assert.equal((await read(fields)).partial, true)
  const bad = await read({issues: page([{...issue, number: -3}]), open: page([{...pull, headRefOid: 'short'}])})
  assert.deepEqual([bad.issues, bad.pulls, bad.partial], [[], [], true])
})

test('UTF-8 projection budget leaves room for open and merged PRs when issue data is large', async () => {
  const text = '界'.repeat(256)
  const issues = Array.from({length: 41}, (_, n) => ({...issue, number: n + 1, title: text,
    labels: page(Array(10).fill({name: text})), assignees: page(Array(10).fill({login: text}))}))
  const activity = await read({issues: page(issues), merged: page([{...pull, number: 15, mergedAt: new Date().toISOString()}])})
  assert.ok(activity.partial && activity.issues.length > 0 && activity.issues.length < 40)
  assert.ok(Buffer.byteLength(JSON.stringify(activity)) < 96 * 1024)
  assert.equal(activity.pulls.length, 2)
})

test('recent closed activity keeps source timestamps and is separate from open work',async()=>{
  const recent=new Date(Date.now()-10000).toISOString()
  const activity=await read({closedIssues:page([{...issue,number:15,updatedAt:recent},{...issue,number:16,updatedAt:'2002-01-01T00:00:00Z'}]),
    closedPulls:page([{...pull,number:21,updatedAt:recent}]),issues:page([{...issue,updatedAt:'not an instant'}])})
  assert.deepEqual(activity.closedIssues?.map(i=>[i.number,i.updatedAt]),[[15,Date.parse(recent)]])
  assert.deepEqual(activity.closedPulls?.map(p=>[p.number,p.updatedAt,p.merged]),[[21,Date.parse(recent),false]])
  assert.equal(activity.issues.length,1)
  assert.equal(activity.issues[0].updatedAt,undefined)
  assert.equal(Object.hasOwn(activity.issues[0],'updatedAt'),false)
  assert.deepEqual(activity.pulls.map(p=>p.number),[12])
})
