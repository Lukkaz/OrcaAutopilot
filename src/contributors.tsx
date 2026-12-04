import { Box, Button, host, Row, Stack, Text } from 'orca'
import type { RepositoryActivity } from './repository-activity'

const activeLabel = /^(?:(?:status|state)[:/ -]+)?(?:taken|working|in[ -]progress)$/i
const limit = 6

// The reader supplies GitHub logins. App slugs and [bot] identities are not personal logins.
function personalLogin(login: string) {
  return /^[a-z\d][a-z\d_-]{0,38}$/i.test(login) && !/^(?:ghost|github-actions|dependabot)$/i.test(login)
}

type WorkItem = {repository: string; kind: 'PR' | 'Issue'; number: number; title: string}
type Person = {login: string; pulls: Set<string>; issues: Set<string>; closing: Set<string>; item: WorkItem}

function workReference(item: WorkItem) {
  const label = item.kind + ' #' + item.number
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(item.repository) ||
      /\/(?:\.|\.\.)$/.test(item.repository) || !Number.isSafeInteger(item.number) || item.number <= 0)
    return <Text size="xs" muted>{label}</Text>
  const url = 'https://github.com/' + item.repository + (item.kind === 'PR' ? '/pull/' : '/issues/') + item.number
  return <Button size="xs" variant="ghost" tooltip={[item.repository, label, item.title].filter(Boolean).join(' · ')}
    onPress={() => host.call('shell.openExternal', {url})}>{label}</Button>
}

export function contributors(activities: readonly RepositoryActivity[]) {
  const repositories = new Map<string, RepositoryActivity>()
  for (const activity of activities) {
    const repo = activity.repository.toLowerCase()
    const previous = repositories.get(repo)
    if (!previous || activity.observedAt > previous.observedAt) repositories.set(repo, activity)
  }

  const people = new Map<string, Person>()
  function person(login: string, item: WorkItem) {
    const key = login.toLowerCase()
    const existing = people.get(key)
    if (existing) {
      if (!existing.item.title && item.title) existing.item = item
      return existing
    }
    const entry: Person = {login, pulls: new Set(), issues: new Set(), closing: new Set(), item}
    people.set(key, entry)
    return entry
  }

  let partial = false
  for (const [repo, activity] of repositories) {
    partial ||= activity.partial
    for (const pr of activity.pulls) {
      if (pr.merged || !personalLogin(pr.author)) continue
      const author = person(pr.author, {repository: activity.repository, kind: 'PR', number: pr.number, title: pr.title})
      author.pulls.add(repo + '#' + pr.number)
      for (const issue of pr.issues) author.closing.add(repo + '#' + issue)
    }
    for (const issue of activity.issues) {
      if (!issue.labels.some(label => activeLabel.test(label))) continue
      for (const assignee of issue.assignees) {
        if (!personalLogin(assignee)) continue
        const id = repo + '#' + issue.number
        // The PR already represents this author's work. Other assignees retain their assignment.
        if (people.get(assignee.toLowerCase())?.closing.has(id)) continue
        const owner = person(assignee, {repository: activity.repository, kind: 'Issue', number: issue.number, title: issue.title})
        owner.issues.add(id)
      }
    }
  }

  if (!people.size) return null
  const rows = [...people.values()].sort((a, b) =>
    (b.pulls.size + b.issues.size) - (a.pulls.size + a.issues.size) || a.login.localeCompare(b.login))
  return <Stack gap="sm">
    {partial && <Text size="xs" muted>Partial activity</Text>}
    {rows.slice(0, limit).map(({login, pulls, issues, item}) => <Stack key={login} gap="none">
      <Row gap="xs" align="center">
        <Box grow minWidth={0}><Text size="sm" weight="semibold" truncate>{'@' + login}</Text></Box>
        <Text size="xs" muted truncate>{[pulls.size && (pulls.size + (pulls.size === 1 ? ' open PR' : ' open PRs')),
          issues.size && (issues.size + (issues.size === 1 ? ' assigned issue' : ' assigned issues'))].filter(Boolean).join(' · ')}</Text>
        <Box shrink={false}>{workReference(item)}</Box>
      </Row>
      {repositories.size > 1 && <Text size="xs" muted truncate>{item.repository}</Text>}
    </Stack>)}
    {rows.length > limit && <Text size="xs" muted>{'+' + (rows.length - limit) + ' more'}</Text>}
  </Stack>
}
