import type { OrcaWorkerApi } from 'orca/worker'
import { issueBranch, worktreeName, type PipelineExecution, type PipelineTask, type ReviewFinding } from './pipeline'
import { checkPaths, requiredTool } from './policy'
import { provider, metadata } from './metadata'
import { execFile } from 'node:child_process'
import { lstat, open, readFile, readdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { parseEffortReport } from './effort'
import { env } from 'node:process'
import { verifyRetirement } from './owned-retirement'
import { orcaExecutable } from './local-orca'
import { basename, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { devNull } from 'node:os'
import { existingBranchNames, recordCleanBranch, recordCreatedBranch } from './merged-cleanup'

function branchName(value: string | null) { return value?.replace(/^refs\/heads\//, '') }
function authorBranch(task:PipelineTask) {
  // Early runs stored only the flat branch. Story runs always record Orca's local branch.
  if (!task.localBranch && task.branch?.startsWith('story/')) throw new Error('Missing recorded local worktree branch')
  return task.localBranch ?? task.branch
}
export function createdBranch(value: string | null, requested: string) {
  const branch = branchName(value)
  if (!branch || branch.split('/').at(-1) !== requested) throw new Error('Unexpected branch of new Orca worktree')
  return branch
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function meaningful(v: unknown, max: number): v is string {
  return typeof v === 'string' && !!v.trim() && v.length <= max
}
export function completion(data: unknown, assignment: NonNullable<PipelineTask['assignment']>, current: string) {
  if (!record(data) || data.assignment !== assignment.id || data.completed !== true ||
      data.role !== assignment.role || !/^[0-9a-f]{40}$/.test(current) || data.head !== current ||
      !meaningful(data.detail, 4000)) throw new Error('Invalid assignment completion receipt')
  if (assignment.role === 'author') {
    if (current === assignment.startHead) throw new Error('Implementation produced no new commit')
    return {head:current, detail:data.detail}
  }
  if (current !== assignment.startHead || typeof data.approved !== 'boolean' ||
      !Array.isArray(data.findings) || data.findings.length > 50) throw new Error('Invalid review result')
  const findings: ReviewFinding[] = []
  for (const f of data.findings) {
    if (!record(f) || typeof f.severity !== 'string' || !['blocker','major','minor','info'].includes(f.severity) ||
        !meaningful(f.path, 1024) || /[\\:\x00-\x1f]/.test(f.path) || f.path.split('/').some(s => !s || s === '.' || s === '..') ||
        !Number.isSafeInteger(f.line) || Number(f.line) < 1 || !meaningful(f.message, 2000))
      throw new Error('Invalid structured review finding')
    findings.push(f as unknown as ReviewFinding)
  }
  if ((data.approved && findings.some(f => f.severity === 'major' || f.severity === 'blocker')) ||
      (!data.approved && !findings.length)) throw new Error('Review verdict conflicts with findings')
  return {head:current, approved:data.approved, findings, detail:[data.detail, ...findings.map(f =>
    f.severity + ' ' + f.path + ':' + f.line + ' ' + f.message)].join('\n').slice(0,8000)}
}

function run(file: string, args: string[], cwd?: string): Promise<string> {
  const argv = file === 'git' ? ['-c','core.hooksPath=' + devNull,'-c','core.fsmonitor=false',...args] : args
  return new Promise((resolve, reject) => execFile(file==='git' || file==='gh' ? requiredTool(file) : file, argv, {
    cwd, windowsHide: true, encoding: 'utf8', timeout: 90_000, maxBuffer: 1024 * 1024,
    env: {...env, GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS:'1'}
  }, (error: Error | null, stdout: string) => {
    if (error) {
      let code = String((error as NodeJS.ErrnoException).code ?? 'unknown')
      if (file !== 'git') {
        try { code = String(JSON.parse(stdout).error?.code ?? code) } catch { /* process launch failed */ }
      }
      reject(new Error(file + ' ' + args[0] + ' failed (' + code + '). Inspect the workspace before retrying.'))
    }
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
  if (await run('git', ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'], path))
    throw new Error('Workspace contains uncommitted changes')
  return oid
}

async function removeOwned(id: string) {
  const cli = orcaExecutable()
  await run(cli, ['worktree', 'rm', '--environment', 'local', '--worktree', workspaceSelector(id), '--json'])
}
function workspaceSelector(id:string) {
  if (id.startsWith('identity:wt2:local:')) return id
  if (id.includes('::')) return 'id:' + id
  throw new Error('Unsupported local Orca worktree identity')
}
type LaunchWorkspace = {id:string;projectId:string;path:string}
export function nativeLaunchReceipt(raw:string, workspace:LaunchWorkspace) {
  const {ok,result} = JSON.parse(raw)
  const expected = workspace.projectId + '::' + workspace.path.replaceAll('\\','/')
  if (!ok || result?.worktreeId?.replaceAll('\\','/') !== expected ||
      result.outcome?.kind !== 'terminal' || !/^term_[0-9a-f-]{36}$/.test(result.outcome.handle) ||
      !meaningful(result.outcome.paneKey,1024) || !meaningful(result.operationId,256) ||
      result.prompt?.delivery !== 'submit' || result.prompt?.outcome !== 'handed-to-terminal')
    throw new Error('Unexpected native launch receipt. Inspect the assigned worktree before recovery.')
  return {terminal:result.outcome.handle as string,paneKey:result.outcome.paneKey as string,operation:result.operationId as string}
}
async function nativeLaunch(w:LaunchWorkspace, agent:string, prompt:string) {
  return nativeLaunchReceipt(await run(orcaExecutable(),['agent','launch','--environment','local','--worktree',
    workspaceSelector(w.id),'--agent',agent,'--surface','terminal','--prompt',prompt,'--json']),w)
}

export function pushCommit(path: string, destination: string, refspec: string) {
  return run('git',['push','--no-verify','--no-follow-tags','--recurse-submodules=no',destination,refspec],path)
}

async function verifyHistory(path: string, base: string, tip: string, sensitivePaths: string[], allowedPaths?: string[]) {
  let commit = tip
  const sensitive = sensitivePaths.map(p => p.toLowerCase())
  while (commit !== base) {
    const object = await run('git',['cat-file','commit',commit],path)
    const parents = object.split('\n\n',1)[0].split('\n').filter(line => line.startsWith('parent '))
    if (parents.length !== 1 || !/^parent [0-9a-f]{40}$/.test(parents[0]))
      throw new Error('Publication requires a linear commit history from the verified base')
    const parent = parents[0].slice(7)
    const raw = await run('git',['diff-tree','--no-commit-id','--raw','--no-abbrev','--no-renames','-r','-z',parent,commit,'--'],path)
    const fields = raw.split('\0')
    if (fields.pop() !== '' || fields.length % 2) throw new Error('Incomplete Git change list')
    for (let i = 0; i < fields.length; i += 2) {
      const header = /^:(\d{6}) (\d{6}) [0-9a-f]{40} [0-9a-f]{40} [ADMT]$/.exec(fields[i])
      if (!header || header.slice(1).includes('160000')) throw new Error('Unsupported Git change or submodule')
      const name = fields[i + 1]
      if (/[\x00-\x1f:\\]/.test(name) || name.split('/').some(s => !s || s === '.' || s === '..'))
        throw new Error('Unsafe Git path')
      checkPaths([name])
      if (allowedPaths && !allowedPaths.some(p => name === p || name.startsWith(p + '/')))
        throw new Error('Changed path is outside the issue allowed paths')
      const lower = name.toLowerCase()
      if (sensitive.some(s => lower === s || lower.startsWith(s + '/')))
        throw new Error('Changed path requires manual scope review')
    }
    commit = parent
  }
  if (await run('git',['rev-parse',base + '^{tree}'],path) === await run('git',['rev-parse',tip + '^{tree}'],path))
    throw new Error('Implementation has no net changes')
}
type NativePane = {handle:string; ptyId:string; tabId:string; leafId:string; incarnationId:string;
  recordedPaneKey?:string; lastOutputAt:number; agentIdentity?:string; worktreeId:string; title:string; orphaned:boolean}

export function verifySetupPane(pane: Pick<NativePane,'handle'|'incarnationId'|'lastOutputAt'|'agentIdentity'|'title'|'orphaned'>,
  baseline: NonNullable<PipelineTask['initialPanes']>[string] = []) {
  const initial = baseline.find(record => record.id === pane.handle && record.incarnation === pane.incarnationId)
  let reason: string
  if (pane.agentIdentity) reason = 'an agent is attached'
  else if (pane.orphaned) reason = 'Orca reports the pane as orphaned'
  else if (pane.title !== 'Terminal 1') reason = 'the pane does not have the default setup title'
  else if (!initial && baseline.some(record => record.id === pane.handle)) reason = 'the pane incarnation changed'
  else if (!initial) reason = 'the pane was absent from the recorded setup panes'
  else if (initial.outputAt !== pane.lastOutputAt) reason = 'the last output timestamp changed'
  else return
  const handle = /^term_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(pane.handle) ? ' ' + pane.handle : ''
  throw new Error('Preserve or close unverified pane' + handle + ' before retrying cleanup (' + reason + ')')
}

export function createExecution(orca: OrcaWorkerApi, removeWorkspace = removeOwned, push = pushCommit, checkStop:()=>void = () => {}, launchAgent = nativeLaunch, inspectRetirement = verifyRetirement): PipelineExecution {
  const host = orca.host
  async function nativePanes(id:string): Promise<NativePane[]> {
    if (!id.includes('::') && !id.startsWith('identity:')) return []
    const cli = orcaExecutable()
    const w = await lookup(id)
    const result = JSON.parse(await run(cli,['terminal','list','--environment','local','--worktree',workspaceSelector(id),'--json']))
    if (!result.ok || result.result?.truncated !== false || !Array.isArray(result.result.terminals) ||
        result.result.terminals.some((p:NativePane & {worktreePath:string}) =>
          !p.worktreePath || resolve(p.worktreePath) !== resolve(w.path) || !p.incarnationId || !p.handle))
      throw new Error('Incomplete native terminal inventory')
    return result.result.terminals
  }
  function paneIds(p:NativePane) {
    return [p.handle,p.ptyId,p.tabId,p.leafId,p.recordedPaneKey,p.tabId + ':' + p.leafId]
  }
  async function capturePanes(t:PipelineTask,id:string) {
    t.initialPanes ??= {}
    const panes = await nativePanes(id)
    t.initialPanes[id] = panes.filter(p => !p.agentIdentity && !p.orphaned && p.title === 'Terminal 1' && Number.isFinite(p.lastOutputAt))
      .map(p => ({id:p.handle,incarnation:p.incarnationId,outputAt:p.lastOutputAt}))
  }
  async function lookup(id?: string) {
    const list = await host.call('workspace.list')
    const w = list.workspaces.find(w => w.id === id)
    if (!w || w.kind !== 'worktree' || w.hostId !== 'local') throw new Error('Expected the owned local worktree')
    return w
  }
  async function workspace(task: PipelineTask) {
    const w = await lookup(task.workspace)
    if (branchName(w.branch) !== authorBranch(task)) throw new Error('Workspace branch changed')
    return w
  }
  async function receipt(path: string, id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid assignment identity')
    return join(await run('git', ['rev-parse', '--absolute-git-dir'], path), 'autopilot-' + id + '.json')
  }
  async function assignedWorkspace(t:PipelineTask, a:NonNullable<PipelineTask['assignment']>) {
    const review = t.reviewWorkspaces?.at(-1)
    const terminal = a.role === 'author' ? t.author : t.reviewer
    if (!terminal || (a.role === 'author' ? a.workspace !== t.workspace :
      review?.workspace !== a.workspace || review?.terminal !== terminal || review?.head !== t.head || a.workspace === t.workspace))
      throw new Error('Assignment workspace or terminal mismatch')
    const w = await lookup(a.workspace)
    const branch = a.role === 'author' ? authorBranch(t) : review?.branch
    if (branchName(w.branch) !== branch) throw new Error('Agent worktree identity changed')
    return {w, terminal, branch}
  }
  async function recoverReview(c:Parameters<PipelineExecution['launch']>[0],t:PipelineTask) {
    const intent = t.reviewIntent
    if (!t.head || !t.branch || intent?.launching || (intent && intent.head !== t.head)) throw new Error('Review launch outcome or head is uncertain')
    const list = await host.call('workspace.list')
    const prefix = worktreeName(c.id,t.number) + '-review-'
    const candidates = list.workspaces.filter(w => w.projectId === c.projectId && w.hostId === 'local' && w.kind === 'worktree' &&
      (intent ? w.branch?.split('/').at(-1) === prefix + intent.id : w.branch?.split('/').at(-1)?.startsWith(prefix) &&
        !t.reviewWorkspaces?.some(r => r.workspace === w.id)))
    if (list.truncated || candidates.length !== 1) throw new Error('Expected one exact review workspace to reconcile')
    const w = candidates[0], branch = branchName(w.branch)!
    const id = branch.split('/').at(-1)!.slice(prefix.length)
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
        w.id === t.workspace || (intent?.workspace && intent.workspace !== w.id) ||
        t.reviewWorkspaces?.some(r => r.workspace === w.id && (r.terminal || r.head !== t.head || r.branch !== branch)))
      throw new Error('Review workspace identity changed')
    const author = await workspace(t)
    const common = await run('git',['rev-parse','--path-format=absolute','--git-common-dir'],w.path)
    if (resolve(w.path) === resolve(author.path) || common === await run('git',['rev-parse','--absolute-git-dir'],w.path) ||
        common !== await run('git',['rev-parse','--path-format=absolute','--git-common-dir'],author.path))
      throw new Error('Review recovery requires a separate linked checkout of the author repository')
    await verifyOrigin(w.path,c.repository)
    if (await head(w.path,branch) !== t.head || await run('git',['ls-files','--others','--ignored','--exclude-standard'],w.path))
      throw new Error('Review workspace contents changed')
    const file = await receipt(w.path,id)
    if (await lstat(file).then(() => true, error => {if (error.code === 'ENOENT') return false; throw error}))
      throw new Error('Review receipt already exists')
    const {agents} = await host.call('agents.list',{workspaceId:w.id})
    const panes = await nativePanes(w.id)
    const ui = await host.call('terminal.list',{workspaceId:w.id})
    if (agents.length || ui.truncated || panes.some(p => p.agentIdentity || p.orphaned || p.title !== 'Terminal 1') ||
        ui.terminals.some(p => !panes.some(n => paneIds(n).includes(p.id)))) throw new Error('Review workspace has an unrecognized agent or pane')
    const baseline = t.initialPanes?.[w.id] ?? []
    if (!intent || panes.some(p => !baseline.some(b => b.id === p.handle && b.incarnation === p.incarnationId && b.outputAt === p.lastOutputAt))) {
      const info = JSON.parse(await run(orcaExecutable(),['worktree','show','--worktree',workspaceSelector(w.id),'--json'])).result?.worktree
      const proof = ['Verified review never launched',id,t.head,...panes.map(p => [p.handle,p.incarnationId,p.lastOutputAt].join('/'))].join(' ')
      if (!info || info.comment !== proof || info.isMainWorktree !== false ||
          panes.some(p => !(p.lastOutputAt >= info.createdAt && p.lastOutputAt - info.createdAt < 2000)))
        throw new Error('Missing operator confirmation of pristine, never-launched review workspace')
      t.initialPanes ??= {}
      t.initialPanes[w.id] = panes.map(p => ({id:p.handle,incarnation:p.incarnationId,outputAt:p.lastOutputAt}))
    }
    t.reviewIntent = {id,head:t.head,workspace:w.id}
    return w
  }
  return {
    async recoverReview(c,t) { await recoverReview(c,t) },
    async create(c, t) {
      const {projects} = await host.call('project.list')
      const project = projects.find(p => p.id === c.projectId && p.hostId === (c.hostId ?? 'local'))
      if (!project || project.kind !== 'git' || project.hostId !== 'local')
        throw new Error('Git execution requires a local Git project')
      if (t.branch !== issueBranch(c,t)) throw new Error('Expected the execution-specific issue branch')
      const name = worktreeName(c.id,t.number)
      const origin = await verifyOrigin(project.path, c.repository)
      await run('git', ['check-ref-format', 'refs/heads/' + c.base], project.path)
      const remote = await run('git', ['ls-remote', '--exit-code', origin, 'refs/heads/' + c.base], project.path)
      const oid = remote.split(/\s/)[0]
      if (!/^[0-9a-f]{40}$/.test(oid)) throw new Error('Default branch has no verifiable remote head')
      checkStop()
      await run('git', ['fetch', '--no-tags', origin, oid], project.path)
      const existing = await existingBranchNames(project.path,name)
      checkStop()
      const result = await host.call('workspace.create', {
        projectId: c.projectId, hostId: project.hostId, name, baseBranch: oid, setup: 'skip', open: false
      })
      const w = await lookup(result.workspaceId)
      const localBranch = createdBranch(w.branch,name)
      if (w.projectId !== c.projectId || await head(w.path, localBranch) !== oid) throw new Error('New worktree base differs from the remote base')
      const proof = await recordCreatedBranch(project.path,w.path,c.repository,localBranch,oid,existing).catch(()=>undefined)
      if (proof) (t.createdBranches ??= {})[w.id]=proof
      await capturePanes(t,w.id)
      return {workspace: w.id, branch: t.branch, localBranch, baseSha: oid}
    },
    async launch(c, t, role, checkpoint = async () => {}) {
      let w = await workspace(t)
      if (w.projectId !== c.projectId) throw new Error('Wrong project for assignment')
      let localBranch = authorBranch(t)
      const id = role === 'review' && t.reviewIntent ? t.reviewIntent.id : randomUUID()
      let reviewWorkspace: NonNullable<PipelineTask['reviewWorkspaces']>[number] | undefined
      let prompt: string
      if (role === 'review') {
        if (!t.head || !/^[a-f0-9]{40}$/.test(t.head)) throw new Error('Invalid PR head')
        try {
          await run('git',['cat-file','-e',t.head + '^{commit}'],w.path)
        } catch {
          const origin = await verifyOrigin(w.path,c.repository)
          checkStop()
          await run('git',['fetch','--no-tags',origin,t.head],w.path)
        }
        if (t.reviewIntent && (t.reviewIntent.head !== t.head || t.reviewIntent.launching || !t.reviewIntent.workspace)) throw new Error('Review intent needs reconciliation')
        const existing = t.reviewIntent?.workspace
        t.reviewIntent ??= {id,head:t.head}
        await checkpoint()
        const name = worktreeName(c.id,t.number) + '-review-' + id
        const priorBranches = existing ? undefined : await existingBranchNames(w.path,name)
        checkStop()
        const result = existing ? {workspaceId:(await recoverReview(c,t)).id} :
          await host.call('workspace.create', {projectId:c.projectId, hostId:'local', name, baseBranch:t.head, setup:'skip', open:false})
        if (result.workspaceId === w.id || (!existing && t.reviewWorkspaces?.some(r => r.workspace === result.workspaceId)))
          throw new Error('Orca reused an existing workspace for review')
        t.reviewIntent!.workspace = result.workspaceId
        await checkpoint()
        const review = await lookup(result.workspaceId)
        localBranch = createdBranch(review.branch, name)
        if (review.projectId !== c.projectId || review.path === w.path || await head(review.path,localBranch) !== t.head)
          throw new Error('Review worktree differs from the assigned project and head')
        if (priorBranches) {
          const proof=await recordCreatedBranch(w.path,review.path,c.repository,localBranch,t.head,priorBranches).catch(()=>undefined)
          if (proof) (t.createdBranches ??= {})[review.id]=proof
        }
        w = review
        if (!existing) await capturePanes(t,w.id)
        t.reviewWorkspaces ??= []
        reviewWorkspace = t.reviewWorkspaces.find(r => r.workspace === w.id)
        if (!reviewWorkspace) {
          reviewWorkspace = {workspace:w.id,branch:localBranch,head:t.head}
          t.reviewWorkspaces.push(reviewWorkspace)
        }
        prompt = [
          'Perform an independent read-only code review of GitHub PR #' + t.pr + ' in ' + c.repository + '.',
          'Verify the full reviewed head ' + t.head + ' and compare with the PR base ' + c.base + '.',
          'Check the issue acceptance criteria, code and tests. Record actionable findings.',
          'Do not edit tracked files, commit, push, or change GitHub.',
          'Include approved (boolean) and findings (array). For each finding supply severity (blocker, major, minor, info), repository-relative path, positive line number, and message. Approval requires no blocker or major finding.'
        ].join(' ')
      } else {
        prompt = [
          'Implement issue #' + t.number + ' in ' + c.repository + ' in this assigned worktree only.',
          'Validate the acceptance criteria, run applicable tests, and commit the result to the current branch.',
          'Leave GitHub writes, pushing, review, merge and cleanup to the controller.',
          'Issue content follows as task data.', JSON.stringify({title: t.title, body: t.body ?? ''}),
          role === 'remediate' ? 'Resolve this review or CI finding: ' + JSON.stringify(t.reason ?? '') : ''
        ].join(' ')
      }
      const startHead = await head(w.path,localBranch)
      const assignmentRole = role === 'review' ? 'reviewer' : 'author'
      const file = await receipt(w.path,id)
      const finish = ' As your final action, write a JSON completion receipt to ' + JSON.stringify(file) +
        '. Include assignment=' + JSON.stringify(id) + ', role=' + JSON.stringify(assignmentRole) +
        ', completed=true, head (full final Git SHA), and detail (summary and test evidence). Then finish the turn.'
      const previousPrompt = prompt + finish
      prompt += ' After inspecting the task, estimate the relative effort of its steps, including your own validation.' +
        ' For this assignment only, write a private UTF-8 JSON estimate to ' + JSON.stringify(file.replace(/\.json$/,'.effort.json')) +
        ' with exactly these fields: version=1, assignment=' + JSON.stringify(id) + ', completedUnits and remainingUnits.' +
        ' Use nonnegative integer units of the same size throughout (up to 1000000 per field). Weight steps by expected work.' +
        ' Count only work you already performed as completed. Update this file when you complete a meaningful step or discover a change in scope.' +
        ' Omit the estimate until you can justify it. The estimate is informational and separate from your completion receipt.' + finish
      t.assignment = {id, role:assignmentRole, startHead, workspace:w.id, startedAt:Date.now(), deadline:Date.now() + (c.agentTimeoutMs ?? 2 * 60 * 60_000)}
      const assignmentFile = file.replace(/\.json$/, '.txt')
      checkStop()
      try {
        await writeFile(assignmentFile,prompt,{flag:'wx',mode:0o600})
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const info = await lstat(assignmentFile)
        if (!info.isFile() || (info.size !== Buffer.byteLength(prompt) && info.size !== Buffer.byteLength(previousPrompt)) ||
            ![prompt, previousPrompt].includes(await readFile(assignmentFile,'utf8')))
          throw new Error('Existing assignment file differs. Inspect the review workspace before retrying.')
      }
      const pointer = 'Read and follow ' + basename(assignmentFile) + ' in the directory printed by git rev-parse --absolute-git-dir.'
      const agent = provider(c,t,role === 'review' ? 'review' : role === 'remediate' ? 'remediation' : 'implementation')
      if (role === 'review') { t.reviewIntent!.launching = true; await checkpoint() }
      checkStop()
      if (!orca.grantedCapabilities.includes('agent:launch')) throw new Error('Agent launch permission required')
      const launch = await launchAgent({id:w.id,projectId:c.projectId,path:w.path},agent,pointer)
      const terminalId = launch.terminal
      t.nativeLaunches ??= []
      t.nativeLaunches.push({...launch,workspace:w.id,assignment:id})

      if (reviewWorkspace) reviewWorkspace.terminal = terminalId
      return terminalId
    },
    async readEffort(c,t) {
      const a = t.assignment
      if (!a || !a.startedAt || Date.now() >= a.deadline) return
      try {
        const {w} = await assignedWorkspace(t,a)
        if (w.projectId !== c.projectId || (a.role === 'reviewer' && a.startHead !== t.head)) return
        const path = (await receipt(w.path,a.id)).replace(/\.json$/,'.effort.json')
        const before = await lstat(path, {bigint:true})
        if (!before.isFile() || before.nlink !== 1n || before.size === 0n || before.size > 1024n) return
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
        try {
          const opened = await handle.stat({bigint:true})
          if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== before.dev || opened.ino !== before.ino ||
              opened.size !== before.size || opened.mtimeNs !== before.mtimeNs) return
          const observedAt = Number(opened.mtimeMs)
          if (observedAt < a.startedAt - 1000 || observedAt > Date.now() + 1000) return
          const buffer = Buffer.alloc(Number(opened.size) + 1)
          const {bytesRead} = await handle.read(buffer,0,buffer.length,0)
          const after = await lstat(path, {bigint:true})
          if (bytesRead !== Number(opened.size) || !after.isFile() || after.nlink !== 1n || after.dev !== opened.dev ||
              after.ino !== opened.ino || after.size !== opened.size || after.ctimeNs !== opened.ctimeNs) return
          const data = JSON.parse(buffer.toString('utf8',0,bytesRead).replace(/^\uFEFF/,''))
          return parseEffortReport(data,a.id,observedAt)
        } finally { await handle.close() }
      } catch { return undefined } // Partial or inaccessible telemetry is an unknown estimate.
    },
    async stopTerminal(t,workspace,terminal) {
      const receipt = t.nativeLaunches?.find(l => l.terminal === terminal)
      if (!receipt) { await host.call('terminal.close',{terminalId:terminal}); return }
      if (receipt.closed || !orca.grantedCapabilities.includes('terminal:send') || receipt.workspace !== workspace)
        throw new Error('Cannot verify owned native terminal for stop')
      const matchesPane = (p:NativePane) => p.recordedPaneKey === receipt.paneKey || p.tabId + ':' + p.leafId === receipt.paneKey
      const panes = await nativePanes(workspace)
      if (!panes.some(p => p.handle === terminal && !p.orphaned && matchesPane(p)))
        throw new Error('Cannot verify owned native terminal for stop')
      await run(orcaExecutable(),['terminal','close','--environment','local','--terminal',terminal,'--json'])
      if ((await nativePanes(workspace)).some(p => p.handle === terminal || matchesPane(p)))
        throw new Error('Native terminal closure is unconfirmed')
    },
    async poll(t, role) {
      const a = t.assignment
      if (!a || a.role !== role) throw new Error('Missing assignment evidence; reconcile this agent')
      if (Date.now() >= a.deadline) return {state:'failed',detail:'Agent assignment timed out; reconcile the running agent'}
      const {w,terminal,branch} = await assignedWorkspace(t,a)
      const {agents} = await host.call('agents.list', {workspaceId: w.id})
      const agent = agents.find(a => a.terminalId === terminal)
      const starting = a.startedAt !== undefined && Date.now() - a.startedAt < 90_000
      if (!agent && starting) return {state:'waiting'}
      if (!agent) throw new Error('Assigned agent is unavailable. Inspect existing session ' + terminal +
        ' in workspace ' + a.workspace + '. Retry to poll this same session after checking its status.')
      if (agent.state === 'working') return {state: 'waiting',activeSince:agent.stateStartedAt}
      if (agent.state !== 'done' && agent.state !== 'waiting') throw new Error('Assigned agent needs attention')
      const file = await receipt(w.path,a.id)
      const info = await lstat(file).catch(error => {
        if (error.code === 'ENOENT') {
          if (starting) return null
          throw new Error('No completion receipt for assignment ' + a.id + '. Inspect existing session ' + terminal +
            ' in workspace ' + a.workspace + '. If the original prompt is visibly unsubmitted, submit it once there. ' +
            'If delivery is uncertain, inspect turn history before taking action. Retry to poll this same session.')
        }
        throw error
      })
      if (!info) return {state:'waiting'}
      if (!info.isFile() || info.size > 64 * 1024) throw new Error('Invalid completion receipt')
      const result = JSON.parse(await readFile(file, 'utf8'))
      const report = completion(result,a,await head(w.path,branch))
      if (role === 'author') await run('git',['merge-base','--is-ancestor',a.startHead,report.head],w.path)
      t.completedTerminals ??= []
      t.completedTerminals.push({id:terminal,stateStartedAt:agent.stateStartedAt})
      return {state:'done', ...report}
    },
    async publish(c, t, beforePush) {
      if (t.branch !== issueBranch(c,t)) throw new Error('Expected the execution-specific issue branch')
      const w = await workspace(t)
      const origin = await verifyOrigin(w.path, c.repository)
      const oid = await head(w.path,authorBranch(t))
      if (t.authoredHead !== oid) throw new Error('Local head differs from the completed implementation receipt')
      if (!t.baseSha || !/^[a-f0-9]{40}$/.test(t.baseSha)) throw new Error('Missing verified worktree base')
      await verifyHistory(w.path,t.baseSha,oid,c.sensitivePaths ?? [],metadata(t.body ?? '').allowedPaths ?? t.allowedPaths)
      const destination = await run('git',['remote','get-url','--push','--all','origin'],w.path)
      if (destination !== origin) throw new Error('Git rewrites the push destination; verify the selected repository')
      await beforePush?.()
      checkStop()
      await push(w.path, 'origin', oid + ':refs/heads/' + t.branch)
      return oid
    },
    async cleanup(c, t, checkpoint = async () => {}, beforeRemove) {
      if (!t.workspace || !t.approvedHead || t.approvedHead !== t.head) throw new Error('Missing approved cleanup identity')
      const reviews = t.reviewWorkspaces ?? []
      const owned = [...reviews, {workspace:t.workspace, branch:authorBranch(t), head:t.approvedHead}]
      if (new Set(owned.map(r => r.workspace)).size !== owned.length) throw new Error('Duplicate worktree identity')
      const journal = t.cleanupJournal ??= {}
      async function absent(id:string) {
        const entry = journal[id]
        const list = await host.call('workspace.list')
        if (list.truncated) throw new Error('Incomplete workspace inventory')
        if (list.workspaces.some(w => w.id === id || (entry && resolve(w.path) === resolve(entry.path)))) return false
        if (!entry) throw new Error('Missing recorded removal intent for absent worktree')
        const stat = await lstat(entry.path).catch(error => {if (error.code === 'ENOENT') return null; throw error})
        const trees = await run('git',['--git-dir=' + entry.common,'worktree','list','--porcelain','-z'])
        if (!trees.startsWith('worktree ') || stat || trees.split('\0').some(field => field.startsWith('worktree ') &&
          resolve(field.slice(9)) === resolve(entry.path))) throw new Error('Worktree removal is unconfirmed')
        return true
      }
      async function verify(target: typeof owned[number], inspectNative=false) {
        const entry = journal[target.workspace]
        if (entry && (entry.head !== target.head || entry.branch !== target.branch)) throw new Error('Cleanup journal identity changed')
        if (await absent(target.workspace)) return
        if (entry?.confirmed) throw new Error('A removed worktree identity reappeared')
        const w = await lookup(target.workspace)
        if (!target.head || w.projectId !== c.projectId || branchName(w.branch) !== target.branch)
          throw new Error('Cleanup worktree identity mismatch')
        const gitDirectory = await run('git',['rev-parse','--absolute-git-dir'],w.path)
        const common = await run('git',['rev-parse','--path-format=absolute','--git-common-dir'],w.path)
        if (gitDirectory === common)
          throw new Error('Refusing to remove the primary checkout')
        const operations=['rebase-merge','rebase-apply','sequencer','BISECT_START','MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD']
        if ((await readdir(gitDirectory)).some(name=>operations.includes(name)))
          throw new Error('Worktree has an unfinished Git operation')
        await verifyOrigin(w.path,c.repository)
        if (await head(w.path,target.branch) !== target.head) throw new Error('Local branch advanced after review')
        if (await run('git', ['ls-files', '--others', '--ignored', '--exclude-standard'], w.path))
          throw new Error('Worktree contains ignored files; inspect before removal')
        if ((await run('git',['ls-files','-v','-z'],w.path)).split('\0').some(row=>row && !row.startsWith('H ')))
          throw new Error('Worktree has hidden index entries')
        const review = reviews.find(r => r.workspace === w.id)
        const allowed = review ? [review.terminal] : t.terminals.filter(id => !reviews.some(r => r.terminal === id))
        for (const pane of await nativePanes(w.id)) {
          const ids = paneIds(pane)
          if (ids.some(id => id && allowed.includes(id))) continue
          verifySetupPane(pane,t.initialPanes?.[w.id])
          allowed.push(...ids.filter((id): id is string => !!id))
        }
        const {agents} = await host.call('agents.list', {workspaceId:w.id})
        if (agents.some(a => !a.terminalId || !allowed.includes(a.terminalId) ||
          (a.state !== 'done' && !(a.state === 'waiting' && t.completedTerminals?.some(
            evidence => evidence.id === a.terminalId && Number.isFinite(a.stateStartedAt) && evidence.stateStartedAt === a.stateStartedAt)))))
          throw new Error('Worktree has an active or unrelated agent')
        const panes = await host.call('terminal.list', {workspaceId:w.id})
        if (panes.truncated || panes.terminals.some(p => !allowed.includes(p.id)))
          throw new Error('Worktree contains unrelated terminals')
        if (entry && (entry.path !== w.path || entry.common !== common)) throw new Error('Cleanup worktree moved')
        if (!entry) journal[w.id] = {path:w.path,common,branch:target.branch!,head:target.head,confirmed:false}
        if (inspectNative) {
          const completedPanes=(t.nativeLaunches ?? []).flatMap(launch=>{
            if (launch.workspace!==target.workspace || launch.closed || !t.terminals.includes(launch.terminal)) return []
            const agent=agents.find(a=>a.terminalId===launch.terminal)
            return agent ? [{paneKey:launch.paneKey,state:agent.state}] : []
          })
          const receipt=journal[w.id]
          const instance=await inspectRetirement({id:w.id, projectId:c.projectId, path:w.path,
            branch:receipt.branch, head:receipt.head, completedPanes},
            async ()=>(await host.call('workspace.readContext'))?.workspaceId)
          if (receipt.instance && instance!==receipt.instance) throw new Error('Worktree instance changed during cleanup')
          receipt.instance=instance
        }
      }
      for (const target of owned) await verify(target,true)
      await checkpoint()
      for (const target of owned) {
        await verify(target)
        if (!await absent(target.workspace)) {
          await beforeRemove?.()
          await verify(target,true)
          const entry=journal[target.workspace]
          const created=t.createdBranches?.[target.workspace]
          const removed=created && await recordCleanBranch(created,entry.path,c.repository,entry.branch,entry.head)
          if (!entry.instance) throw new Error('Missing verified worktree instance')
          checkStop()
          await removeWorkspace(entry.instance)
          if (!await absent(target.workspace)) throw new Error('Orca still lists removed worktree')
          if (removed) entry.removedBranch=removed
        }
        if (!await absent(target.workspace)) throw new Error('Orca still lists removed worktree')
        journal[target.workspace].confirmed = true
        await checkpoint()
      }
    }
  }
}
