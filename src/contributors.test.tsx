import { Stack } from 'orca'
import { assert, mount, test } from 'orca/testing'
import { contributors } from './contributors'
import type { RepositoryActivity } from './repository-activity'

function pull(number: number, author: string, issues: number[] = [], merged = false): RepositoryActivity['pulls'][number] {
  return {number, author, issues, merged, title: '', url: '', base: 'main', head: 'a'.repeat(40), draft: false, review: 'NONE', checks: 'UNKNOWN'}
}
function issue(number: number, assignees: string[], labels = ['taken']): RepositoryActivity['issues'][number] {
  return {number, assignees, labels, title: '', url: ''}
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
  assert.ok(view.find({text: 'GitHub contributors'}))
  assert.ok(view.find({text: '@Mira · 2 open PRs · 1 assigned issue'}))
  assert.ok(view.find({text: '@Jules · 1 assigned issue'}))
  assert.equal(view.find({text: /Former|Backlog|online|workstation|connected/i}), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('aggregate counts keep repositories distinct and use the latest snapshot of each checkout', async () => {
  const outdated = source('Team/App', [pull(20, 'retired')], [])
  const app = {...source('team/app', [pull(20, 'Ada', [1]), pull(20, 'ADA', [1])], [issue(1, ['ada'])]), observedAt: 11}
  const tools = {...source('team/tools', [pull(20, 'ada')], [issue(1, ['Ada'], ['state/working']), issue(1, ['ada'])]), partial: true}
  const view = await render([app, outdated, tools, tools])
  assert.ok(view.find({text: 'GitHub contributors · Partial activity'}))
  assert.equal(view.findAll({type: 'Text', text: '@Ada · 2 open PRs · 1 assigned issue'}).length, 1)
  assert.equal(view.find({text: /retired/}), null)
  await view.unmount()
})

test('merged PRs and bot-authored PRs do not erase current human assignments', async () => {
  const view = await render([source('team/app', [pull(10, 'human', [1], true), pull(11, 'ci[bot]', [2]), pull(12, ''), pull(13, 'ghost')],
    [issue(1, ['human']), issue(2, ['human', 'ci[bot]']), issue(3, ['ghost','app/release',''])])])
  assert.ok(view.find({text: '@human · 2 assigned issues'}))
  assert.equal(view.find({text: /open PR|\[bot\]|ghost|release/}), null)
  await view.unmount()
})

test('contributor rows are bounded and the list is omitted without observed personal work', async () => {
  const view = await render([source('team/app', Array.from({length: 8}, (_, i) => pull(i + 1, 'dev' + i)), [])])
  assert.equal(view.findAll({type: 'Text', text: /@dev/}).length, 6)
  assert.ok(view.find({text: '+2 more'}))
  await view.unmount()
  const empty = await render([source('team/app', [], [issue(1, ['owner'], ['not taken'])])])
  assert.equal(empty.find({text: /GitHub contributors/}), null)
  await empty.unmount()
})
