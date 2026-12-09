import { latestTime, sourceTime } from './activity-time'
import { stageDue, stageSample, taskProgress, type StageAttempt, type StageSample } from './shared-stage'
import { checkPublication, readPublishedHead } from './publication'
import { inspectMergedRef, mergedCleanupQueue, publicationCreated } from './merged-cleanup'
import { readAuthority, validateAuthority, type AuthorityPin } from './authority'
import { workflowState } from './workflow'
import { ciEvidence, pollWithCI } from './ci'
import { reconcileWorkflowLabels, labelPlan } from './labels'
import type { OrcaWorkerApi, JsonValue } from 'orca/worker'
import { randomUUID } from 'node:crypto'
import { freemem } from 'node:os'
import { metadata, provider, requireClaimPaths } from './metadata'
import { GitHub, MergeReservationContention, ScopeContention, acquisitionExcluded, checksPassed, type AcquisitionAttempt, type Claim, type GhRunner } from './github'
import { createExecution } from './execution'
import { RetryableRead, safeRead, checkMergeConflict, hasOperatorApproval, issueBranch, worktreeName, PipelineController, type PipelineRun, type PipelineTask, type PipelineConfig } from './pipeline'
import { dependencies, githubRead, command, verifyDesignation } from './policy'
import { readConfig } from './config'
import { ingest, nextScan, type IntakeClock } from './intake'
import { mergeEligible } from './merge'
import { isDeepStrictEqual } from 'node:util'
import type { DashboardTask, TaskAction, TaskStage } from './protocol'

type RunPolicy = Awaited<ReturnType<typeof readConfig>>
type Context = AuthorityPin & { runId: string; installation: string; viewer: string; supervised?: boolean; base: string; sha: string; policy: RunPolicy }
const stages: Record<PipelineTask['phase'],TaskStage> = {
  queued:'queue', implement:'active', working:'active', pull:'active', review:'review', reviewing:'review',
  checks:'ci', approval:'merge', merge:'merge', remediate:'active', cleanup:'active', complete:'complete',
  blocked:'blocked', cancelled:'blocked'
}
const ttl = 20 * 60_000
export function stopTargets(t:PipelineTask, workspace:string, agents:{terminalId:string|null;state:string}[]) {
  const reviews = t.reviewWorkspaces ?? []
  const owned = new Set(t.terminals.filter(id => {
    const native = t.nativeLaunches?.find(l => l.terminal === id)
    if (native) return native.workspace === workspace && !native.closed
    const review = reviews.find(r => r.terminal === id)
    return (review?.workspace ?? t.workspace) === workspace
  }))
  const targets = [...new Set(agents.flatMap(a => a.terminalId && owned.has(a.terminalId) && a.state !== 'done' ? [a.terminalId] : []))]
  const launch = t.nativeLaunches?.find(l => l.assignment === t.assignment?.id && l.workspace === workspace)
  if (launch && !launch.closed && t.terminals.includes(launch.terminal) && !agents.some(a => a.terminalId === launch.terminal) &&
      !t.completedTerminals?.some(e => e.id === launch.terminal)) targets.push(launch.terminal)
  return targets
}
export function verifyApprovalTarget(task: PipelineTask, claim: Claim, requestedHead: string | undefined,
  pr: Awaited<ReturnType<GitHub['findPr']>>) {
  if (!requestedHead || !/^[a-f0-9]{40}$/.test(requestedHead) || task.head !== requestedHead ||
      task.approvedHead !== requestedHead || !pr || pr.number !== claim.pr || pr.number !== task.pr ||
      pr.headRefOid !== requestedHead || pr.state !== 'OPEN' || pr.isDraft !== false)
    throw new Error('Review the current open PR and commit before approving')
}
export function publicationRecovery(expectedHead: string, recordedPr: number | undefined, remoteHead: string | undefined,
  found: {number:number;state:string;headRefOid:string} | null, priorHead?: string) {
  if (priorHead && remoteHead === priorHead && priorHead !== expectedHead) {
    if (!found && !recordedPr) return 'retry'
    if (found?.number === recordedPr && found?.state === 'OPEN' && found.headRefOid === priorHead) return 'retry'
    return 'hold'
  }
  if ((remoteHead && remoteHead !== expectedHead) || (recordedPr && found?.number !== recordedPr)) return 'hold'
  if (!found) return 'retry'
  return found.state === 'OPEN' && found.headRefOid === expectedHead && remoteHead === expectedHead ? 'adopt' : 'hold'
}
function supervisedRun(run:PipelineRun|null,ctx:Context|null) {
  return run?.status==='running' && run.config.assisted===true && ctx?.runId===run.config.id &&
    ctx.supervised===true && !!ctx.policy.guardedQueue
}
function actions(t: PipelineTask, supervised=false): TaskAction[] {
  if (t.pending === 'cleanup' && t.phase === 'blocked') return ['retry']
  if (t.pending === 'review' && t.phase === 'blocked' && !t.reviewIntent?.launching) return ['retry']
  if (t.pending) return []
  if (t.phase === 'blocked') return t.retryPhase ? ['retry'] : []
  if (t.paused) return ['queue']
  if (supervised && t.phase==='approval' && !t.submittedHead && t.risk!=='high' && t.pr && t.head && t.head===t.approvedHead)
    return ['approve','pause']
  if (t.phase === 'queued') return ['cancel','pause']
  if (['complete','cancelled'].includes(t.phase)) return []
  return ['pause']
}

