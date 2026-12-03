import type { OrcaWorkerApi, JsonValue } from 'orca/worker'
import { randomUUID } from 'node:crypto'
import { freemem } from 'node:os'
import { GitHub, checksPassed, type Claim } from './github'
import { createExecution } from './execution'
import { PipelineController, type PipelineRun, type PipelineTask, type PipelineConfig } from './pipeline'
import { githubRead, command, verifyDesignation } from './policy'
import { readConfig } from './config'
import { ingest, nextScan, type IntakeClock } from './intake'
import { mergeEligible } from './merge'
import { isDeepStrictEqual } from 'node:util'
import type { DashboardTask, TaskAction, TaskStage } from './protocol'

type RunPolicy = Awaited<ReturnType<typeof readConfig>>
type Context = { runId: string; installation: string; viewer: string; supervised?: boolean; base: string; sha: string; policy: RunPolicy }
const stages: Record<PipelineTask['phase'],TaskStage> = {
  queued:'queue', implement:'active', working:'active', pull:'active', review:'review', reviewing:'review',
  checks:'ci', approval:'merge', merge:'merge', remediate:'active', cleanup:'active', complete:'complete',
  blocked:'blocked', cancelled:'blocked'
}
const ttl = 20 * 60_000
function actions(t: PipelineTask, supervised = false): TaskAction[] {
  if (t.pending === 'cleanup' && t.phase === 'blocked') return ['retry']
  if (t.pending) return []
  if (t.phase === 'blocked') return t.retryPhase ? ['retry'] : []
  if (t.paused) return ['queue']
  if (supervised && t.phase === 'approval' && !t.submittedHead && t.head && t.head === t.approvedHead) return ['approve','pause']
  if (t.phase === 'queued') return ['cancel','pause']
  if (['complete','cancelled'].includes(t.phase)) return []
  return ['pause']
}

