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
  await view.press({ label: 'Inspect #3' })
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
  await view.press({text:'Settings'})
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
  await view.press({label:'Inspect #2'})
  assert.ok(view.find({ text: 'Open issue' }))
  assert.ok(view.find({ text: 'Open workspace' }))
  assert.equal(view.find({ text: 'Open pull request' }), null)
  await view.press({text:'Tasks'})
  await view.type({ label: 'Issue title' }, 'New task')
  await view.type({ label: 'Description' }, 'Some details', {replace:true})
  assert.equal(submissions.length, 0)
  await view.press({ text: 'Create issue' })
  assert.deepEqual(submissions, [{ repository, title: 'New task', body: 'Some details' }])
  assert.ok(view.find({ text: 'Open created issue #31' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('emergency stop reaches the viewed project while a manual sync is still pending', async () => {
  const running: DashboardSnapshot = { ...fresh, status: 'Running', repositoryId: 'one', controls: ['pause','emergencyStop'] }
  let tickStarted!: () => void, stopStarted!: () => void
  const syncing = new Promise<void>(resolve => { tickStarted = resolve })
  const stopping = new Promise<void>(resolve => { stopStarted = resolve })
  let finishTick!: (snapshot: DashboardSnapshot) => void, finishStop!: (snapshot: DashboardSnapshot) => void
  const tickResult = new Promise<DashboardSnapshot>(resolve => { finishTick = resolve })
  const stopResult = new Promise<DashboardSnapshot>(resolve => { finishStop = resolve })
  const actions: DashboardAction[] = []
  const view = await mount(panel, { host: mockHost({ requests: {
    'dashboard.get': () => running,
    'dashboard.tick': () => { tickStarted(); return tickResult },
    'dashboard.action': action => { actions.push(action); stopStarted(); return stopResult }
  } }) })
  const tick = view.press({ text: 'Sync now' })
  await syncing
  const stop = view.press({ text: 'Emergency stop' })
  await stopping
  assert.deepEqual(actions, [{ type: 'emergencyStop', projectId: 'one' }])
  finishStop({ ...running, revision: 3, status: 'Stopped', controls: [] })
  finishTick({ ...running, revision: 2 })
  await Promise.all([stop,tick])
  assert.ok(view.find({ text: 'Stopped' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a maintainer reviews the full issue and digest before a separate ready confirmation', async () => {
  const repository = {projectId:'p',fullName:'example/repo',nodeId:'node'}
  const selection = {repository,issueNumber:15}
  const digest = 'd'.repeat(64)
  const body = '<script>literal issue text</script>\n\n## Checks\n- Preserve whitespace'
  const writes: unknown[] = []
  const view = await mount(panel,{host:mockHost({requests:{
    'dashboard.get':()=>({...fresh,issueRepository:repository}),
    'dashboard.previewIssue': input => {
      assert.deepEqual(input,selection)
      return {issueNumber:15,title:'Review me',body,digest,readyLabel:'team:ready',maintainer:'dev',alreadyDesignated:false}
    },
    'dashboard.confirmReady':input=>{writes.push(input);return {issueNumber:15}}
  }})})
  assert.equal(view.find({text:'Confirm ready designation'}),null)
  await view.press({text:'Tasks'})
  await view.type({label:'Open issue number'},'15')
  await view.press({text:'Preview issue'})
  assert.ok(view.find({text:'Review me'}))
  assert.ok(view.find({text:body}))
  assert.ok(view.find({text:digest}))
  assert.equal(writes.length,0)
  await view.press({text:'Confirm ready designation'})
  assert.deepEqual(writes,[{...selection,digest}])
  assert.ok(view.find({text:'Ready designation confirmed for #15'}))
  await view.unmount()
})

test('workstation reports show idle capacity, expire, and require explicit sharing', async () => {
  const target = {projectId:'one',fullName:'team/repo',nodeId:'repo'}
  const actions: DashboardAction[] = []
  const data: DashboardSnapshot = {...fresh,onboarded:true,repositoryId:'one',presence:{
    enabled:false,target,status:'waiting',rows:[
      {id:'11111111-1111-4111-8111-111111111111',at:Date.now(),assigned:0,capacity:2},
      {id:'22222222-2222-4222-8222-222222222222',at:Date.now()-31*60_000,assigned:2,capacity:3}
    ]}}
  const host = mockHost({requests:{'dashboard.get':()=>data,'dashboard.action':action=>{
    actions.push(action)
    return data
  }}})
  const view = await mount(panel,{host})
  assert.deepEqual(actions,[])
  assert.ok(view.find({text:/Idle at last report.*0 of 2 agent slots assigned/}))
  assert.ok(view.find({text:'Offline or sharing stopped'}))
  await view.press({text:'Share workstation presence'})
  assert.deepEqual(actions,[{type:'setPresence',repository:target,enabled:true}])
})
