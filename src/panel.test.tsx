import { assert, mockHost, mount, test } from 'orca/testing'
import type { DashboardAction, DashboardSnapshot } from './protocol'
import * as panel from './panel'

const fresh: DashboardSnapshot = {
  revision: 1, repositories: [{ id: 'one', name: 'Example' }], repositoryId: null,
  onboarded: false, mode: 'observe', settingsEditable: false, maxConcurrency: 3, status: 'Paused', readiness: [], permissions: [],
  modes: [], controls: [], tasks: [], activity: [], audit: []
}

test('discovery is read-only and onboarding is explicit', async () => {
  const actions: DashboardAction[] = []
  const host = mockHost({ requests: {
    'dashboard.get': () => fresh,
    'dashboard.action': action => {
      actions.push(action)
      return { ...fresh, revision: 2, repositoryId: 'one', controls: ['finishOnboarding'] }
    }
  } })
  const view = await mount(panel, { host })
  assert.deepEqual(actions, [])
  assert.equal(view.find({ text: 'Start' }), null)
  await view.select({ label: 'Orca repository' }, 'one')
  await view.press({ text: 'Finish setup' })
  assert.deepEqual(actions, [{ type: 'selectRepository', repositoryId: 'one' }, { type: 'finishOnboarding' }])
  await view.post('dashboard.changed', fresh)
  assert.ok(view.find({ text: 'Finish setup' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows reported task actions and worker failures', async () => {
  const data: DashboardSnapshot = { ...fresh, tasks: [{
    id: 'task', title: 'Fix parser', issue: '#3', stage: 'blocked', state: 'Validation failed',
    dependencies: [], retries: 1, validation: 'Failed', activity: [], actions: ['retry']
  }] }
  const host = mockHost({ requests: {
    'dashboard.get': () => data,
    'dashboard.action': action => {
      assert.deepEqual(action, { type: 'task', taskId: 'task', action: 'retry' })
      throw new Error('Repository unavailable')
    }
  } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Approve' }), null)
  await view.press({ text: 'Retry' })
  assert.ok(view.find({ text: /Repository unavailable/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('sends supported mode and local concurrency choices to the worker', async () => {
  const actions: DashboardAction[] = []
  const data: DashboardSnapshot = { ...fresh, mode: 'assisted', modes: ['observe','assisted','automatic'],
    status: 'Idle', onboarded: true, settingsEditable: true }
  const host = mockHost({ requests: {
    'dashboard.get': () => data,
    'dashboard.action': action => { actions.push(action); return data }
  } })
  const view = await mount(panel, { host })
  await view.select({ label: 'Automation mode' }, 'automatic')
  await view.select({ label: 'Local concurrency limit' }, '30')
  assert.deepEqual(actions, [{ type: 'setMode', mode: 'automatic' }, { type: 'setConcurrency', maxConcurrency: 30 }])
  await view.unmount()
})

test('issue creation requires submission and opens links only in the observed repository', async () => {
  const repository = { projectId: 'p', fullName: 'example/repo', nodeId: 'repo-node' }
  const data: DashboardSnapshot = { ...fresh, issueRepository: repository, canOpenWorkspace: true, tasks: [{
    id: '2', issue: '#2', title: 'Work', state: 'Review', stage: 'review', workspace: 'workspace',
    pr: 'https://github.com/another/repo/pull/22', validation: 'Pending', dependencies: [], retries: 0,
    activity: [], actions: []
  }] }
  const submissions: unknown[] = []
  const host = mockHost({ requests: {
    'dashboard.get': () => data,
    'dashboard.createIssue': input => { submissions.push(input); return { number: 31 } }
  } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Open issue' }))
  assert.ok(view.find({ text: 'Open workspace' }))
  assert.equal(view.find({ text: 'Open pull request' }), null)
  await view.type({ label: 'Issue title' }, 'New task')
  await view.type({ label: 'Description' }, 'Some details')
  assert.equal(submissions.length, 0)
  await view.press({ text: 'Create issue' })
  assert.deepEqual(submissions, [{ repository, title: 'New task', body: 'Some details' }])
  assert.ok(view.find({ text: 'Open created issue #31' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
