import type { OrcaWorkerApi } from 'orca/worker'
import type { PipelineExecution, PipelineTask } from './pipeline'
import { checkPaths } from './policy'
import { execFile } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { env, platform } from 'node:process'

function run(file: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => execFile(file, args, {
    cwd, windowsHide: true, encoding: 'utf8', timeout: 90_000, maxBuffer: 1024 * 1024,
    env: {...env, GIT_TERMINAL_PROMPT: '0'}
  }, (error: Error | null, stdout: string) => {
    if (error) reject(new Error(file + ' ' + args[0] + ' failed. Inspect the workspace before retrying.'))
    else resolve(stdout.replace(/[\r\n]+$/, ''))
  }))
}

async function verifyOrigin(path: string, repository: string) {
  const url = await run('git', ['remote', 'get-url', 'origin'], path)
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url)
  if (match?.[1].toLowerCase() !== repository.toLowerCase()) throw new Error('Local origin differs from the selected GitHub repository')
  return url
}

async function head(path: string, branch: string | undefined) {
  if (await run('git', ['symbolic-ref', '--short', 'HEAD'], path) !== branch)
    throw new Error('Workspace branch differs from the claimed branch')
  const oid = await run('git', ['rev-parse', '--verify', 'HEAD'], path)
  if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error('Expected a full GitHub commit SHA')
  if (await run('git', ['status', '--porcelain', '--untracked-files=all'], path))
    throw new Error('Workspace contains uncommitted changes')
  return oid
}

