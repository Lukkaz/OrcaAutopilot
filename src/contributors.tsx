import { Stack, Text } from 'orca'
import type { RepositoryActivity } from './repository-activity'

const activeLabel = /^(?:(?:status|state)[:/ -]+)?(?:taken|working|in[ -]progress)$/i
const limit = 6

// The reader supplies GitHub logins. App slugs and [bot] identities are not personal logins.
function personalLogin(login: string) {
  return /^[a-z\d][a-z\d_-]{0,38}$/i.test(login) && !/^(?:ghost|github-actions|dependabot)$/i.test(login)
}

type Person = {login: string; pulls: Set<string>; issues: Set<string>; closing: Set<string>}

export function contributors(activities: readonly RepositoryActivity[]) {
  const repositories = new Map<string, RepositoryActivity>()
  for (const activity of activities) {
    const repo = activity.repository.toLowerCase()
    const previous = repositories.get(repo)
    if (!previous || activity.observedAt > previous.observedAt) repositories.set(repo, activity)
  }

  const people = new Map<string, Person>()
  function person(login: string) {
    const key = login.toLowerCase()
    const existing = people.get(key)
    if (existing) return existing
    const entry: Person = {login, pulls: new Set(), issues: new Set(), closing: new Set()}
    people.set(key, entry)
    return entry
  }

  let partial = false
  for (const [repo, activity] of repositories) {
    partial ||= activity.partial
    for (const pr of activity.pulls) {
      if (pr.merged || !personalLogin(pr.author)) continue
      const author = person(pr.author)
      author.pulls.add(repo + '#' + pr.number)
      for (const issue of pr.issues) author.closing.add(repo + '#' + issue)
    }
    for (const issue of activity.issues) {
      if (!issue.labels.some(label => activeLabel.test(label))) continue
      for (const assignee of issue.assignees) {
        if (!personalLogin(assignee)) continue
        const owner = person(assignee)
        const id = repo + '#' + issue.number
        // The PR already represents this author's work. Other assignees retain their assignment.
        if (!owner.closing.has(id)) owner.issues.add(id)
      }
    }
  }

  if (!people.size) return null
  const rows = [...people.values()].sort((a, b) =>
    (b.pulls.size + b.issues.size) - (a.pulls.size + a.issues.size) || a.login.localeCompare(b.login))
  return <Stack gap="xs">
    <Text size="sm" weight="semibold">{partial ? 'GitHub contributors · Partial activity' : 'GitHub contributors'}</Text>
    {rows.slice(0, limit).map(({login, pulls, issues}) => <Text key={login} size="sm">
      {['@' + login, pulls.size && (pulls.size + (pulls.size === 1 ? ' open PR' : ' open PRs')),
        issues.size && (issues.size + (issues.size === 1 ? ' assigned issue' : ' assigned issues'))].filter(Boolean).join(' · ')}
    </Text>)}
    {rows.length > limit && <Text size="xs" muted>{'+' + (rows.length - limit) + ' more'}</Text>}
  </Stack>
}