export async function externalCompletion(repository:string, issue:number, claim:Claim, base:string,
  readIssue:()=>Promise<{number:number;state:string;state_reason:string;pull_request?:unknown}>,
  readPr:()=>ReturnType<GitHub['findPr']>) {
  if (claim.state !== 'released' || claim.repository !== repository.toLowerCase() || claim.issue !== issue || !claim.pr || !claim.branch || !base) return
  const row = await readIssue()
  if (row.number !== issue || row.pull_request || row.state !== 'closed' || row.state_reason !== 'completed') return
  // findPr binds the released claim branch to this repository and the run's base.
  const pr = await readPr()
  if (pr?.number !== claim.pr || pr.state !== 'MERGED' || !/^[a-f0-9]{40}$/.test(pr.headRefOid)) throw new Error('Closed issue has no confirmed merged PR for its released claim')
  return {completedPr:pr.number,url:'https://github.com/' + repository + '/pull/' + pr.number}
}

class ClaimRenewalHeld extends Error {}
const authorityReads = {readAuthority,verifyDesignation}
export function engineFor(orca: OrcaWorkerApi, projectId: string, repository: string, checkpoint:()=>void = () => {},
  {readAuthority,verifyDesignation,availableMemory=freemem}: typeof authorityReads & {availableMemory?:()=>number} = authorityReads,
  githubCommand:GhRunner = args => command('gh',args)) {
  const prefix = 'engine.v1.' + projectId + '.' + repository.toLowerCase().replace('/','.')
  const get = async <T>(key: string) => (await orca.storage.get(prefix + '.' + key)) as unknown as T | null
  const set = (key: string, value: unknown) => orca.storage.set(prefix + '.' + key, JSON.parse(JSON.stringify(value)) as JsonValue)
  const runGh = (args:string[]) => { checkpoint(); return githubCommand(args) }
  const gh = new GitHub(repository, runGh)
  const execution = createExecution(orca,undefined,undefined,checkpoint)
  const branchCleanup=mergedCleanupQueue({get,set},repository,runGh,issue=>gh.readClaim(issue),async()=>{
    const list=await orca.host.call('project.list')
    const project=list.projects.find(p=>p.id===projectId && p.kind==='git' && p.hostId==='local')
    if (!project) throw new Error('Owned cleanup project unavailable')
    return project.path
  },checkpoint,message=>orca.log(message))
  async function context(config: PipelineConfig) {
    const ctx = await get<Context>('context')
    if (!ctx || ctx.runId !== config.id || ctx.policy?.branchPrefix !== config.branchPrefix) throw new Error('Run metadata requires recovery')
    return ctx
  }
  function matchesTask(claim:Claim|null, t:PipelineTask, ctx:Context): claim is Claim {
    return !!claim && claim.issue === t.number && claim.repository === repository.toLowerCase() &&
      claim.execution === ctx.runId + '-' + t.number && claim.branch === t.branch &&
      claim.installation === ctx.installation && claim.developer === ctx.viewer
  }
  async function owned(t: PipelineTask, ctx:Context) {
    const claim = await get<Claim>('claim.' + t.number)
    if (!matchesTask(claim,t,ctx)) throw new Error('Local task claim identity changed')
    return gh.verify(claim)
  }
  // The controller passes the same task object from its heartbeat into its next observation.
  // Consume that proof once. Every action and subsequent heartbeat verifies ownership afresh.
  const heartbeatClaims=new WeakMap<PipelineTask,Claim>()
  async function observationClaim(t:PipelineTask,ctx:Context) {
    const claim=heartbeatClaims.get(t)
    heartbeatClaims.delete(t)
    return claim && matchesTask(claim,t,ctx) ? claim : owned(t,ctx)
  }
  async function authorized(c:PipelineConfig, live?:Awaited<ReturnType<typeof readAuthority>>, mergedCleanup = false) {
    const ctx = await context(c)
    const verified = await validateAuthority(repository,ctx,live ?? await readAuthority(repository),async () => {
      const run = await get<PipelineRun>('run')
      if (!run || run.config.id !== c.id) return false
      for (const t of run.tasks) {
        const local = await get<Claim>('claim.' + t.number)
        if (!local || local.execution !== c.id + '-' + t.number || local.installation !== ctx.installation ||
            local.developer !== ctx.viewer || local.branch !== t.branch || local.repository !== repository.toLowerCase()) continue
        const remote = await gh.readClaim(t.number)
        if (remote?.generation === local.generation && remote.issue === t.number && remote.execution === local.execution &&
            remote.repository === local.repository && remote.developer === local.developer &&
            remote.installation === local.installation && remote.branch === local.branch) return true
      }
      return false
    },readConfig,mergedCleanup)
    if (!isDeepStrictEqual(verified,ctx)) await set('context',verified)
    return {...ctx,...verified}
  }
  async function renew(c:PipelineConfig,t:PipelineTask,ctx:Context,claim:Claim,pr=t.pr,sample?:StageSample) {
    let merged = false
    // A merged PR can close the issue while the scheduler is still waiting to observe the merge.
    if (ctx.policy.issueOwnership && ['checks','approval','merge','cleanup'].includes(t.phase) &&
        (!t.pending || t.pending === 'cleanup') && pr === t.pr && t.pr && t.pr === claim.pr &&
        t.head && /^[a-f0-9]{40}$/.test(t.head) && t.head === t.approvedHead) {
      const linked = await safeRead('Verify merged PR',() => gh.findPr(claim.branch,ctx.base))
      merged = linked?.number === t.pr && linked.state === 'MERGED' && linked.headRefOid === t.head
    }
    const pin = await safeRead('Verify repository authority',() => authorized(c,undefined,merged))
    if (pin.policy.issueOwnership && !merged) {
      try { await safeRead('Verify issue ownership',() => verifyDesignation(repository,t.number,t,pin)) }
      catch (error) {
        if (error instanceof RetryableRead) throw error
        throw new ClaimRenewalHeld('Claim renewal held for issue #' + t.number + '. ' + String(error) +
          '. Restore the issue designation and assignment, or stop the prior execution and reconcile its claim for handoff.')
      }
    }
    return gh.renew(claim,ttl,pr,sample)
  }
  async function heartbeat(c: PipelineConfig, t: PipelineTask) {
    heartbeatClaims.delete(t)
    const ctx = await context(c)
    const id = c.id + '-' + t.number
    const key = 'claim.' + t.number
    const mark = 'acquire.pending.' + id
    let claim = await get<Claim>(key)
    if (claim?.execution === id) {
      if (!matchesTask(claim,t,ctx)) throw new Error('Local task claim identity changed')
      claim = await safeRead('Verify claim',() => gh.verify(claim!))
      if (claim.maxConcurrency !== undefined || Date.now() + ttl / 2 >= claim.expiresAt || (t.pr && claim.pr !== t.pr)) {
        const sample = stageSample(c,t)
        claim = await renew(c,t,ctx,claim,t.pr,sample)
        await set(key,claim)
        await set('progress.'+t.number,{execution:id,generation:claim.generation,time:Date.now(),sent:JSON.stringify(sample)})
      }
      heartbeatClaims.set(t,claim)
      return
    }
    await safeRead('Verify repository authority',() => authorized(c))
    const snapshot = await safeRead('Read claim',() => gh.claimSnapshot(t.number))
    const remote = snapshot.claim
    if (remote?.execution === id && remote.installation === ctx.installation && remote.developer === ctx.viewer && remote.branch === t.branch) {
      if (ctx.policy.issueOwnership) await safeRead('Verify ready designation',() => verifyDesignation(repository,t.number,t,ctx))
      claim = await safeRead('Reconcile own claim',() => gh.verify(remote))
      await set(key,claim)
      await set(mark,false)
      return
    }
    const pending = await get<boolean | AcquisitionAttempt>(mark)
    if (pending) {
      if (pending === true || !acquisitionExcluded(pending,snapshot.oid,remote,id))
        throw new RetryableRead('Reconcile acquisition','Prior request outcome unknown; waiting for matching ownership evidence')
      await set(mark,false)
    }
    if (remote?.state === 'active') throw new RetryableRead('Wait for ownership','Another execution owns this issue; expiry requires owner reconciliation',true)
    if (remote?.state === 'released' && remote.pr && t.phase === 'queued' && !t.workspace && !t.terminals.length && !t.pending) {
      const result = await safeRead('Verify external completion',() => externalCompletion(repository,t.number,remote,ctx.base,
        () => githubRead<{number:number;state:string;state_reason:string;pull_request?:unknown}>(repository,'issues/' + t.number),
        () => gh.findPr(remote.branch,ctx.base)))
      if (result) return result
    }
    await safeRead('Verify ready designation',() => verifyDesignation(repository,t.number,t,ctx))
    try {
      if (t.branch !== issueBranch(c,t)) throw new Error('Issue branch differs from the configured naming convention')
      const scope = ctx.policy.requireDisjointPaths ? {allowedPaths:metadata(t.body ?? '').allowedPaths} : undefined
      claim = await gh.acquire(t.number,{ execution:id, installation:ctx.installation, developer:ctx.viewer, branch:t.branch! },
        ttl,undefined,attempt => set(mark,attempt),scope)
    } catch (error) {
      const msg = error instanceof Error ? error.message : ''
      if (error instanceof ScopeContention || msg === 'Waiting for older client claim policy' || msg === 'Coordination head changed before acquisition' || msg === 'Claim held or recovery requires confirmed prior execution shutdown') {
        await set(mark,false)
        throw new RetryableRead('Acquire issue #' + t.number,msg,true)
      }
      if (/rate limit|HTTP 429/i.test(msg)) {
        throw new RetryableRead('Acquire claim','GitHub rate limit')
      }
      // An uncertain CAS may have committed. Only subsequent reads may recover it.
      if (/Claim write unconfirmed|connectivity|network|timeout|rate limit/i.test(msg)) throw new RetryableRead('Reconcile acquisition','Acquisition unconfirmed; checking for our exact claim')
      throw error
    }
    await set(key,claim)
    await set(mark,false)
  }
  async function reportStages(run:PipelineRun) {
    const ctx = await context(run.config)
    for (const task of run.tasks) {
      if (task.paused || ['complete','cancelled'].includes(task.phase)) continue
      const key = 'claim.' + task.number
      const claim = await get<Claim>(key)
      if (!matchesTask(claim,task,ctx) || claim.state!=='active') continue
      const stageKey = 'progress.' + task.number
      const prior = await get<StageAttempt>(stageKey)
      const sample = stageSample(run.config,task)
      const now = Date.now()
      if (!stageDue(claim,sample,prior,now)) continue
      const failures = prior?.generation===claim.generation && prior.execution===claim.execution ? prior.failures ?? 0 : 0
      const attempt = {execution:claim.execution,generation:claim.generation,time:now}
      // Store the attempt first so an ambiguous write also observes the reporting cooldown.
      const pending = {...attempt,failures:Math.min(5,failures+1)}
      await set(stageKey,pending)
      try {
        const renewed = await renew(run.config,task,ctx,claim,task.pr,sample)
        await set(key,renewed)
        await set(stageKey,{...attempt,sent:JSON.stringify(sample)})
      } catch (error) {
        if (error instanceof ClaimRenewalHeld) await set(stageKey,{...pending,hold:error.message})
        orca.log(error instanceof ClaimRenewalHeld ? error.message : 'Task stage report deferred for issue #'+task.number)
      }
    }
  }
  async function cleanupClaim(c:PipelineConfig,t:PipelineTask) {
    const ctx = await context(c)
    const expected = await get<Claim>('claim.' + t.number)
    const remote = await gh.readClaim(t.number)
    if (!matchesTask(expected,t,ctx) || !matchesTask(remote,t,ctx) || remote.generation !== expected.generation || remote.pr !== t.pr)
      throw new Error('Cleanup claim identity changed')
    return remote
  }
  function fullyRemoved(t:PipelineTask) {
    return [t.workspace,...(t.reviewWorkspaces ?? []).map(r => r.workspace)].every(id => id && t.cleanupJournal?.[id]?.confirmed)
  }
  async function cleanup(c:PipelineConfig,t:PipelineTask) {
    const pin=await authorized(c,undefined,true)
    const claim = await cleanupClaim(c,t)
    const status = await gh.findPr(claim.branch,(await context(c)).base)
    if (!status || status.number !== t.pr || status.state !== 'MERGED' || status.headRefOid !== t.approvedHead || t.head !== t.approvedHead)
      throw new Error('Merged execution identity is unconfirmed')
    const key = 'cleanup.' + c.id + '.' + t.number
    t.cleanupJournal = await get<PipelineTask['cleanupJournal']>(key) ?? t.cleanupJournal
    if (claim.state === 'released' && !fullyRemoved(t)) throw new Error('Claim released before verified cleanup')
    await execution.cleanup(c,t,async () => {
      const latest = await cleanupClaim(c,t)
      if (latest.state === 'released' && !fullyRemoved(t)) throw new Error('Claim released before verified cleanup')
      await set(key,t.cleanupJournal)
    },async () => {
      await gh.verify(claim)
      if (t.workspace && t.createdBranches?.[t.workspace]) {
        if (!t.pr || !t.approvedHead || !pin.repositoryId || !pin.viewerId) throw new Error('Missing merged branch identity')
        const current=await inspectMergedRef({repository,repositoryId:pin.repositoryId,viewerId:pin.viewerId,pr:t.pr,
          head:t.approvedHead,base:pin.base,branch:claim.branch},claim.branch,runGh)
        if (current!==null && current!==t.approvedHead) throw new Error('Published branch advanced after merge')
      }
    })
    await branchCleanup.enqueue(c,t,claim,pin)
    await branchCleanup.retry()
  }
  async function release(c:PipelineConfig,t:PipelineTask) {
    await authorized(c,undefined,true)
    if (!fullyRemoved(t)) throw new Error('Every owned worktree must be confirmed removed before release')
    const claim = await cleanupClaim(c,t)
    if (claim.state !== 'released') await gh.release(claim)
  }
  const controller = new PipelineController({
    load: () => get<PipelineRun>('run'), save: run => set('run',run)
  }, {
    ...execution,
    async poll(t,role) {
      if(role!=='reviewer' || !t.pr || !t.head) return safeRead('Read agent status',() => execution.poll(t,role))
      const prNumber=t.pr, head=t.head
      return pollWithCI(()=>safeRead('Read agent status',()=>execution.poll(t,role)),async()=>{
        const key='ci.review.'+t.number
        const last=await get<{head:string;pr?:number;next:number;failures?:number}>(key)
        const same=last?.head===head && (last.pr===undefined || last.pr===prNumber)
        if(same && last.next>Date.now()) return
        const observation={head,pr:prNumber,next:Date.now()+60_000}
        await set(key,observation)
        try {
          const ctx=await get<Context>('context')
          if (!ctx) return
          const claim=await observationClaim(t,ctx)
          if(claim.pr!==prNumber || (await gh.findPr(claim.branch,ctx.base))?.number!==prNumber) return
          const pr=await gh.checks(prNumber)
          if(pr.number!==prNumber || pr.headRefOid!==head || pr.state!=='OPEN') return
          const evidence=await ciEvidence(repository,pr,head,ctx.policy.requiredChecks)
          await set('ci.'+t.number,{head,detail:evidence.detail})
        } catch {
          const failures=Math.min(4,(same ? last.failures ?? 0 : 0)+1)
          await set(key,{...observation,failures,next:Date.now()+60_000*2**failures})
        }
      })
    },
    async create(c,t) {
      const ctx = await authorized(c)
      await verifyDesignation(repository,t.number,t,ctx)
      await owned(t,ctx)
      return execution.create(c,t)
    },
    async launch(c,t,role,checkpoint) {
      const ctx = await authorized(c)
      await verifyDesignation(repository,t.number,t,ctx)
      await owned(t,ctx)
      return execution.launch(c,t,role,checkpoint)
    },
    async publish(c,t) {
      return execution.publish!(c,t,async () => {
        const ctx = await authorized(c)
        await verifyDesignation(repository,t.number,t,ctx)
        const claim = await owned(t,ctx)
        await checkPublication(claim,t.baseSha ?? '',t.pr ? t.head : undefined,t.authoredHead ?? '',() => gh.verify(claim),runGh,
          {id:ctx.runId,title:t.title,branchPrefix:ctx.policy.branchPrefix},()=>publicationCreated({get,set},claim,ctx))
      })
    },
    cleanup
  }, {
    claim:heartbeat,
    release,
    async pull(c,t) {
      const ctx = await authorized(c)
      const claim = await owned(t,ctx)
      await verifyDesignation(repository,t.number,t,ctx)
      const head = await readPublishedHead(claim,t.authoredHead)
      const pr = await gh.createPr(claim,ctx.base,t.title,[
        'Closes #' + t.number, 'Execution: ' + claim.execution, 'Commit: ' + head,
        '## Requirements and acceptance criteria',(t.body ?? '').split(/\r?\n/).map(line => '    ' + line).join('\n'),
        '## Implementation','See the committed diff at ' + head,
        '## Test evidence','Agent report (see GitHub checks for independent results):',
        (t.reason ?? 'No local test report recorded').split(/\r?\n/).map(line => '    ' + line).join('\n'),
        '## Limitations, security and migrations','Independent review pending.'
      ].join('\n\n'))
      if (pr.state !== 'OPEN' || pr.headRefOid !== head) throw new Error('PR no longer matches the published head')
      await set('claim.' + t.number, await renew(c,t,ctx,claim,pr.number))
      return {number:pr.number,url:pr.url,head}
    },
    async inspect(c,t) {
      const ctx = await context(c)
      const claim = await safeRead('Verify PR claim',() => observationClaim(t,ctx))
      if (!t.pr || (await safeRead('Read claimed PR',() => gh.findPr(claim.branch,ctx.base)))?.number !== t.pr) throw new Error('PR identity changed')
      const planning = (c.assisted===false || (ctx.supervised===true && hasOperatorApproval(c,t))) &&
        t.phase!=='cleanup' && !t.submittedHead && !!t.head && t.head===t.approvedHead
      const previous = t.admission?.head===t.head ? t.admission : undefined
      const pr = await safeRead('Read PR checks',() => gh.checks(t.pr!,planning && !previous))
      if(pr.number!==t.pr) throw new Error('PR check identity changed')
      checkMergeConflict(pr.state,pr.mergeStateStatus)
      if (pr.state === 'CLOSED') throw new Error('PR closed without merging')
      if(t.head!==pr.headRefOid) return {head:pr.headRefOid,merged:pr.state==='MERGED',checks:'pending'}
      const {detail,failedChecks}=await ciEvidence(repository,pr,t.head,ctx.policy.requiredChecks)
      const failed = failedChecks.length > 0
      const passed = checksPassed(pr,ctx.policy.requiredChecks)
      if (passed && !failed && pr.state==='OPEN' && pr.isDraft && t.approvedHead===pr.headRefOid) {
        await verifyDesignation(repository,t.number,t,await authorized(c))
        await gh.readyForReview(claim,ctx.base,pr.headRefOid,ctx.policy.requiredChecks)
      }
      await set('ci.' + t.number,{head:pr.headRefOid,detail})
      // File hints only rank simultaneous candidates. The mutation boundary
      // verifies the actual paths, base, head and native queue independently.
      const paths=previous?.paths ?? (Array.isArray(pr.files) && pr.files.length===pr.changedFiles && pr.files.length<=100 &&
        pr.files.every(f=>typeof f?.path==='string' && f.path.length>0 && f.path.length<=4096) ? pr.files.map(f=>f.path) : undefined)
      return {head:pr.headRefOid,merged:pr.state === 'MERGED',checks:failed ? 'failed' : passed ? 'passed' : 'pending',detail,failedChecks,
        createdAt:Date.parse(pr.createdAt ?? ''), admission:planning ? {head:pr.headRefOid,ready:passed && !failed && pr.reviewDecision==='APPROVED' && !pr.isDraft,paths} : undefined}
    },
    async merge(c,t,head) {
      if ((metadata(t.body ?? '').risk ?? t.risk) === 'high') return 'waiting'
      const ctx = await context(c)
      const guarded = ctx.policy.guardedQueue
      const explicit=ctx.supervised===true && hasOperatorApproval(c,t)
      if ((!explicit && (c.assisted !== false || ctx.supervised)) || !guarded || !t.pr) throw new Error('Manual GitHub merge required')
      if (!ctx.repositoryId || !ctx.viewerId) throw new Error('Queue admission requires verified repository and viewer identities')
      const pr = t.pr
      const claim = await owned(t,ctx)
      const verify = async (baseOid?:string) => {
        const pin = await authorized(c)
        if (explicit) {
          const run=await get<PipelineRun>('run')
          const current=run?.tasks.find(row=>row.number===t.number)
          if (!supervisedRun(run,pin) || !current || current.paused || !hasOperatorApproval(c,current) ||
              current.operatorApproval?.generation!==claim.generation || current.head!==head || current.pr!==pr)
            throw new Error('Supervised approval no longer matches the owned PR')
        }
        if (baseOid && pin.verifiedPolicySha!==baseOid) return false
        await gh.verify(claim)
        const linked = await gh.findPr(claim.branch,ctx.base)
        if (claim.pr!==pr || linked?.number!==pr || linked.headRefOid!==head) throw new Error('Claimed PR or approved head changed')
        if (linked.state==='OPEN') verifyApprovalTarget(t,claim,head,linked)
        await verifyDesignation(repository,t.number,t,pin)
      }
      checkpoint()
      return mergeEligible(repository,pr,head,verify,{
        mode:'queue',base:ctx.base,...guarded,sensitivePaths:ctx.policy.sensitivePaths,
        identity:{repositoryId:ctx.repositoryId,viewerId:ctx.viewerId},
        dependencies:[...new Set([...t.dependsOn,...dependencies(t.body ?? '')])],
        reserveIntent:(intent,paths)=>gh.reserveMergeIntent(claim,intent,paths),
        confirmIntent:intent=>gh.confirmMergeIntent(claim,intent)
      },runGh).catch(error=>{
        if (error instanceof MergeReservationContention) return 'queueBusy' as const
        throw error
      })
    }
  },undefined,checkpoint)
  return {
    retryMergedCleanup:branchCleanup.retry,
    async start(options: {autonomous?: boolean; supervised?: boolean} = {}) {
      const previous = await controller.get()
      const live = await readAuthority(repository)
      const {base,sha} = live
      if (previous && previous.status !== 'complete') {
        if (previous.status !== 'paused') throw new Error('An existing run needs attention')
        const ctx = await authorized(previous.config,live)
        const policy = ctx.policy
        if (
            previous.config.assisted !== (options.autonomous !== true) ||
            Boolean(ctx.supervised) !== (options.supervised === true && !!policy.guardedQueue)) {
          throw new Error('Paused run requires its original identity, policy and mode')
        }
        await controller.resume()
        return
      }
      const policy = await readConfig(repository,sha)
      if (!policy.requiredChecks.length) throw new Error('Configure required CI check names on the default branch before starting.')
      if (options.autonomous===true && !policy.guardedQueue) throw new Error('Autonomous merge requires guardedQueue in the trusted repository configuration')
      let installation = await get<string>('installation')
      if (!installation) { installation = randomUUID(); await set('installation',installation) }
      const id = randomUUID()
      await gh.initializeCoordination()
      await set('context',{runId:id,installation,...live,supervised:options.supervised === true && !!policy.guardedQueue,policy})
      const run: PipelineRun = {config:{id,repository,projectId,base,sensitivePaths:policy.sensitivePaths,agent:policy.agent,
        roleAgents:policy.roleAgents,branchPrefix:policy.branchPrefix,
        maxRemediations:policy.maxRemediations,assisted:options.autonomous!==true},
        status:'running',tasks:previous?.tasks ?? []}
      await set('run',run)
      await set('intake.clock',nextScan(0,null,false))
    },
    async pause() { await controller.pause() },
    async action(number: number, action: TaskAction, expectedHead?: string) {
      const run = await controller.get()
      const task = run?.tasks.find(t => t.number === number)
      const supervised=action==='approve' && supervisedRun(run,await get<Context>('context'))
      if (!run || !task || !actions(task,supervised).includes(action)) throw new Error('Task action unavailable')
      if (action==='approve') {
        const pin=await authorized(run.config)
        if (!supervisedRun(run,pin)) throw new Error('Supervised queue approval is unavailable')
        const claim=await owned(task,pin)
        await verifyDesignation(repository,number,task,pin)
        verifyApprovalTarget(task,claim,expectedHead,await gh.findPr(claim.branch,pin.base))
        checkpoint()
        await controller.action(number,'approve',{runId:run.config.id,pr:task.pr!,head:expectedHead!,generation:claim.generation})
        return
      }
      if (run && task.pending === 'review' && action === 'retry') {
        const pin = await authorized(run.config)
        await owned(task,pin)
        if (pin.policy.issueOwnership) await verifyDesignation(repository,task.number,task,pin)
        await execution.recoverReview!(run.config,task)
        delete task.pending
        delete task.reason
        task.phase = 'review'
        task.activityAt=Date.now()
        task.activity.unshift('Verified the unlaunched review worktree at the assigned commit')
        run.status = 'running'
        await set('run',run)
        return
      }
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
        task.activityAt=Date.now()
        task.activity.unshift('Verified all owned worktrees removed and the claim released')
        run.status = run.tasks.every(t => ['complete','cancelled'].includes(t.phase)) ? 'complete' : 'running'
        await set('run',run)
        return
      }
      if (action === 'queue') await controller.action(number,'resume')
      else if (action === 'retry' || action === 'cancel' || action === 'pause') await controller.action(number,action)
    },
    async stop() {
      if (!await controller.get()) return
      const run = await controller.pause()
      const failures: string[] = []
      for (const t of run.tasks) {
        const workspaces = new Set([t.workspace,...(t.reviewWorkspaces ?? []).map(w => w.workspace)])
        for (const workspaceId of workspaces) {
          if (!workspaceId || t.cleanupJournal?.[workspaceId]?.confirmed || t.phase === 'complete') continue
          try {
            const live = await orca.host.call('agents.list',{workspaceId})
            for (const terminal of stopTargets(t,workspaceId,live.agents)) {
              await execution.stopTerminal!(t,workspaceId,terminal)
              const native = t.nativeLaunches?.find(l => l.terminal === terminal && l.workspace === workspaceId)
              if (native) {
                native.closed = true
                await set('run',run)
              }
            }
          } catch { failures.push(workspaceId) }
        }
      }
      if (failures.length) throw new Error('Scheduler paused. Inspect agent sessions in ' + failures.length + ' workspaces.')
      if (run.status === 'paused' && run.tasks.every(t => !t.pending && ['complete','cancelled'].includes(t.phase))) {
        run.status = 'complete'
        await set('run',run)
      }
    },
    async tick() {
      const run = await controller.get()
      if (run?.status==='running') await branchCleanup.retry()
      if (run && run.status !== 'paused') {
        const stored = await context(run.config)
        if ((!stored.repositoryId || !stored.viewerId) && run.tasks.some(t => !['cleanup','complete','cancelled'].includes(t.phase) && t.pending !== 'cleanup')) {
          try { await authorized(run.config) }
          catch {
            run.status = 'paused'
            await set('run',run)
            throw new Error('Paused legacy run. Reconcile repository identity, viewer and original claim before resuming.')
          }
        }
        const clock = await get<IntakeClock>('intake.clock')
        if (!clock || Date.now() >= clock.next) {
          let failed = true
          try {
            const pin = await authorized(run.config)
            const current = pin.policy
            const candidates = await gh.readyIssues(current.readyLabel)
            failed = await ingest(run,candidates,async t => {
              await verifyDesignation(repository,t.number,t,pin)
              if (current.requireDisjointPaths) {
                try { requireClaimPaths(metadata(t.body).allowedPaths) }
                catch (error) {
                  orca.log('Issue #' + t.number + ' needs corrected metadata and a renewed ready designation. ' + String(error))
                  throw error
                }
              }
            },async n => {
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
          const claim = await owned(t,ctx)
          // Reconcile by exact ref and PR. A normal push of the same verified object
          // is idempotent, and refuses to replace a newer divergent commit.
          const match = await command('git',['ls-remote','--heads','https://github.com/' + repository + '.git','refs/heads/' + claim.branch])
          const pr = await gh.findPr(claim.branch,ctx.base)
          const recovery = publicationRecovery(t.authoredHead!,t.pr,match.split(/\s+/)[0],pr,t.pr ? t.head : t.baseSha)
          if (recovery === 'hold') continue
          if (pr && recovery === 'adopt') {
            try { await set('claim.' + t.number,await renew(run.config,t,ctx,claim,pr.number)) }
            catch (error) {
              if (!(error instanceof ClaimRenewalHeld)) throw error
              t.reason = error.message
              await set('run',run)
              continue
            }
            Object.assign(t,{pr:pr.number,url:pr.url,head:pr.headRefOid,phase:'review'})
            delete t.pending
            delete t.reason
            delete t.approvedHead
            t.activityAt=Date.now()
            t.activity.unshift('Recovered existing pull request at the committed implementation revision')
            run.status = 'running'
            await set('run',run)
            continue
          }
          if (await get<boolean>(marker)) continue
          try { await verifyDesignation(repository,t.number,t,await authorized(run.config)) } catch { continue }
          await set(marker,true)
          t.phase = 'pull'
          delete t.pending
          delete t.reason
          t.activityAt=Date.now()
          t.activity.unshift('Reconciled remote branch and pull request before resuming publication')
          run.status = 'running'
          await set('run',run)
        }
        for (const t of run.tasks.filter(t => t.pending === 'queued' && !t.workspace)) {
          const ctx = await context(run.config)
          await owned(t,ctx)
          const name = worktreeName(ctx.runId,t.number)
          const {workspaces,truncated} = await orca.host.call('workspace.list',{})
          const candidates = workspaces.filter(w => w.projectId === projectId && w.kind === 'worktree' &&
            w.hostId === 'local' && w.branch?.split('/').pop() === name)
          if (truncated || candidates.length !== 1) continue
          const ws = candidates[0]
          const localBranch = await command('git',['branch','--show-current'],ws.path)
          if (localBranch !== ws.branch?.replace(/^refs\/heads\//,'') ||
              await command('git',['rev-parse','HEAD'],ws.path) !== ctx.sha ||
              await command('git',['status','--porcelain'],ws.path) ||
              (await orca.host.call('agents.list',{workspaceId:ws.id})).agents.length) continue
          if (ctx.policy.issueOwnership) {
            try { await verifyDesignation(repository,t.number,t,await authorized(run.config)) } catch { continue }
          }
          Object.assign(t,{workspace:ws.id,localBranch,baseSha:ctx.sha,phase:'implement'})
          delete t.pending
          delete t.reason
          t.activityAt=Date.now()
          t.activity.unshift('Recovered verified clean worktree before agent launch')
          run.status = 'running'
          await set('run',run)
        }
      }
      if (!run || run.status==='paused') return
      if (run.status==='running') await controller.tick(availableMemory() < 512 * 1024 * 1024)
      const latest=await controller.get()
      if(!latest || latest.config.id!==run.config.id || latest.status==='paused') return
      try { await reportStages(latest) } catch { orca.log('Task stage reporting deferred.') }
      try {
        const ctx=await context(run.config), labels=ctx.policy.workflowLabels
        if(!labels) return
        await reconcileWorkflowLabels(gh,latest,ctx.installation,ctx.policy.readyLabel,labels,get,set,async()=>{
          const repo=JSON.parse(await command('gh',['api','--hostname','github.com','repos/'+repository]))
          if(repo.default_branch!==ctx.base || repo.archived) return
          const base=await githubRead<{sha:string}>(repository,'commits/'+encodeURIComponent(ctx.base))
          const current=await readConfig(repository,base.sha)
          if(current.workflowLabels) return labelPlan(repository,current.readyLabel,current.workflowLabels).digest
        },message=>orca.log(message))
      } catch { orca.log('Workflow label sync deferred. Check local authorization and repository configuration.') }
    },
    async tasks(options?: {readOnly:true}): Promise<DashboardTask[]> {
      const run = options?.readOnly ? await get<PipelineRun>('run') : await controller.get()
      if (run && (run.config.projectId !== projectId || run.config.repository !== repository)) throw new Error('Run identity changed')
      const ctx = await get<Context>('context')
      return Promise.all((run?.tasks ?? []).map(async t => {
        const [ci,progress] = await Promise.all([
          t.pr ? get<{head:string;detail:string}>('ci.' + t.number) : null,
          ctx?.policy.issueOwnership && !['complete','cancelled'].includes(t.phase)
            ? get<StageAttempt & {hold?:string}>('progress.' + t.number) : null
        ])
        const hold = progress?.execution === run!.config.id+'-'+t.number ? progress.hold : undefined
        const effort = run?.status==='running' || run?.status==='paused' ? taskProgress(t,Date.now(),run.status==='paused') : {}
        const assignment=['working','reviewing'].includes(t.phase) ? t.assignment : undefined
        const launches=assignment && t.nativeLaunches?.filter(l=>!l.closed && l.assignment===assignment.id &&
          l.workspace===assignment.workspace && t.terminals.includes(l.terminal))
        const native=launches?.length===1 ? launches[0] : undefined
        const nativeBranch=native && (assignment?.role==='reviewer'
          ? t.reviewWorkspaces?.find(review=>review.workspace===native.workspace && review.terminal===native.terminal)?.branch
          : native.workspace===t.workspace ? t.localBranch : undefined)
        const activityAt = latestTime(t.activityAt,sourceTime(t.history?.at(-1)?.at))
        return {activityAt,id:String(t.number),issue:'#' + t.number,title:t.title,stage:stages[t.phase],execution:run!.config.id+'-'+t.number,
        ...(native ? {nativeSession:{workspace:native.workspace,terminal:native.terminal,...(nativeBranch && {branch:nativeBranch})}} : {}),
        ...effort,
        ...(assignment ? {role:assignment.role} : {}),
        state:t.paused ? 'Paused / ' + workflowState(t) : workflowState(t),agent:provider(run!.config,t,['review','reviewing'].includes(t.phase) ? 'review' : t.attempts ? 'remediation' : 'implementation'),...(t.workspace ? {workspace:t.workspace} : {}),...(t.pr && t.url ? {pr:t.url} : {}),dependencies:t.dependsOn.map(n => '#' + n),
        validation:[t.reason,hold && !t.reason?.includes(hold) ? hold : null,ci && ci.head === t.head ? ci.detail : null,t.approvedHead ? 'Review recorded for ' + t.approvedHead : null].filter(Boolean).join(' | ') || 'Awaiting evidence',
        retries:t.attempts,activity:t.activity,actions:actions(t,supervisedRun(run,ctx)),...(t.head ? {head:t.head} : {})}
      }))
    }
  }
}
