import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { githubOrigin, register } from './worker'

test('accepts GitHub remote forms and rejects ambiguous origins', () => {
  for (const url of ['https://github.com/Example/Repo.git', 'git@github.com:Example/Repo', 'ssh://git@github.com/Example/Repo.git']) {
    assert.equal(githubOrigin(url), 'example/repo')
  }
  for (const url of ['https://github.com.evil.test/o/r', 'https://token@github.com/o/r', 'https://github.com/o/..', 'git@github.com:o/r?x', '/local/repo']) {
    assert.throws(() => githubOrigin(url))
  }
})

test('serializes consent and scheduling, scopes consent to the verified origin', async () => {
  const host = mockHost({ results: { 'project.list': { projects: [
    { id: 'p', name: 'Local', kind: 'git', hostId: 'local', path: 'fake' },
    { id: 'other', name: 'Remote', kind: 'git', hostId: 'ssh:one', path: 'fake' }
  ], truncated: false } } })
  let runtime!: ReturnType<typeof register>
  let origin = 'example/repo'
  const calls: string[] = []
  const worker = await mountWorker({ default(orca) {
    runtime = register(orca, {
      origin: async () => origin,
      readyLabel: async () => 'team:ready',
      github: () => ({
        async inspect() { return {
          repo: { nameWithOwner: origin, defaultBranchRef: { name: 'main' }, viewerPermission: 'WRITE',
            isArchived: false, hasIssuesEnabled: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false },
          viewer: 'developer', labels: { available: true, value: ['team:ready'] },
          protection: { available: true, value: true }, rules: { available: true, value: [] },
          workflows: { available: true, value: [] }, instructions: { available: true, value: [] }
        } },
        async readyIssues(label) {
          calls.push('issues')
          assert.equal(label, 'team:ready')
          return [{ number: 1, title: 'Example issue', body: '', url: '', labels: [] }]
        }
      }),
      verify: async () => { calls.push('verify') },
      engine: () => ({
        start: async () => { calls.push('start') }, tick: async () => { calls.push('tick') },
        pause: async () => { calls.push('pause') }, stop: async () => { calls.push('stop') }, tasks: async () => []
      })
    })
  }, deactivate: () => runtime.close() }, { host })
  try {
    const fresh = await worker.request('dashboard.get')
    assert.deepEqual(fresh.repositories, [{ id: 'p', name: 'Local' }])
    await worker.request('dashboard.action', { type: 'selectRepository', repositoryId: 'p' })
    assert.equal(calls.length, 0)
    await assert.rejects(worker.request('dashboard.action', { type: 'start' }))
    const onboarded = await worker.request('dashboard.action', { type: 'finishOnboarding' })
    assert.equal(onboarded.tasks[0].stage, 'queue')
    await Promise.all([
      worker.request('dashboard.action', { type: 'start' }),
      worker.request('dashboard.action', { type: 'pause' })
    ])
    await runtime.poll()
    assert.deepEqual(calls.filter(c => ['start','pause','tick'].includes(c)), ['start','pause'])
    await worker.request('dashboard.action', { type: 'start' })
    origin = 'another/repo'
    await runtime.poll()
    const changed = await worker.request('dashboard.get')
    assert.equal(changed.status, 'Blocked')
    assert.equal(changed.onboarded, false)
    assert.equal(calls.includes('tick'), false)
    assert.deepEqual(worker.refusals, [])
  } finally { await worker.deactivate() }
})

