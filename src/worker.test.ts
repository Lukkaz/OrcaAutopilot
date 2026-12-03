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

const scenarios = [
  { guardedQueue: false, mode: 'assisted' }, { guardedQueue: true, mode: 'automatic' },
  { guardedQueue: true, mode: 'assisted' }, { guardedQueue: true, mode: 'observe' }
] as const
for (const { guardedQueue, mode } of scenarios) test('runs ' + mode + ' with guarded queue ' + guardedQueue, async () => {
  const host = mockHost({ capabilities: ['workspace:write', 'workspace:read', 'workspace:create', 'agent:read', 'agent:launch', 'terminal:send', 'storage:own'], results: { 'project.list': { projects: [
    { id: 'p', name: 'Local', kind: 'git', hostId: 'local', path: 'fake' },
    { id: 'other', name: 'Remote', kind: 'git', hostId: 'ssh:one', path: 'fake' }
  ], truncated: false }, 'workspace.list': { workspaces: [{ id: 'ws', kind: 'worktree', name: 'Task', path: 'fake', branch: 'branch', hostId: 'local', projectId: 'p' }], truncated: false }, 'workspace.open': { opened: true } } })
  let runtime!: ReturnType<typeof register>
  let origin = 'example/repo'
  const calls: string[] = []
  let tracking = false
  let completed = false
  let inspections = 0
  const worker = await mountWorker({ default(orca) {
    runtime = register(orca, {
      ledger: async () => ({ claims: [], partial: false }), cliAgents: async () => [],
      origin: async () => origin,
      identity: async repo => 'node-' + repo,
      createIssue: async (node, title, body) => {
        assert.deepEqual([node, title, body], ['node-example/repo','New task','Description'])
        calls.push('createIssue')
        return 14
      },
      policy: async () => ({ readyLabel: 'team:ready', guardedQueue }),
      github: () => ({
        async inspect() {
          inspections++
          if (origin === 'another/repo') throw new Error('GitHub temporarily unavailable')
          return {
          repo: { nameWithOwner: origin, defaultBranchRef: { name: 'main' }, viewerPermission: 'WRITE',
            isArchived: false, hasIssuesEnabled: true, mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false },
          viewer: 'developer', labels: { available: true, value: ['team:ready'] },
          protection: { available: true, value: true }, rules: { available: true, value: [{ type: 'merge_queue' }] },
          workflows: { available: true, value: [] }, instructions: { available: true, value: [] }
        } },
        async readyIssues(label) {
          calls.push('issues')
          assert.equal(label, 'team:ready')
          return mode === 'observe' ? [] : [{ number: 1, title: 'Example issue', body: '', url: '', labels: [] }]
        }
      }),
      verify: async () => { calls.push('verify') },
      engine: () => ({
        start: async options => { assert.deepEqual(options, { autonomous: mode === 'automatic', supervised: mode === 'assisted' && guardedQueue, maxConcurrency: 2 }); calls.push('start') }, tick: async () => { calls.push('tick') },
        pause: async () => { calls.push('pause') }, stop: async () => { calls.push('stop') },
        action: async (number, action, head) => { if (action === 'approve') assert.equal(head, 'b'.repeat(40)); calls.push(action + number) },
        tasks: async () => tracking ? [{ id: '1', issue: '#1', title: 'Example issue', workspace: 'ws', state: 'Queued',
          stage: completed ? 'complete' : 'queue', validation: 'Verified', retries: 0, dependencies: [], activity: [], head: 'b'.repeat(40), actions: mode === 'assisted' && guardedQueue ? ['pause','approve'] : ['pause'] }] : []
      })
    })
  }, deactivate: () => runtime.close() }, { host })
  try {
    await assert.rejects(worker.request('dashboard.tick'), /running scheduler/)
    const fresh = await worker.request('dashboard.get')
    assert.deepEqual(fresh.repositories, [{ id: 'p', name: 'Local' }])
    await worker.request('dashboard.action', { type: 'selectRepository', repositoryId: 'p' })
    await runtime.discoverySettled()
    assert.equal(calls.length, 0)
    await assert.rejects(worker.request('dashboard.action', { type: 'start' }))
    await worker.request('dashboard.action', { type: 'finishOnboarding' })
    await runtime.discoverySettled()
    const onboarded = await worker.request('dashboard.get')
    if (mode === 'observe') assert.deepEqual(onboarded.tasks, [])
    else assert.equal(onboarded.tasks[0].stage, 'queue')
    assert.equal(onboarded.maxConcurrency, 3)
    assert.deepEqual(onboarded.modes, guardedQueue ? ['observe', 'assisted', 'automatic'] : ['observe', 'assisted'])
    if (!guardedQueue) await assert.rejects(worker.request('dashboard.action', { type: 'setMode', mode: 'automatic' }))
    await assert.rejects(worker.request('dashboard.action', { type: 'setConcurrency', maxConcurrency: 31 }))
    await worker.request('dashboard.action', { type: 'setConcurrency', maxConcurrency: 2 })
    const manual = await worker.request('dashboard.action', { type: 'setMode', mode: 'observe' })
    assert.equal(manual.controls.includes('start'), true)
    const create = { repository: manual.issueRepository!, title: ' New task ', body: 'Description' }
    await assert.rejects(worker.request('dashboard.createIssue', { ...create, title: ' ' }))
    await assert.rejects(worker.request('dashboard.createIssue', { ...create, repository: { ...create.repository, nodeId: 'stale' } }))
    assert.deepEqual(await worker.request('dashboard.createIssue', create), { number: 14 })
    assert.equal(calls.filter(c => c === 'createIssue').length, 1)
    await worker.request('dashboard.action', { type: 'setMode', mode })
    await Promise.all([
      worker.request('dashboard.action', { type: 'start' }),
      worker.request('dashboard.action', { type: 'pause' })
    ])
    await runtime.poll()
    assert.deepEqual(calls.filter(c => ['start','pause','tick'].includes(c)), ['start','pause'])
    await worker.request('dashboard.action', { type: 'start' })
    tracking = true
    const active = await worker.request('dashboard.get')
    assert.equal(active.status, 'Running')
    assert.deepEqual(await worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: '1' }), { opened: true })
    await assert.rejects(worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: 'unknown' }))
    host.respond('workspace.list', { workspaces: [{ id: 'ws', kind: 'worktree', name: 'Task', path: 'fake', branch: 'branch', hostId: 'local', projectId: 'different' }], truncated: false })
    await assert.rejects(worker.request('dashboard.openWorkspace', { repository: active.issueRepository!, taskId: '1' }))
    assert.equal(host.callsOf('workspace.open').length, 1)
    assert.equal(active.settingsEditable, false)
    await assert.rejects(worker.request('dashboard.action', { type: 'setConcurrency', maxConcurrency: 1 }))
    assert.ok(active.tasks[0].actions.includes('pause'))
    await worker.request('dashboard.action', { type: 'task', taskId: '1', action: 'pause' })
    assert.ok(calls.includes('pause1'))
    const approve = { type: 'task', taskId: '1', action: 'approve', repository: active.issueRepository! } as const
    await assert.rejects(worker.request('dashboard.action', { ...approve, expectedHead: 'a'.repeat(40) }))
    if (mode === 'assisted' && guardedQueue) {
      await worker.request('dashboard.action', { ...approve, expectedHead: 'b'.repeat(40) })
      assert.ok(calls.includes('approve1'))
    }
    assert.equal(calls.filter(entry => entry === 'issues').length, 1)
    completed = true
    const synced = await worker.request('dashboard.tick')
    assert.equal(synced.status, 'Running')
    origin = 'another/repo'
    await runtime.poll()
    const changed = await worker.request('dashboard.get')
    assert.equal(changed.status, 'Blocked')
    assert.equal(changed.onboarded, false)
    await runtime.discoverySettled()
    const before = inspections
    const failed = await worker.request('dashboard.get')
    await worker.request('dashboard.get')
    assert.equal(inspections, before)
    assert.ok(failed.readiness.some(r => r.detail.includes('Next retry')))
    assert.equal(calls.filter(entry => entry === 'tick').length, 1)
    assert.deepEqual(worker.refusals, [])
  } finally { await worker.deactivate() }
})