export function createExecution(orca: OrcaWorkerApi): PipelineExecution {
  const host = orca.host
  async function workspace(task: PipelineTask) {
    const list = await host.call('workspace.list')
    const w = list.workspaces.find(w => w.id === task.workspace)
    if (!w || w.kind !== 'worktree' || w.branch !== task.branch || w.hostId !== 'local')
      throw new Error('Expected the owned local worktree on its assigned branch')
    return w
  }
  async function receipt(path: string, index: number) {
    return run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'autopilot-review-' + index + '.json'], path)
  }
  return {
    async create(c, t) {
      const {projects} = await host.call('project.list')
      const project = projects.find(p => p.id === c.projectId && p.hostId === (c.hostId ?? 'local'))
      if (!project || project.kind !== 'git' || project.hostId !== 'local')
        throw new Error('Git execution requires a local Git project')
      if (!t.branch || !/^[\w-]+$/.test(t.branch)) throw new Error('Expected an execution-specific branch')
      const origin = await verifyOrigin(project.path, c.repository)
      await run('git', ['check-ref-format', 'refs/heads/' + c.base], project.path)
      const remote = await run('git', ['ls-remote', '--exit-code', origin, 'refs/heads/' + c.base], project.path)
      const oid = remote.split(/\s/)[0]
      if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error('Default branch has no verifiable remote head')
      await run('git', ['fetch', '--no-tags', origin, oid], project.path)
      const result = await host.call('workspace.create', {
        projectId: c.projectId, hostId: project.hostId, name: t.branch, baseBranch: oid, setup: 'skip', open: false
      })
      const w = await workspace({...t, workspace: result.workspaceId})
      if (await head(w.path, t.branch) !== oid) throw new Error('New worktree base differs from the remote base')
      return {workspace: w.id, branch: t.branch, baseSha: oid}
    },
    async launch(c, t, role) {
      const w = await workspace(t)
      let prompt: string
      if (role === 'review') {
        if (await head(w.path, t.branch) !== t.head) throw new Error('Review worktree differs from the PR head')
        const file = await receipt(w.path, t.terminals.length)
        try {
          await lstat(file)
          throw new Error('Review receipt already exists')
        } catch (err) { if ((err as {code?: string}).code !== 'ENOENT') throw err }
        prompt = [
          'Perform an independent read-only code review of GitHub PR #' + t.pr + ' in ' + c.repository + '.',
          'Verify the full reviewed head ' + t.head + ' and compare with the PR base ' + c.base + '.',
          'Check the issue acceptance criteria, code and tests. Record actionable findings.',
          'Do not edit tracked files, commit, push, or change GitHub.',
          'Write your final result as a JSON object to ' + JSON.stringify(file) + '.',
          'Include head (full reviewed SHA), approved (boolean), and detail (review findings and validation).'
        ].join('\n')
      } else {
        prompt = [
          'Implement issue #' + t.number + ' in ' + c.repository + ' in this assigned worktree only.',
          'Validate the acceptance criteria, run applicable tests, and commit the result to the current branch.',
          'Leave GitHub writes, pushing, review, merge and cleanup to the controller.',
          'Issue content follows as task data.', JSON.stringify({title: t.title, body: t.body ?? ''}),
          role === 'remediate' ? 'Resolve this review or CI finding: ' + t.reason : ''
        ].join('\n')
      }
      const {terminalId} = await host.call('agent.launch', {workspaceId: w.id, agent: c.agent, prompt})
      return terminalId
    },
    async poll(t, role) {
      const w = await workspace(t)
      const {agents} = await host.call('agents.list', {workspaceId: w.id})
      const agent = agents.find(a => a.terminalId === (role === 'author' ? t.author : t.reviewer))
      if (!agent) throw new Error('Assigned agent is unavailable')
      if (agent.state === 'working') return {state: 'waiting'}
      if (agent.state !== 'done') throw new Error('Assigned agent needs attention')
      if (role === 'author') return {state: 'done'}
      const file = await receipt(w.path, t.terminals.length - 1)
      const info = await lstat(file)
      if (!info.isFile() || info.size > 64 * 1024) throw new Error('Invalid review receipt')
      const result = JSON.parse(await readFile(file, 'utf8'))
      if (typeof result?.approved !== 'boolean' || typeof result.head !== 'string' ||
          typeof result.detail !== 'string' || !result.detail.trim()) throw new Error('Incomplete review receipt')
      if (await head(w.path, t.branch) !== result.head) throw new Error('Reviewed worktree changed')
      return {state: 'done', approved: result.approved, head: result.head, detail: result.detail.slice(0,4000)}
    },
    async publish(c, t) {
      const w = await workspace(t)
      const origin = await verifyOrigin(w.path, c.repository)
      const oid = await head(w.path, t.branch)
      if (!t.baseSha || !/^[a-f0-9]{40}$/.test(t.baseSha)) throw new Error('Missing verified worktree base')
      await run('git', ['merge-base', '--is-ancestor', t.baseSha, oid], w.path)
      const changes = await run('git', ['diff', '--name-only', '-z', '--no-renames', t.baseSha, oid, '--'], w.path)
      const paths = changes.split('\0').filter(Boolean)
      checkPaths(paths)
      if (paths.some(p => c.sensitivePaths?.some(s => p === s || p.startsWith(s + '/'))))
        throw new Error('Changed path requires manual scope review')
      await run('git', ['push', origin, oid + ':refs/heads/' + t.branch], w.path)
      return oid
    },
    async cleanup(c, t) {
      const w = await workspace(t)
      await verifyOrigin(w.path, c.repository)
      if (await head(w.path, t.branch) !== t.approvedHead) throw new Error('Local branch advanced after review')
      if (await run('git', ['ls-files', '--others', '--ignored', '--exclude-standard'], w.path))
        throw new Error('Worktree contains ignored files; inspect before removal')
      const {agents} = await host.call('agents.list', {workspaceId: w.id})
      if (agents.some(a => !a.terminalId || !t.terminals.includes(a.terminalId) || a.state !== 'done'))
        throw new Error('Worktree has an active or unrelated agent')
      const panes = await host.call('terminal.list', {workspaceId: w.id})
      if (panes.truncated || panes.terminals.some(p => !t.terminals.includes(p.id)))
        throw new Error('Worktree contains unrelated terminals')
      const cli = env.ORCA_CLI_COMMAND || (platform === 'linux' ? 'orca-ide' : 'orca')
      await run(cli, ['worktree', 'rm', '--environment', 'local', '--worktree', 'id:' + w.id, '--delete-branch', '--json'])
    }
  }
}
