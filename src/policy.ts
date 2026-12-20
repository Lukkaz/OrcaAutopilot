import { beforePassiveGitHubCommand, passiveGitHubFailure } from './observation-budget.ts'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { dirname } from 'node:path'
import { verifyIssueOwnership, type IssueOwnership } from './issue-ownership.ts'
import { desktopExecutable, type DesktopTool } from './desktop-tools.ts'

const execute = promisify(execFile)
export function commandFailure(program: 'git'|'gh', error: unknown) {
  const failure=error as {stderr?:unknown;code?:unknown;killed?:boolean} | null
  const stderr = String(failure?.stderr ?? '')
  if (failure?.code==='ENOENT') return new DesktopReadError(program==='git'?'missingGit':'missingGh')
  if (program==='git') {
    if (/dubious ownership|unsafe repository/i.test(stderr)) return new DesktopReadError('ownership')
    if (/cannot change to|cannot chdir to/i.test(stderr)) return new DesktopReadError('checkout')
    if (/not a git repository/i.test(stderr)) return new DesktopReadError('notGit')
    if (/no such remote/i.test(stderr)) return new DesktopReadError('noOrigin')
  }
  if (program==='gh' && /HTTP 404|could not resolve to a repository|repository not found/i.test(stderr))
    return new DesktopReadError('access')
  const category = /rate limit|HTTP 429/i.test(stderr) ? 'rate limit' :
    /HTTP 401|bad credentials|authentication failed|not logged|gh auth login/i.test(stderr) ? 'authentication' :
    /HTTP 403|forbidden|permission denied|resource not accessible/i.test(stderr) ? 'permissions' : 'connectivity or timeout'
  return new Error(program + ' operation failed (' + category + ').')
}
const setupMessages={
  missingGit:'Install Git on the computer running Orca, then refresh Workstream for Orca.',
  missingGh:'Install GitHub CLI on the computer running Orca, then run gh auth login --hostname github.com and refresh.',
  checkout:'Orca cannot open this checkout path. Select its current checkout in Orca, then refresh.',
  notGit:'This Orca project path is not a Git checkout. Open the cloned repository in Orca.',
  noOrigin:'This checkout has no origin remote. Set its GitHub origin in Git, then refresh.',
  ownership:'Git refused the ownership of this checkout. Open a checkout owned by your account or review its ownership in Git.',
  access:'GitHub could not find this repository for the current account. Check the GitHub CLI account and its repository access.'
} as const
export class DesktopReadError extends Error {
  readonly reason:keyof typeof setupMessages
  constructor(reason:keyof typeof setupMessages) { super(setupMessages[reason]); this.reason=reason }
}
export function requiredTool(program:DesktopTool) {
  const file=desktopExecutable(program)
  if (!file) throw new DesktopReadError(program==='git'?'missingGit':'missingGh')
  return file
}
async function invoke(program:DesktopTool,args:string[],cwd?:string,partialActivity=false) {
  if (program==='gh') beforePassiveGitHubCommand()
  const file=requiredTool(program)
  const env:NodeJS.ProcessEnv={...process.env,GH_PROMPT_DISABLED:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}
  if (program==='git' && args[0]==='-C') {
    for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR']) delete env[key]
    env.GIT_CEILING_DIRECTORIES=dirname(args[1])
  }
  try {
    const { stdout } = await execute(file, args, {
      cwd, windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, env
    })
    return stdout.trimEnd()
  } catch (error) {
    const failure=commandFailure(program,error)
    if (program==='gh') passiveGitHubFailure(failure,error as {stdout?:string;stderr?:string})
    // gh exits 1 for partial GraphQL responses. Only the observational query may
    // consume this data; its reader still verifies nameWithOwner and missing groups.
    const failed=error as {code?:unknown;stdout?:unknown}
    if (partialActivity && failed.code===1 && typeof failed.stdout==='string') {
      try {
        const partial=JSON.parse(failed.stdout)
        if (partial.data?.repository && Array.isArray(partial.errors) && partial.errors.length) return failed.stdout
      } catch { /* Use the redacted process error. */ }
    }
    // Command arguments and stderr may contain repository data or authenticated URLs.
    throw failure
  }
}

