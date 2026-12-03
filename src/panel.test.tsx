import { assert, mockHost, mount, test } from 'orca/testing'
import type { DashboardAction, DashboardSnapshot } from './protocol'
import * as panel from './panel'

const fresh: DashboardSnapshot = {
  revision: 1, repositories: [{ id: 'one', name: 'Example' }], repositoryId: null,
  onboarded: false, mode: 'observe', status: 'Paused', readiness: [], permissions: [],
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
