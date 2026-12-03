import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)
export async function command(program: 'git' | 'gh', args: string[], cwd?: string) {
  try {
    const { stdout } = await execute(program, args, {
      cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' }
    })
    return stdout.trimEnd()
  } catch {
    // Command arguments and stderr may contain repository data or authenticated URLs.
    throw new Error(program + ' operation failed or timed out. Check authentication and connectivity.')
  }
}

export async function githubRead<T>(repository: string, path: string): Promise<T> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) throw new Error('Invalid repository')
  return JSON.parse(await command('gh', ['api', '--hostname', 'github.com', 'repos/' + repository + '/' + path]))
}

type Issue = { number: number; title: string; body: string | null; state: string; updated_at: string; labels: {name: string}[] }
type LabelEvent = { event: string; label?: { name: string }; created_at: string; actor: { login: string } | null }
export async function verifyDesignation(repository: string, number: number, expected: { title: string; body?: string }, label = 'ai:ready') {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue')
  const [issue, events] = await Promise.all([
    githubRead<Issue>(repository, 'issues/' + number),
    githubRead<LabelEvent[]>(repository, 'issues/' + number + '/timeline?per_page=100')
  ])
  if (events.length >= 100) throw new Error('Task history exceeds verification limit')
  const last = events.filter(e => ['labeled','unlabeled'].includes(e.event) && e.label?.name === label).pop()
  if (issue.state !== 'open' || !issue.labels.some(l => l.name === label) || last?.event !== 'labeled' ||
      !last.actor || issue.updated_at > last.created_at || issue.title !== expected.title ||
      (issue.body ?? '') !== (expected.body ?? '')) throw new Error('A maintainer must renew the ready designation for this issue revision')
  const actor = await githubRead<{permission: string}>(repository, 'collaborators/' + encodeURIComponent(last.actor.login) + '/permission')
  if (!['admin','maintain','write'].includes(actor.permission)) throw new Error('Ready label requires repository write permission')
}

export function dependencies(body: string): number[] {
  const values = new Set<number>()
  for (const line of body.split(/\r?\n/)) {
    if (!/^depends[ -]on\s*:/i.test(line)) continue
    const tokens = line.slice(line.indexOf(':') + 1).trim().split(/[,\s]+/)
    for (const token of tokens) {
      if (!/^#[1-9]\d*$/.test(token) || !Number.isSafeInteger(Number(token.slice(1)))) throw new Error('Invalid issue dependency')
      values.add(Number(token.slice(1)))
    }
  }
  return [...values].sort((a, b) => a - b)
}

export function checkPaths(paths: string[]) {
  const sensitive = /(^|\/)(\.github|\.autopilot|\.git[^/]*|\.env[^/]*|\.orca|infra|terraform|deploy|migrations?|credentials?|security|CODEOWNERS|AGENTS\.md|CLAUDE\.md)(\/|$)|\.(pem|key|tf|tfvars)$/i
  if (!paths.length || paths.some(p => !p || p.startsWith('/') || p.includes('\\') || p.split('/').includes('..') || sensitive.test(p))) {
    throw new Error('Change requires manual scope and security review')
  }
}