export function engineFor(orca: OrcaWorkerApi, projectId: string, repository: string) {
  const prefix = 'engine.v1.' + projectId + '.' + repository.toLowerCase().replace('/','.')
  const get = async <T>(key: string) => (await orca.storage.get(prefix + '.' + key)) as unknown as T | null
  const set = (key: string, value: unknown) => orca.storage.set(prefix + '.' + key, JSON.parse(JSON.stringify(value)) as JsonValue)
  const gh = new GitHub(repository, args => command('gh', args))
  const execution = createExecution(orca)
  async function context(config: PipelineConfig) {
    const ctx = await get<Context>('context')
    if (!ctx || ctx.runId !== config.id) throw new Error('Run metadata requires recovery')
    return ctx
  }
  async function owned(t: PipelineTask) {
    const claim = await get<Claim>('claim.' + t.number)
    if (!claim) throw new Error('Missing local task claim')
    return gh.verify(claim)
  }
  async function heartbeat(c: PipelineConfig, t: PipelineTask) {
    const ctx = await context(c)
    const id = c.id + '-' + t.number
    const key = 'claim.' + t.number
    let claim = await get<Claim>(key)
    if (claim?.execution !== id) {
      await verifyDesignation(repository,t.number,t,ctx.policy.readyLabel)
      const remote = await gh.readClaim(t.number)
      claim = remote?.execution === id && remote.installation === ctx.installation
        ? await gh.verify(remote)
        : await gh.acquire(t.number,{ execution:id, installation:ctx.installation, developer:ctx.viewer, branch:t.branch! },ttl,undefined,ctx.policy.maxConcurrency)
      await set(key,claim)
    } else {
      claim = await gh.verify(claim)
      if (Date.now() + ttl / 2 >= claim.expiresAt || (t.pr && claim.pr !== t.pr)) await set(key,await gh.renew(claim,ttl,t.pr))
    }
  }
  async function cleanupClaim(c:PipelineConfig,t:PipelineTask) {
    const expected = await get<Claim>('claim.' + t.number)
    const remote = await gh.readClaim(t.number)
    if (!expected || !remote || remote.repository !== repository.toLowerCase() || remote.issue !== t.number ||
        remote.execution !== c.id + '-' + t.number || remote.installation !== expected.installation ||
        remote.generation !== expected.generation || remote.branch !== t.branch || remote.pr !== t.pr)
      throw new Error('Cleanup claim identity changed')
    return remote
  }
  function fullyRemoved(t:PipelineTask) {
    return [t.workspace,...(t.reviewWorkspaces ?? []).map(r => r.workspace)].every(id => id && t.cleanupJournal?.[id]?.confirmed)
  }
  async function cleanup(c:PipelineConfig,t:PipelineTask) {
    const claim = await cleanupClaim(c,t)
    const status = await gh.findPr(claim.branch,(await context(c)).base)
    if (!status || status.number !== t.pr || status.state !== 'MERGED' || status.headRefOid !== t.approvedHead || t.head !== t.approvedHead)
      throw new Error('Merged execution identity is unconfirmed')
    const key = 'cleanup.' + c.id + '.' + t.number
    t.cleanupJournal = await get<PipelineTask['cleanupJournal']>(key) ?? t.cleanupJournal
    if (claim.state === 'released' && !fullyRemoved(t)) throw new Error('Claim released before verified cleanup')
    await execution.cleanup(c,t,async () => {
      await cleanupClaim(c,t)
      await set(key,t.cleanupJournal)
    })
  }
  async function release(c:PipelineConfig,t:PipelineTask) {
    if (!fullyRemoved(t)) throw new Error('Every owned worktree must be confirmed removed before release')
    const claim = await cleanupClaim(c,t)
    if (claim.state !== 'released') await gh.release(claim)
  }
  const controller = new PipelineController({
    load: () => get<PipelineRun>('run'), save: run => set('run',run)
  }, {
    ...execution,
    async create(c,t) {
      await verifyDesignation(repository,t.number,t,(await context(c)).policy.readyLabel)
      await owned(t)
      return execution.create(c,t)
    },
    async launch(c,t,role) {
      await verifyDesignation(repository,t.number,t,(await context(c)).policy.readyLabel)
      await owned(t)
      return execution.launch(c,t,role)
    },
    async publish(c,t) {
      await verifyDesignation(repository,t.number,t,(await context(c)).policy.readyLabel)
      await owned(t)
      return execution.publish!(c,t)
    },
    cleanup
  }, {
    claim:heartbeat,
    release,
    async pull(c,t) {
      const ctx = await context(c)
      const claim = await owned(t)
      await verifyDesignation(repository,t.number,t,ctx.policy.readyLabel)
      const remote = await githubRead<{object:{sha:string}}>(repository,'git/ref/heads/' + claim.branch)
      const head = remote.object.sha
      const pr = await gh.createPr(claim,ctx.base,t.title,[
        'Closes #' + t.number, 'Execution: ' + claim.execution, 'Commit: ' + head,
        '## Requirements and acceptance criteria',(t.body ?? '').split(/\r?\n/).map(line => '    ' + line).join('\n'),
        '## Implementation','See the committed diff at ' + head,
        '## Test evidence','Agent report (see GitHub checks for independent results):',
        (t.reason ?? 'No local test report recorded').split(/\r?\n/).map(line => '    ' + line).join('\n'),
        '## Limitations, security and migrations','Independent review pending.'
      ].join('\n\n'))
      if (pr.state !== 'OPEN' || pr.headRefOid !== head) throw new Error('PR no longer matches the published head')
      await set('claim.' + t.number, await gh.renew(claim,ttl,pr.number))
      return {number:pr.number,url:pr.url,head}
    },
    async inspect(c,t) {
      const ctx = await context(c)
      const claim = await owned(t)
      if (!t.pr || (await gh.findPr(claim.branch,ctx.base))?.number !== t.pr) throw new Error('PR identity changed')
      const pr = await gh.checks(t.pr)
      if (pr.state === 'CLOSED') throw new Error('PR closed without merging')
      const checks = pr.statusCheckRollup
      const failed = checks.some(x => ['FAILURE','CANCELLED','ERROR','TIMED_OUT','ACTION_REQUIRED'].includes(x.conclusion || x.state || ''))
      const passed = checksPassed(pr,ctx.policy.requiredChecks)
      if (passed && !failed && pr.state==='OPEN' && pr.isDraft && t.approvedHead===pr.headRefOid)
        await gh.readyForReview(claim,ctx.base,pr.headRefOid,ctx.policy.requiredChecks)
      const missing = ctx.policy.requiredChecks.filter(name => !checks.some(x => (x.name ?? x.context) === name))
      const summary = checks.map(x => (x.name ?? x.context ?? 'Check') + ' ' + (x.conclusion || x.state || x.status || 'unknown'))
      if (!ctx.policy.requiredChecks.length) summary.push('No required check names configured for this run. Manual merge required.')
      if (missing.length) summary.push('Missing required checks: ' + missing.join(', '))
      const detail = summary.join(' · ').slice(0,2000)
      await set('ci.' + t.number,{head:pr.headRefOid,detail})
      return {head:pr.headRefOid,merged:pr.state === 'MERGED',checks:failed ? 'failed' : passed ? 'passed' : 'pending',detail}
    },
    async merge(c,t,head) {
      const ctx = await context(c)
      const guarded = ctx.policy.guardedQueue
      if ((c.assisted !== false && !ctx.supervised) || !guarded || !t.pr) throw new Error('Manual GitHub merge required')
      const pr = t.pr
      const claim = await owned(t)
      const verify = async () => {
        await gh.verify(claim)
        const linked = await gh.findPr(claim.branch,ctx.base)
        if (claim.pr!==pr || linked?.number!==pr || linked.headRefOid!==head) throw new Error('Claimed PR or approved head changed')
        const base = await githubRead<{sha:string}>(repository,'commits/' + encodeURIComponent(ctx.base))
        const current = await readConfig(repository,base.sha)
        if (!isDeepStrictEqual(current,ctx.policy)) throw new Error('Repository policy changed since run start')
        await verifyDesignation(repository,t.number,t,current.readyLabel)
      }
      return mergeEligible(repository,pr,head,verify,{
        mode:'queue',base:ctx.base,...guarded,sensitivePaths:ctx.policy.sensitivePaths,
        reserveIntent:intent=>gh.reserveMergeIntent(claim,intent)
      })
    }
  })
  return {
    async start(options: {autonomous?: boolean; supervised?: boolean; maxConcurrency?: number} = {}) {
      const localCap = options.maxConcurrency ?? 3
      if (!Number.isInteger(localCap) || localCap<1 || localCap>30) throw new Error('Local concurrency must be 1–30')
      const previous = await controller.get()
      const info = await gh.inspect()
      const base = info.repo.defaultBranchRef?.name
      if (!base || !['ADMIN','WRITE','MAINTAIN'].includes(info.repo.viewerPermission) || info.repo.isArchived) throw new Error('Writable GitHub project required')
      const {sha} = await githubRead<{sha:string}>(repository,'commits/' + encodeURIComponent(base))
      const policy = await readConfig(repository,sha)
      if (options.autonomous===true && !policy.guardedQueue) throw new Error('Autonomous merge requires guardedQueue in the trusted repository configuration')
      if (previous && previous.status !== 'complete') {
        if (previous.status !== 'paused') throw new Error('An existing run needs attention')
        const ctx = await context(previous.config)
        if (ctx.base !== base || !isDeepStrictEqual(ctx.policy,policy) || ctx.viewer !== info.viewer ||
            previous.config.assisted !== (options.autonomous !== true) ||
            Boolean(ctx.supervised) !== (options.supervised === true && !!policy.guardedQueue) ||
            (previous.config.concurrency ?? 1) > Math.min(localCap,policy.maxConcurrency)) {
          throw new Error('Paused run requires its original identity, policy, mode and sufficient concurrency')
        }
        await controller.resume()
        return
      }
      let installation = await get<string>('installation')
      if (!installation) { installation = randomUUID(); await set('installation',installation) }
      const id = randomUUID()
      await gh.initializeCoordination()
      await set('context',{runId:id,installation,viewer:info.viewer,supervised:options.supervised === true && !!policy.guardedQueue,base,sha,policy})
      const run: PipelineRun = {config:{id,repository,projectId,base,sensitivePaths:policy.sensitivePaths,agent:policy.agent,
        concurrency:Math.min(policy.maxConcurrency,localCap),maxRemediations:policy.maxRemediations,assisted:options.autonomous!==true},
        status:'running',tasks:previous?.tasks ?? []}
      await set('run',run)
      await set('intake.clock',nextScan(0,null,false))
    },
    async pause() { await controller.pause() },
    async action(number: number, action: TaskAction, expectedHead?: string) {
      const run = await controller.get()
      const task = run?.tasks.find(t => t.number === number)
      const ctx = await get<Context>('context')
      if (!task || !actions(task,ctx?.supervised).includes(action)) throw new Error('Task action unavailable')
      if (run && task.pending === 'cleanup' && action === 'retry') {
        try {
          await cleanup(run.config,task)
          await release(run.config,task)
        } catch (error) {
          task.reason = String(error)
          await set('run',run)
          throw error
        }
        delete task.pending
        delete task.reason
        task.phase = 'complete'
        task.activity.unshift('Verified all owned worktrees removed and the claim released')
        run.status = run.tasks.every(t => ['complete','cancelled'].includes(t.phase)) ? 'complete' : 'running'
        await set('run',run)
        return
      }
      if (action === 'approve') {
        if (!expectedHead || expectedHead !== task.head) throw new Error('Review the current PR commit before approving')
        await owned(task)
        await controller.action(number,'approve')
      } else if (action === 'queue') await controller.action(number,'resume')
      else if (action === 'retry' || action === 'cancel' || action === 'pause') await controller.action(number,action)
    },
    async stop() {
      if (!await controller.get()) return
      const run = await controller.pause()
      const failures: string[] = []
      for (const t of run.tasks) {
        const workspaces = new Set([t.workspace,...(t.reviewWorkspaces ?? []).map(w => w.workspace)])
        for (const workspaceId of workspaces) {
          if (!workspaceId) continue
          try {
            const live = await orca.host.call('agents.list',{workspaceId})
            for (const a of live.agents) {
              if (a.terminalId && t.terminals.includes(a.terminalId) && a.state !== 'done') {
                await orca.host.call('terminal.close',{terminalId:a.terminalId})
              }
            }
          } catch { failures.push(workspaceId) }
        }
      }
      if (failures.length) throw new Error('Scheduler paused. Inspect agent sessions in ' + failures.length + ' workspaces.')
    },
    async tick() {
      const run = await controller.get()
      if (run && run.status !== 'paused') {
        const clock = await get<IntakeClock>('intake.clock')
        if (!clock || Date.now() >= clock.next) {
          let failed = true
          try {
            const ctx = await context(run.config)
            const repo = JSON.parse(await command('gh',['api','--hostname','github.com','repos/' + repository]))
            if (repo.archived || repo.default_branch !== ctx.base) throw new Error('Default branch changed or repository archived')
            const base = await githubRead<{sha:string}>(repository,'commits/' + encodeURIComponent(ctx.base))
            const current = await readConfig(repository,base.sha)
            if (!isDeepStrictEqual(current,ctx.policy)) throw new Error('Repository policy changed')
            const candidates = await gh.readyIssues(current.readyLabel)
            failed = await ingest(run,candidates,t => verifyDesignation(repository,t.number,t,current.readyLabel),async n => {
              const i = await githubRead<{state:string;state_reason:string;pull_request?:unknown}>(repository,'issues/' + n)
              return !i.pull_request && i.state === 'closed' && i.state_reason === 'completed'
            })
          } catch { orca.log('Issue intake deferred. Check repository access, policy and API availability.') }
          await set('intake.clock',nextScan(Date.now(),clock,failed))
          await set('run',run)
        }
      }
      if (run && run.status !== 'paused') {
        for (const t of run.tasks.filter(t => t.pending === 'pull' && t.authoredHead && t.workspace)) {
          const marker = 'reconciled.publish.' + run.config.id + '.' + t.number + '.' + t.authoredHead
          const ctx = await context(run.config)
          const claim = await owned(t)
          // Reconcile by exact ref and PR. A normal push of the same verified object
          // is idempotent, and refuses to replace a newer divergent commit.
          const match = await command('git',['ls-remote','--heads','https://github.com/' + repository + '.git','refs/heads/' + claim.branch])
          if (match && match.split(/\s+/)[0] !== t.authoredHead) continue
          const pr = await gh.findPr(claim.branch,ctx.base)
          if (pr && (pr.headRefOid !== t.authoredHead || pr.state !== 'OPEN')) continue
          if (pr && match && (!t.pr || t.pr === pr.number)) {
            await set('claim.' + t.number,await gh.renew(claim,ttl,pr.number))
            Object.assign(t,{pr:pr.number,url:pr.url,head:pr.headRefOid,phase:'review'})
            delete t.pending
            delete t.reason
            delete t.approvedHead
            t.activity.unshift('Recovered existing pull request at the committed implementation revision')
            run.status = 'running'
            await set('run',run)
            continue
          }
          if (await get<boolean>(marker)) continue
          try { await verifyDesignation(repository,t.number,t,ctx.policy.readyLabel) } catch { continue }
          await set(marker,true)
          t.phase = 'pull'
          delete t.pending
          delete t.reason
          t.activity.unshift('Reconciled remote branch and pull request before resuming publication')
          run.status = 'running'
          await set('run',run)
        }
        for (const t of run.tasks.filter(t => t.pending === 'queued' && !t.workspace)) {
          const ctx = await context(run.config)
          const claim = await owned(t)
          const {workspaces,truncated} = await orca.host.call('workspace.list',{})
          const candidates = workspaces.filter(w => w.projectId === projectId && w.kind === 'worktree' &&
            w.hostId === 'local' && w.branch?.split('/').pop() === claim.branch)
          if (truncated || candidates.length !== 1) continue
          const ws = candidates[0]
          const localBranch = await command('git',['branch','--show-current'],ws.path)
          if (localBranch !== ws.branch?.replace(/^refs\/heads\//,'') ||
              await command('git',['rev-parse','HEAD'],ws.path) !== ctx.sha ||
              await command('git',['status','--porcelain'],ws.path) ||
              (await orca.host.call('agents.list',{workspaceId:ws.id})).agents.length) continue
          Object.assign(t,{workspace:ws.id,localBranch,baseSha:ctx.sha,phase:'implement'})
          delete t.pending
          delete t.reason
          t.activity.unshift('Recovered verified clean worktree before agent launch')
          run.status = 'running'
          await set('run',run)
        }
      }
      if (run?.status !== 'running') return
      if (freemem() >= 512 * 1024 * 1024) await controller.tick()
      else for (const t of run.tasks) {
        if (!['queued','blocked','cancelled','complete'].includes(t.phase)) await heartbeat(run.config,t)
      }
    },
    async tasks(): Promise<DashboardTask[]> {
      const run = await controller.get()
      const ctx = await get<Context>('context')
      return Promise.all((run?.tasks ?? []).map(async t => {
        const ci = t.pr ? await get<{head:string;detail:string}>('ci.' + t.number) : null
        return {id:String(t.number),issue:'#' + t.number,title:t.title,stage:stages[t.phase],
        state:t.paused ? 'Paused' : t.phase,agent:run!.config.agent,...(t.workspace ? {workspace:t.workspace} : {}),...(t.pr && t.url ? {pr:t.url} : {}),dependencies:t.dependsOn.map(n => '#' + n),
        validation:[t.reason,ci && ci.head === t.head ? ci.detail : null,t.approvedHead ? 'Review recorded for ' + t.approvedHead : null].filter(Boolean).join(' · ') || 'Awaiting evidence',
        retries:t.attempts,activity:t.activity,actions:actions(t,ctx?.supervised),...(t.head ? {head:t.head} : {})}
      }))
    }
  }
}