export function command(program: DesktopTool,args:string[],cwd?:string) { return invoke(program,args,cwd) }
export async function activityQuery(args:string[]) {
  try { return await invoke('gh',args,undefined,true) }
  catch (error) {
    if (error instanceof Error) {
      if (error.message==='gh operation failed (authentication).')
        throw new Error('Sign in on this computer with gh auth login --hostname github.com, then refresh Workstream for Orca.')
      if (error.message==='gh operation failed (permissions).')
        throw new Error('The signed-in GitHub account needs read access to this repository. Check organization access, then refresh.')
    }
    throw error
  }
}

export async function githubRead<T>(repository: string, path: string): Promise<T> {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repository)) throw new Error('Invalid repository')
  return JSON.parse(await command('gh', ['api', '--hostname', 'github.com', 'repos/' + repository + (path ? '/' + path : '')]))
}

type Issue = { id: number; number: number; pull_request?: unknown; title: string; body: string | null; state: string; labels: {name: string}[]; assignees?: {login:string}[] }
type LabelEvent = { event: string; label?: { name: string }; created_at: string; actor?: { login: string } | null; user?: { login: string }; updated_at?: string; body?: string }
export function designationDigest(repository:string,issue:{number:number;id:number;title:string;body:string|null}) {
  return createHash('sha256').update(JSON.stringify([repository.toLowerCase(),issue.number,issue.id,issue.title,issue.body??''])).digest('hex')
}
type DesignationContext = {policy:{readyLabel:string; issueOwnership?:IssueOwnership}; viewer:string}
export async function verifyDesignation(repository: string, number: number, expected: { title: string; body?: string },
  context: string | DesignationContext = 'ai:ready', read = githubRead) {
  const label = typeof context === 'string' ? context : context.policy.readyLabel
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue')
  const [issue, events] = await Promise.all([
    read<Issue>(repository, 'issues/' + number),
    read<LabelEvent[]>(repository, 'issues/' + number + '/timeline?per_page=100')
  ])
  if (events.length >= 100) throw new Error('Task history exceeds verification limit')
  const last = events.filter(e => ['labeled','unlabeled'].includes(e.event) && e.label?.name === label).pop()
  if (issue.number !== number || !Number.isSafeInteger(issue.id) || issue.pull_request || issue.state !== 'open' || !issue.labels.some(l => l.name === label) || last?.event !== 'labeled' ||
      !last.actor || issue.title !== expected.title ||
      (issue.body ?? '') !== (expected.body ?? '')) throw new Error('A maintainer must renew the ready designation for this issue revision')
  // GitHub updates issue timestamps on label changes. Bind authorization to the designated content.
  const digest = designationDigest(repository,issue)
  const before = events.slice(0, events.indexOf(last))
  const previous = before.reduce((index, e, i) => e.label?.name === label && ['labeled','unlabeled'].includes(e.event) ? i : index, -1)
  const login = last.actor.login
  if (!before.slice(previous + 1).some(e => e.event === 'commented' && e.user?.login === login &&
      e.body === 'Autopilot ready v1 ' + digest && e.updated_at === e.created_at && e.created_at <= last.created_at)) {
    throw new Error('Ready designation requires an unedited digest comment by the labeling maintainer for the current issue content')
  }
  const actor = await read<{permission: string}>(repository, 'collaborators/' + encodeURIComponent(login) + '/permission')
  if (!['admin','maintain','write'].includes(actor.permission)) throw new Error('Ready label requires repository write permission')
  if (typeof context !== 'string' && context.policy.issueOwnership) verifyIssueOwnership(context.policy.issueOwnership,context.viewer,issue)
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
