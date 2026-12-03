import type { OrcaWorkerApi, JsonValue } from 'orca/worker'
import { randomUUID } from 'node:crypto'
import { freemem } from 'node:os'
import { GitHub, type Claim } from './github'
import { createExecution } from './execution'
import { PipelineController, type PipelineRun, type PipelineTask, type PipelineConfig } from './pipeline'
import { dependencies, githubRead, command, verifyDesignation } from './policy'
import { readConfig } from './config'
import type { DashboardTask, TaskStage } from './protocol'

type RunPolicy = Awaited<ReturnType<typeof readConfig>>
type Context = { runId: string; installation: string; viewer: string; base: string; sha: string; policy: RunPolicy }
const stages: Record<PipelineTask['phase'],TaskStage> = {
  queued:'queue', implement:'active', working:'active', pull:'active', review:'review', reviewing:'review',
  checks:'ci', approval:'merge', merge:'merge', remediate:'active', cleanup:'active', complete:'complete',
  blocked:'blocked', cancelled:'blocked'
}
const ttl = 20 * 60_000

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
        : await gh.acquire(t.number,{ execution:id, installation:ctx.installation, developer:ctx.viewer, branch:t.branch! },ttl)
      await set(key,claim)
    } else {
      claim = await gh.verify(claim)
      if (Date.now() + ttl / 2 >= claim.expiresAt || (t.pr && claim.pr !== t.pr)) await set(key,await gh.renew(claim,ttl,t.pr))
    }
  }
  const controller = new PipelineController({
    load: () => get<PipelineRun>('run'), save: run => set('run',run)
  }, {
    ...execution,
    async publish(c,t) {
      await verifyDesignation(repository,t.number,t,(await context(c)).policy.readyLabel)
      await owned(t)
      return execution.publish!(c,t)
    },
    async cleanup(c,t) {
      const claim = await owned(t)
      const status = await gh.findPr(claim.branch,(await context(c)).base)
      if (!status || status.number !== t.pr || status.state !== 'MERGED' || status.headRefOid !== t.head)
        throw new Error('Merged execution identity is unconfirmed')
      await execution.cleanup(c,t)

    }
  }, {
    claim:heartbeat,
    async release(_c,t) { await gh.release(await owned(t)) },
    async pull(c,t) {
      const ctx = await context(c)
      const claim = await owned(t)
      await verifyDesignation(repository,t.number,t,ctx.policy.readyLabel)
      const remote = await githubRead<{object:{sha:string}}>(repository,'git/ref/heads/' + claim.branch)
      const head = remote.object.sha
      const pr = await gh.createPr(claim,ctx.base,t.title,[
        'Closes #' + t.number, 'Execution: ' + claim.execution, 'Commit: ' + head,
        '## Requirements and acceptance criteria',t.body ?? '', '## Implementation','See the committed diff at ' + head,
        '## Test evidence','See GitHub checks for this exact commit. Local test results have not been independently verified.',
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
      const passed = ctx.policy.requiredChecks.length > 0 && ctx.policy.requiredChecks.every(name =>
        checks.some(x => (x.name ?? x.context) === name)) && checks.length > 0 &&
        checks.every(x => x.conclusion === 'SUCCESS' || x.state === 'SUCCESS')
      return {head:pr.headRefOid,merged:pr.state === 'MERGED',checks:failed ? 'failed' : passed ? 'passed' : 'pending'}
    },
    async merge() { throw new Error('Manual GitHub merge required') }
  })
  return {
    async start() {
      const previous = await controller.get()
      if (previous && previous.status !== 'complete') {
        if (previous.status !== 'paused') throw new Error('An existing run needs attention')
        await controller.resume()
        return
      }
      const info = await gh.inspect()
      const base = info.repo.defaultBranchRef?.name
      if (!base || !['ADMIN','WRITE','MAINTAIN'].includes(info.repo.viewerPermission) || info.repo.isArchived) throw new Error('Writable GitHub project required')
      const {sha} = await githubRead<{sha:string}>(repository,'commits/' + encodeURIComponent(base))
      const policy = await readConfig(repository,sha)
      const candidates = await gh.readyIssues(policy.readyLabel)
      if (!candidates.length) throw new Error('No ready issues')
      const issues = []
      for (const t of candidates) {
        await verifyDesignation(repository,t.number,t,policy.readyLabel)
        const deps = []
        for (const dep of dependencies(t.body)) {
          const issue = await githubRead<{state:string; state_reason:string}>(repository,'issues/' + dep)
          if (!(issue.state === 'closed' && issue.state_reason === 'completed')) deps.push(dep)
        }
        issues.push({...t,dependsOn:deps})
      }
      let installation = await get<string>('installation')
      if (!installation) { installation = randomUUID(); await set('installation',installation) }
      const id = randomUUID()
      await gh.initializeCoordination()
      await set('context',{runId:id,installation,viewer:info.viewer,base,sha,policy})
      await controller.start({id,repository,projectId,base,sensitivePaths:policy.sensitivePaths,agent:policy.agent, concurrency:policy.maxConcurrency,maxRemediations:policy.maxRemediations,assisted:true},issues)
    },
    async pause() { await controller.pause() },
    async stop() {
      if (!await controller.get()) return
      const run = await controller.pause()
      for (const t of run.tasks) {
        if (!t.workspace) continue
        const live = await orca.host.call('agents.list',{workspaceId:t.workspace})
        for (const terminalId of t.terminals) {
        if (live.agents.some(a => a.terminalId === terminalId && a.state !== 'done')) await orca.host.call('terminal.close',{terminalId})
        }
      }
    },
    async tick() {
      const run = await controller.get()
      if (run?.status !== 'running') return
      for (const t of run.tasks) {
        if (!['queued','blocked','cancelled','complete'].includes(t.phase)) await heartbeat(run.config,t)
      }
      if (freemem() >= 512 * 1024 * 1024) await controller.tick()
    },
    async tasks(): Promise<DashboardTask[]> {
      const run = await controller.get()
      return (run?.tasks ?? []).map(t => ({id:String(t.number),issue:'#' + t.number,title:t.title,stage:stages[t.phase],
        state:t.phase,agent:run!.config.agent,...(t.workspace ? {workspace:t.workspace} : {}),...(t.url ? {pr:t.url} : {}),dependencies:t.dependsOn.map(n => '#' + n),
        validation:t.reason ?? (t.approvedHead ? 'Review recorded for ' + t.approvedHead : 'Awaiting evidence'),
        retries:t.attempts,activity:t.activity,actions:[]}))
    }
  }
}
