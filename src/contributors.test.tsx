import { Stack } from 'orca'
import { assert, mockHost, mount, test } from 'orca/testing'
import { contributors } from './contributors'
import type { RepositoryActivity } from './repository-activity'

function pull(number: number, author: string, issues: number[] = [], merged = false): RepositoryActivity['pulls'][number] {
  return {number, author, issues, merged, title: 'Update cache ' + number, url: '', base: 'main', head: 'a'.repeat(40), draft: false, review: 'NONE', checks: 'UNKNOWN'}
}
function issue(number: number, assignees: string[], labels = ['taken']): RepositoryActivity['issues'][number] {
  return {number, assignees, labels, title: 'Fix runner ' + number, url: ''}
}
function source(repository: string, pulls: RepositoryActivity['pulls'], issues: RepositoryActivity['issues']): RepositoryActivity {
  return {repository, pulls, issues, observedAt: 10, base: 'main', partial: false}
}
function render(activities: RepositoryActivity[]) {
  return mount(() => <Stack>{contributors(activities)}</Stack>)
}

test('GitHub contributors include PR authors and active issue assignees without workstation reports', async () => {
  const view = await render([source('team/app', [pull(20, 'Mira', [1]), pull(21, 'mira'), pull(22, 'Former', [], true)],
    [issue(1, ['mira','Jules','jules']), issue(2, ['Mira'], ['status: in progress']), issue(3, ['Backlog'], ['ready'])])])
  assert.ok(view.find({type: 'Text', text: '@Mira'}))
  assert.ok(view.find({text: '2 open PRs · 1 assigned issue'}))
  assert.equal(view.find({type: 'Button', text: 'PR #20'})?.props.tooltip, 'team/app · PR #20 · Update cache 20')
  assert.ok(view.find({type: 'Text', text: '@Jules'}))
  assert.ok(view.find({text: '1 assigned issue'}))
  assert.equal(view.find({type: 'Button', text: 'Issue #1'})?.props.tooltip, 'team/app · Issue #1 · Fix runner 1')
  assert.equal(view.find({text: /Update cache 21|Fix runner 2|GitHub contributors|team\/app/}), null)
  assert.equal(view.find({text: /Former|Backlog|online|workstation|connected/i}), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('aggregate counts keep repositories distinct and use the latest snapshot of each checkout', async () => {
  const outdated = source('Team/App', [pull(20, 'retired')], [])
  const app = {...source('team/app', [pull(20, 'Ada', [1]), pull(20, 'ADA', [1])], [issue(1, ['ada'])]), observedAt: 11}
  const tools = {...source('team/tools', [pull(20, 'ada')], [issue(1, ['Ada'], ['state/working']), issue(1, ['ada'])]), partial: true}
  const view = await render([app, outdated, tools, tools])
  assert.equal(view.find({text: 'Partial activity'}),null)
  assert.equal(view.findAll({type: 'Text', text: '@Ada'}).length, 1)
  assert.ok(view.find({text: '2+ open PRs · 1+ assigned issues'}))
  assert.ok(view.find({type: 'Button', text: 'PR #20'}))
  assert.ok(view.find({text: 'team/app'}))
  assert.equal(view.find({text: /retired/}), null)
  await view.unmount()
})

test('merged PRs and bot-authored PRs do not erase current human assignments', async () => {
  const view = await render([source('team/app', [pull(10, 'human', [1], true), pull(11, 'ci[bot]', [2]), pull(12, ''), pull(13, 'ghost')],
    [issue(1, ['human']), issue(2, ['human', 'ci[bot]']), issue(3, ['ghost','app/release',''])])])
  assert.ok(view.find({type: 'Text', text: '@human'}))
  assert.ok(view.find({text: '2 assigned issues'}))
  assert.ok(view.find({type: 'Button', text: 'Issue #1'}))
  assert.equal(view.find({text: /open PR|\[bot\]|ghost|release/}), null)
  await view.unmount()
})

test('a partial observation uses another counted title when available and retains its repository', async () => {
  const untitled = {...pull(8, 'Ada', [5]), title: ''}
  const app = {...source('team/app', [untitled], [issue(5, ['Ada'])]), partial: true}
  const view = await render([app, source('team/tools', [], [issue(5, ['Ada'])])])
  assert.equal(view.find({type: 'Button', text: 'Issue #5'})?.props.tooltip, 'team/tools · Issue #5 · Fix runner 5')
  assert.ok(view.find({text: 'team/tools'}))
  assert.ok(view.find({text: '1+ open PRs · 1+ assigned issues'}))
  await view.unmount()
  const only = await render([app])
  assert.ok(only.find({text: 'PR #8'}))
  assert.equal(only.find({text: /Fix runner/}), null)
  await only.unmount()
})

test('work references open only the observed repository and number on an explicit press', async () => {
  const report = source('team/app', [{...pull(17, 'Mira'), url: 'https://outside.invalid/spoof'}], [issue(8, ['Dan'])])
  const api = mockHost({results: {'shell.openExternal': {opened: true}}})
  const view = await mount(() => <Stack>{contributors([report])}</Stack>, {host: api})
  assert.deepEqual(api.callsOf('shell.openExternal'), [])
  await view.press({type: 'Button', text: 'PR #17'})
  await view.press({type: 'Button', text: 'Issue #8'})
  assert.deepEqual(api.callsOf('shell.openExternal'), [
    {url: 'https://github.com/team/app/pull/17'}, {url: 'https://github.com/team/app/issues/8'}
  ])
  assert.deepEqual(api.refusals, [])
  await view.unmount()
  const malformed = await render([{...report, repository: 'team/..'}])
  assert.equal(malformed.find({type: 'Button'}), null)
  assert.ok(malformed.find({type: 'Text', text: 'PR #17'}))
  await malformed.unmount()
})

test('contributor rows are bounded and the list is omitted without observed personal work', async () => {
  const view = await render([source('team/app', Array.from({length: 8}, (_, i) => pull(i + 1, 'dev' + i)), [])])
  assert.equal(view.findAll({type: 'Text', text: /@dev/}).length, 6)
  assert.ok(view.find({text: '+2 more'}))
  await view.unmount()
  assert.equal(contributors([source('team/app', [], [issue(1, ['owner'], ['not taken'])])]), null)
})
