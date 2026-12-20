import {checkpointAge,checkpointHistoryPages,checkpointFields,checkpointReviews,mergeTime,type CheckpointHistory} from './checkpoint-eta.ts'
import {readOpenInventory,type OpenInventory} from './open-pr-inventory.ts'
import {gatePolicy,type Steps} from './pr-milestones.ts'
import {enrichMilestones} from './milestone-observations.ts'
import {checkpointGeneration,type CheckpointGeneration,gateState,observedStepForecast,forecastStage,preferRepositoryMedian,recordForecasts,type Accuracy} from './pr-forecast-journal.ts'
import { completedGoal, type GoalTimeline, type ForecastReason, goalHistoryLimit, prePrIssueHistory, pullGoalFields, pullGoalModel, type GoalForecastRange, type GoalHistoryEvidence } from './pull-goal.ts'
import { sourceTime } from './activity-time.ts'
import { lastPrePrEstimate, forecastFields, scorePrePr, type PrePrRead, type PrePrAccuracy, type PrePrDisplay } from './pre-pr-estimate.ts'
import { createPullMergePool, observePullMergePool, pullMergeModel, type PullMergeModel, type PullMergePool } from './pr-merge-forecast.ts'
import { Buffer } from 'node:buffer'
import type { GhRunner } from './github'
import { activityQuery } from './policy.ts'

export type IssuePageInfo = {total:number; after:string|null; repositoryId:string; viewerId:string}
export type IssuePageRequest = {projectId:string; repository:string; repositoryId:string; viewerId:string; after:string}
export type IssuePageResult = {repository:string; issues:RepositoryActivity['issues']; issuePage:IssuePageInfo}

export type MergedPageResult = {repository:string; pulls:RepositoryActivity['pulls']; mergedPage:IssuePageInfo}

export type BranchPull = Pick<RepositoryActivity['pulls'][number],
  'number'|'head'|'base'|'draft'|'merged'|'review'|'checks'|'issues'|'headRefName'|'headRepository'|
  'branchIssue'|'goalSteps'|'goalEligible'|'goalForecastReason'|'goalForecast'|'goalForecastRange'|'goalChecklist'|'goalLinkMissing'|'baseStatus'|keyof PullMergeModel>
export type BranchIssue = Pick<RepositoryActivity['issues'][number], 'number'|'subIssues'|'goalEta'>
export function compactBranchPull(pr:RepositoryActivity['pulls'][number]):BranchPull {
  const {number,head,base,draft,merged,review,checks,issues,headRefName,headRepository,branchIssue,
    goalEligible,goalSteps,goalForecastReason,goalForecast,goalForecastRange,goalChecklist,goalLinkMissing,prMergeForecast,prMergeForecastReason,prMergeForecastShadow,
    prMergeForecastCohortShadow,prMergeForecastGateShadow,prMergeSteps,prMergeCi,prMergeBasePull,baseStatus}=pr
  const compact:BranchPull={number,head,base,draft,merged,review,checks,issues,headRefName,headRepository,branchIssue,
    goalEligible,goalSteps,goalForecastReason,goalForecast,goalForecastRange,goalChecklist,goalLinkMissing,prMergeForecast,prMergeForecastReason,prMergeForecastShadow,
    prMergeForecastCohortShadow,prMergeForecastGateShadow,prMergeSteps,prMergeCi,prMergeBasePull,baseStatus}
  for (const key of Object.keys(compact) as (keyof BranchPull)[]) {
    if (compact[key]===undefined) delete compact[key]
  }
  return compact
}
export type LinkedPullRequest = {projectId:string; workspaceId:string; branch:string; number:number}
export type LinkedPullRead = {repositoryId:string; viewerId:string; selections:readonly LinkedPullRequest[]}
export type VerifiedLinkedPull = Omit<LinkedPullRequest,'number'> & {pull:BranchPull}
export type RepositoryActivity = {
  firstPrForecasts?:import('./first-pr-episodes.ts').FirstPrProjection[]
  checkpointAccuracy?:Accuracy
  prePrPredictions?: PrePrDisplay[]
  prePrAccuracy?: PrePrAccuracy
  prePrTrackingUnavailable?:true
  /** Roster evidence for rows outside the overview's recent activity window. */
  branchEvidence?: {pulls:BranchPull[]; issues:BranchIssue[]}
  verifiedLinkedPulls?: VerifiedLinkedPull[]
  repository: string
  registeredOrigin?: true
  base: string
  observedAt: number
  partial: boolean
  issuePage?: IssuePageInfo
  mergedPage?: IssuePageInfo
  mergedPageUnavailable?: true
  mergedPullTotal?: number
  openPullTotal?: number
  queueCoverage?:'current'|'partial'
  mergeQueueEntries?: {number:number;position?:number;title?:string}[]
  mergeQueueDepth?: number
  openIssueTotal?: number
  completionHistory?: {periodDays:number; previous:number; recent:number}
  issuePageUnavailable?: true
  unavailableGroups?: ('issues'|'open'|'merged')[]
  closedIssues?: RepositoryActivity['issues']
  closedPulls?: RepositoryActivity['pulls']
  issues: {updatedAt?: number; number: number; title: string; url: string; assignees: string[]; labels: string[];
    closedAt?:number; completedGoal?: true; goalEta?: number;
    /** Older snapshots may carry a child-only extrapolation in subIssues.eta. */
    blockedBy?:number[]; blockersPartial?:true
    subIssues?: {completed: number; total: number; eta?: number}}[]
  pulls: (PullMergeModel & {
    updatedAt?: number; number: number; title: string; url: string; author: string; head: string; base: string
    draft: boolean; merged: boolean; review: string; checks: string; issues: number[]
    overlaps?: number[]; pathsPartial?: boolean; reviewers?: string[]; checkNote?: string
    createdAt?:number; closedAt?:number; mergedAt?:number; mergeStateStatus?:string; headRefName?:string; headRepository?:string
    /** Exact same-repository branch with one closing issue in a complete open PR scan. */
    branchIssue?:number
    goalChecklist?:{completed:number; total:number}
    goalLinkMissing?:true
    repositoryMedian?:GoalForecastRange
    checkpointModel?:CheckpointGeneration
    originalModelEta?:number
    usedRepositoryMedian?:true
    goalForecastReason?:ForecastReason
    goalSteps?:Steps
    goalEligible?:true
    goalForecast?:{percentComplete:number;eta:number;samples:number;etaLow?:number;etaHigh?:number}
    goalForecastRange?:GoalForecastRange
    goalHistoryEvidence?:GoalHistoryEvidence
    baseStatus?: 'conflict' | 'behind' | 'blocked'
  })[]
}

const issueLimit = 40, openLimit = 30, mergedLimit = 20, closedLimit = 12, detailLimit = 10
const fileLimit = 50
const reviewLimit = 20, checkLimit = 30
const childLimit = 12
const dayMs = 24 * 60 * 60_000
const recentActivityMs = 30 * 24 * 60 * 60 * 1000
const issueFields = `totalCount edges { cursor } pageInfo { hasNextPage }
      nodes {
        number title updatedAt blockedBy(first:5) { nodes { number state repository { nameWithOwner } } pageInfo { hasNextPage } } stateReason issueDependenciesSummary { blockedBy } closedByPullRequestsReferences(first:1) { totalCount } subIssuesSummary { completed total }
        subIssues(first:${childLimit}) { nodes { id state stateReason closedAt issueDependenciesSummary { blockedBy } } pageInfo { hasNextPage } }
        labels(first:${detailLimit}) { nodes { name } pageInfo { hasNextPage } }
        assignees(first:${detailLimit}) { nodes { login } pageInfo { hasNextPage } }
      }`
const issueQuery = `query ProjectIssuePage($owner:String!, $name:String!, $after:String!) {
  viewer { id } repository(owner:$owner, name:$name) {
    id nameWithOwner issues(first:${issueLimit}, after:$after, states:[OPEN], orderBy:{field:UPDATED_AT,direction:DESC}) { ${issueFields} }
  }
}`
const headChecks = `headRefOid commits(last:1) { totalCount nodes { commit { oid statusCheckRollup { state contexts(first:${checkLimit}) {
    totalCount pageInfo { hasNextPage } nodes {
      __typename ... on CheckRun { status conclusion completedAt } ... on StatusContext { state createdAt }
    }
  } } } } }`
const pullFragment = `fragment activityPull on PullRequest {
  number title updatedAt author { login } baseRefName isDraft mergedAt reviewDecision ${headChecks}
  closingIssuesReferences(first:${detailLimit}) { nodes { number repository { nameWithOwner } } pageInfo { hasNextPage } }
}`
const mergedPageQuery = `query ProjectMergedPage($owner:String!, $name:String!, $after:String!) {
  viewer { id } repository(owner:$owner, name:$name) {
    id nameWithOwner
    merged:pullRequests(first:${mergedLimit}, after:$after, states:[MERGED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      totalCount edges { cursor } nodes { ...activityPull } pageInfo { hasNextPage }
    }
  }
}
${pullFragment}`
const openFragments=`fragment openActivityPull on PullRequest {
        ...activityPull
        ${pullGoalFields}
        ${checkpointReviews}
        createdAt headRefName headRepository { nameWithOwner }
        mergeable mergeStateStatus
        latestReviews(first:${reviewLimit}) { nodes { ...submittedReview } pageInfo { hasNextPage } }
        latestOpinionatedReviews(first:${reviewLimit}) { nodes { ...submittedReview } pageInfo { hasNextPage } }
        files(first:${fileLimit}) { nodes { path } pageInfo { hasNextPage } }
}
fragment submittedReview on PullRequestReview { author { __typename login } state commit { oid } }
${pullFragment}`
const repositoryQuery = (fields:string,compact=false) => `query RepositoryActivity($owner:String!, $name:String!) {
  viewer { id } repository(owner:$owner, name:$name) {
    ${fields}
    id nameWithOwner defaultBranchRef { name }
    mergeQueue { entries(first:30) { totalCount nodes { position pullRequest { number title } } } }
    issues(first:${issueLimit}, states:[OPEN], orderBy:{field:UPDATED_AT,direction:DESC}) { ${issueFields} }
    delivery:issues(first:100, states:[CLOSED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes { number updatedAt closedAt stateReason } pageInfo { hasNextPage }
    }
    closedIssues:issues(first:${closedLimit}, states:[CLOSED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes { number title updatedAt closedAt stateReason subIssuesSummary { completed total }
        subIssues(first:${childLimit}) { nodes { id state stateReason closedAt } pageInfo { hasNextPage } }
        labels(first:${detailLimit}) { nodes { name } pageInfo { hasNextPage } }
        assignees(first:${detailLimit}) { nodes { login } pageInfo { hasNextPage } }
      } pageInfo { hasNextPage }
    }
    closedPulls:pullRequests(first:${compact ? 4 : closedLimit}, states:[CLOSED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      nodes { ...activityPull closedAt createdAt state isCrossRepository repository { nameWithOwner } goalIssue: closingIssuesReferences(first:1) { totalCount nodes { number } } } pageInfo { hasNextPage }
    }
    open:pullRequests(first:${compact ? 6 : openLimit}, states:[OPEN], orderBy:{field:UPDATED_AT,direction:DESC}) {
      totalCount nodes { ...openActivityPull } pageInfo { hasNextPage endCursor }
    }
    merged:pullRequests(first:${compact ? 6 : mergedLimit}, states:[MERGED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      totalCount edges { cursor } nodes { ...activityPull } pageInfo { hasNextPage }
    }
    goalHistory:pullRequests(first:${goalHistoryLimit}, states:[MERGED], orderBy:{field:UPDATED_AT,direction:DESC}) {
      pageInfo { hasNextPage endCursor } nodes { number baseRefName mergedAt ${pullGoalFields} ${checkpointFields} ${compact ? 'headRefOid' : headChecks} }
    }
  }
}
${openFragments}`

type Node = Record<string, unknown>
function record(value: unknown): Node {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Node : {}
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function branch(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255
}

function completePage(connection: unknown, limit: number) {
  const page = record(connection)
  return Array.isArray(page.nodes) && page.nodes.length <= limit && record(page.pageInfo).hasNextPage === false
}

// Compare the same checklist milestone with completed parent issues in this repository.
// Parent closure includes any work after the last child closes.
function milestone(node: Node, now: number) {
  const {completed, total} = record(node.subIssuesSummary)
  if (typeof completed !== 'number' || !Number.isSafeInteger(completed) || completed < 2 ||
      !positive(total) || total < completed || total > childLimit || !completePage(node.subIssues, childLimit) ||
      !completePage(node.labels, detailLimit)) return
  const labels = (record(node.labels).nodes as Node[]).map(label => record(label).name)
  if (!labels.length || !labels.every((label):label is string => typeof label === 'string' && !!label && label.length <= 80) ||
      !labels.some(label => !/^ai:|^(?:ready|taken|working|review|complete)$/i.test(label)) ||
      labels.some(label => /blocked|waiting|needs.(?:input|approval|review|decision)|on.hold/i.test(label))) return
  const children = record(node.subIssues).nodes as Node[]
  if (children.length !== total) return
  const ids = new Set<string>()
  const closures:number[] = []
  for (const child of children) {
    const {id, state, stateReason, closedAt, issueDependenciesSummary} = record(child)
    if (typeof id !== 'string' || !id || ids.has(id)) return
    ids.add(id)
    if (state === 'OPEN' && stateReason === null && closedAt === null && record(issueDependenciesSummary).blockedBy === 0) continue
    const at = sourceTime(closedAt)
    if (state !== 'CLOSED' || stateReason !== 'COMPLETED' || at === undefined || at > now) return
    closures.push(at)
  }
  if (closures.length === completed && new Set(closures).size===completed) return {scope:JSON.stringify(labels.sort()), total, closures:closures.sort((a,b)=>a-b)}
}

function parentCompletionEta(node:Node, history:Node[], now:number) {
  if (node.stateReason !== null || record(node.issueDependenciesSummary).blockedBy !== 0) return
  const current = milestone(node, now)
  if (!current || current.closures.length === current.total) return
  const index = current.closures.length - 1
  const last = current.closures[index]
  const span = last - current.closures[0]
  if (span < 60_000 || now-last >= dayMs || span > 7*dayMs) return
  const durations:number[] = []
  const seen = new Set<number>()
  for (const parent of history) {
    if (!positive(parent.number) || parent.number === node.number || seen.has(parent.number)) return
    seen.add(parent.number)
    const finish = sourceTime(parent.closedAt)
    if (parent.stateReason !== 'COMPLETED' || finish === undefined || finish > now || now-finish > recentActivityMs) continue
    const sample = milestone(parent, now)
    if (!sample || sample.scope !== current.scope || sample.total !== current.total ||
        sample.closures.length !== sample.total || sample.closures.at(-1)! > finish) continue
    const sampleSpan = sample.closures[index] - sample.closures[0]
    if (sampleSpan < span/2 || sampleSpan > span*2) continue
    durations.push(finish - sample.closures[index])
  }
  if (durations.length < 3) return
  durations.sort((a,b)=>a-b)
  const shortest = durations[0], longest = durations.at(-1)!
  if (shortest < 60_000 || longest > 2*shortest || longest > 7*dayMs || now-last >= shortest) return
  return last + Math.round((durations[Math.floor(durations.length/2)] + durations[Math.floor((durations.length-1)/2)])/2)
}

function checkState(context: Node) {
  if (context.__typename === 'StatusContext') {
    if (['FAILURE','ERROR'].includes(String(context.state))) return 'failed'
    if (['PENDING','EXPECTED'].includes(String(context.state))) return 'pending'
    if (context.state === 'SUCCESS') return 'passed'
  }
  if (context.__typename === 'CheckRun') {
    if (['REQUESTED','QUEUED','IN_PROGRESS','WAITING','PENDING'].includes(String(context.status))) return 'pending'
    if (context.status === 'COMPLETED') {
      if (context.conclusion === 'SUCCESS') return 'passed'
      if (context.conclusion === 'SKIPPED') return 'skipped'
      if (context.conclusion === 'NEUTRAL') return 'neutral'
      if (['ACTION_REQUIRED','TIMED_OUT','CANCELLED','FAILURE','STARTUP_FAILURE','STALE'].includes(String(context.conclusion)))
        return 'failed'
    }
  }
  return 'unknown'
}

function canonicalRepository(repository:string) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository) ||
      /\/(?:\.|\.\.)$/.test(repository)) throw new Error('Invalid GitHub repository')
  return repository.toLowerCase()
}

function nodeId(value:unknown):value is string {
  return typeof value==='string' && /^[a-zA-Z0-9_=-]{1,200}$/.test(value)
}

function cursor(value:unknown):value is string {
  return typeof value==='string' && /^[!-~]{1,1024}$/.test(value)
}

async function queryRepository(repository:string, document:string, gh:GhRunner, after?:string) {
  const [owner, name] = repository.split('/')
  const raw = await gh(['api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + document,
    '-f', 'owner=' + owner, '-f', 'name=' + name, ...(after===undefined ? [] : ['-f','after='+after])])
  const observedAt=Date.now()
  if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw new Error('Repository activity exceeds read limit')
  let reply
  try { reply = JSON.parse(raw) } catch { throw new Error('Invalid GitHub activity response') }
  const repo = reply?.data?.repository
  if (typeof repo?.nameWithOwner !== 'string' || repo.nameWithOwner.toLowerCase() !== repository)
    throw new Error('Repository activity identity unavailable')
  return {...reply,observedAt}
}

const repositoryMergePool=createPullMergePool()

type LinkedPullDetail = {selection:LinkedPullRequest; raw:Node}

async function readLinkedPullDetails(repository:string, read:LinkedPullRead, gh:GhRunner):Promise<LinkedPullDetail[]> {
  const groups=new Map<string,LinkedPullRequest[]>()
  for (const row of read.selections) {
    if (!row.projectId || !row.workspaceId || !branch(row.branch) || !positive(row.number) || row.number>2_147_483_647) continue
    const key=JSON.stringify([row.projectId,row.workspaceId])
    const prior=groups.get(key) ?? []
    if (!prior.some(s=>s.number===row.number && s.branch===row.branch)) prior.push(row)
    groups.set(key,prior)
  }
  const selections=[...groups.values()].filter(group=>group.length===1).map(([row])=>row)
  const numbers=[...new Set(selections.map(row=>row.number))].slice(0,24)
  const details:LinkedPullDetail[]=[]
  for (let start=0;start<numbers.length;start+=6) {
    const batch=numbers.slice(start,start+6)
    const fields=batch.map(n=>'p'+n+':pullRequest(number:'+n+'){repository{id} headRepository{id} ...openActivityPull}').join(' ')
    const document='query LinkedOpenPulls($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner '+fields+'}}\n'+openFragments
    const reply=await queryRepository(repository,document,gh).catch(()=>undefined)
    if (reply?.data?.viewer?.id!==read.viewerId || reply?.data?.repository?.id!==read.repositoryId) continue
    const errors:{path?:unknown[]}[]=Array.isArray(reply.errors) ? reply.errors : []
    const repo=reply.data.repository
    for (const number of batch) {
      const alias='p'+number
      if (errors.some(e=>!Array.isArray(e?.path) || e.path[0]!=='repository' || e.path.length<2 ||
          e.path[1]===alias && (e.path.length<3 || ['number','state','repository','headRepository','headRefName',
            'headRefOid','mergedAt','isCrossRepository'].includes(String(e.path[2]))))) continue
      const raw=record(repo[alias])
      if (raw.number!==number || raw.state!=='OPEN' || raw.mergedAt!==null || raw.isCrossRepository!==false ||
          record(raw.repository).id!==read.repositoryId || record(raw.headRepository).id!==read.repositoryId ||
          String(record(raw.headRepository).nameWithOwner).toLowerCase()!==repository) continue
      for (const selection of selections) {
        if (selection.number===number && selection.branch===raw.headRefName) details.push({selection,raw})
      }
    }
  }
  return details
}

/** Observational only. A label or closing reference carries no dispatch authority. */
export async function readRepositoryActivity(repository: string, gh: GhRunner = activityQuery, tracking?:PrePrRead & {prMergePool?:PullMergePool},
  links?:LinkedPullRead): Promise<RepositoryActivity> {
  repository=canonicalRepository(repository)
  const pending=[...new Set(tracking?.journal?.records.filter(r=>!r.closed).map(r=>r.pull))]
  const offset=pending.length ? (Math.floor(Date.now()/60_000)%pending.length) : 0
  const follow=[...pending.slice(offset),...pending.slice(0,offset)].slice(0,8)
  const lookups=follow.map(n=>{
    if (!positive(n)) throw new Error('Invalid forecast PR.')
    return 'forecastPull'+n+':pullRequest(number:'+n+'){number baseRefName mergedAt '+pullGoalFields+'}'
  })
  const fields=[tracking ? forecastFields(tracking) : '',...lookups].join(' ')
  let reply
  try { reply=await queryRepository(repository,repositoryQuery(fields),gh) }
  catch (error) {
    if (!(error instanceof Error) || !/timeout|connectivity|exceeds read limit|HTTP 50[234]|resource limit/i.test(error.message)) throw error
    reply=await queryRepository(repository,repositoryQuery(fields,true),gh)
  }
  // A deleted tracked issue can have a NOT_FOUND error. Its alias is independent
  // of the issue and PR feeds that were successfully returned in the same read.
  const forecastErrors=new Set<string>()
  const errors=Array.isArray(reply.errors) ? reply.errors.filter((e:{path?:unknown[]})=>{
    const field=e?.path?.[1]
    if (e?.path?.[0]!=='repository' || typeof field!=='string' || !/^forecast(?:Issue|Head|Pull)\d+$/.test(field)) return true
    forecastErrors.add(field)
    return false
  }) : undefined
  const names=new Set([...(tracking?.branchNames ?? []),...(tracking?.branches ?? []).map(b=>b.branch),
    ...(tracking?.records ?? []).filter(r=>!r.closedAt).map(r=>r.branch)])
  const linked=links?.selections.length && nodeId(links.repositoryId) && nodeId(links.viewerId) &&
    reply.data.repository.id===links.repositoryId && reply.data.viewer?.id===links.viewerId
    ? await readLinkedPullDetails(repository,links,gh) : []
  let inventory:OpenInventory|undefined
  if (!tracking || reply.data.repository.id===tracking.repositoryId && reply.data.viewer?.id===tracking.viewerId) {
    inventory=await readOpenInventory(reply,names,openFragments,(doc,after)=>queryRepository(repository,doc,gh,after))
    const cache=tracking?.archive ? tracking.archive.milestones ??= new Map() : new Map()
    await enrichMilestones(reply,doc=>queryRepository(repository,doc,gh),cache,inventory?.details)
  }
  const source=reply.data.repository, account=reply.data.viewer?.id
  const mergeContext=nodeId(account) && nodeId(source.id) && (!tracking ||
    source.id===tracking.repositoryId && account===tracking.viewerId) ? {pool:tracking?.prMergePool ?? repositoryMergePool,account} : undefined
  let activity=projectActivity(repository,{...reply,errors},undefined,[],undefined,inventory,names,linked,mergeContext)
  const open=inventory?.peers ?? source.open?.nodes
  if (mergeContext && activity.base && Array.isArray(open) && (inventory ||
      source.open?.pageInfo?.hasNextPage===false && source.open.totalCount===open.length) &&
      !errors?.some((e:{path?:unknown[]})=>e.path?.[1]!=='mergeQueue')) {
    observePullMergePool(mergeContext.pool,{account:mergeContext.account,repository,defaultBase:activity.base,
      observedAt:activity.observedAt,policy:gatePolicy(source.milestoneBase),open,
      merged:source.goalHistory?.nodes,closed:source.closedPulls?.nodes})
  }
  if (!tracking) {
    for (const pr of activity.pulls) delete pr.repositoryMedian
    return activity
  }
  const repo=reply.data.repository
  if (repo.id!==tracking.repositoryId || reply.data.viewer?.id!==tracking.viewerId) throw new Error('Forecast repository or account changed.')
  const page=repo.goalHistory?.pageInfo, archive=tracking.archive
  const archiveKey=JSON.stringify([activity.base,page?.endCursor])
  const atCheckpoint=activity.pulls.some(pr=>(pr.goalEligible || pr.goalForecastRange?.cohort==='ci-review' ||
    pr.goalForecastRange?.cohort==='checkpoint') && pr.createdAt && checkpointAge(activity.observedAt-pr.createdAt))
  const needsHistory=atCheckpoint || activity.pulls.some(pr=>pr.goalForecastReason==='history' || pr.goalForecastReason==='uncertain')
  if (archive && needsHistory && page?.hasNextPage && cursor(page.endCursor)) {
    if (archive.cursor!==archiveKey || atCheckpoint && !archive.checkpoint || !archive.at || activity.observedAt-archive.at>=15*60_000) {
      const document=`query OlderGoalHistory($owner:String!,$name:String!,$after:String!) {
        viewer { id } repository(owner:$owner,name:$name) { id nameWithOwner
          goalHistory:pullRequests(first:100,after:$after,states:[MERGED],orderBy:{field:UPDATED_AT,direction:DESC}) {
            pageInfo { hasNextPage endCursor } nodes { number baseRefName mergedAt ${pullGoalFields} ${atCheckpoint ? checkpointFields : ''} }
          }
        }
      }`
      const checkpoint:CheckpointHistory={rows:[],merges:[]}
      archive.rows=[]
      let after=page.endCursor
      const visited=new Set<string>()
      for (let i=0;i<(atCheckpoint ? checkpointHistoryPages : 1) && cursor(after) && !visited.has(after);i++) {
        visited.add(after)
        try {
          const extra=await queryRepository(repository,document,gh,after)
          const history=extra.data.repository.goalHistory
          if (extra.data.viewer?.id!==tracking.viewerId || extra.data.repository.id!==tracking.repositoryId ||
              extra.errors?.length || !Array.isArray(history?.nodes)) break
          const rows=history.nodes.slice(0,100)
          const goals=rows.flatMap((raw:unknown)=>completedGoal(raw,repository,activity.base,activity.observedAt) ?? [])
          if (i===0) archive.rows=goals
          checkpoint.rows.push(...goals)
          checkpoint.merges.push(...rows.flatMap((raw:unknown)=>mergeTime(raw,repository,activity.base,activity.observedAt) ?? []))
          after=history.pageInfo?.hasNextPage ? history.pageInfo.endCursor : undefined
        } catch { break }
      }
      archive.checkpoint=atCheckpoint ? checkpoint : undefined
      archive.cursor=archiveKey
      archive.at=activity.observedAt
    }
    if (archive.rows?.length || archive.checkpoint?.rows.length)
      activity=projectActivity(repository,{...reply,errors},undefined,archive.rows,archive.checkpoint,inventory,names,linked,mergeContext)
  }
  const observations=new Map()
  for (const {issue} of [...tracking.branches,...tracking.records]) {
    const row=repo['forecastIssue'+issue]
    if (row?.number===issue && !forecastErrors.has('forecastIssue'+issue)) observations.set(issue,row)
  }
  const heads=new Set(tracking.branches.filter((_,i)=>!forecastErrors.has('forecastHead'+i) && repo['forecastHead'+i]?.totalCount===0).map(r=>r.branch))
  const samples=prePrIssueHistory(repo.goalHistory?.nodes,repository,activity.base,activity.observedAt)
  const result=scorePrePr(tracking,observations,heads,samples,activity.observedAt,activity.base)
  if (JSON.stringify(result.records)!==JSON.stringify(tracking.records)) {
    try { await tracking.save(result.records) }
    catch { return {...activity,prePrTrackingUnavailable:true} }
  }
  for (const pr of activity.pulls) {
    if (!pr.goalSteps || !pr.createdAt || !tracking.journal) continue
    const key=gateState(pr.goalSteps)
    const last=tracking.journal.records.find(r=>r.pull===pr.number && r.issue===pr.branchIssue && r.at<=activity.observedAt)
    if (key && last?.gateState===key && last.head===pr.head && last.remaining!==undefined && pr.goalSteps.remaining!==undefined)
      pr.goalSteps.remaining=last.remaining
    if (pr.goalForecastRange?.cohort==='ci-review' || pr.goalForecastRange?.cohort==='checkpoint' || pr.goalForecastReason==='stale') continue
    const learned=observedStepForecast(tracking.journal.records,pr.goalSteps,pr.number,pr.createdAt,activity.observedAt)
    if (learned) {
      delete pr.goalForecast
      delete pr.goalForecastReason
      pr.goalForecastRange=learned
    }
  }
  for (const pr of activity.pulls) {
    if (!pr.goalEligible || !pr.branchIssue || !pr.headRefName || pr.goalForecast || pr.goalForecastRange || pr.goalSteps?.ci==='rework' || pr.goalSteps?.review==='rework' ||
        !['history','uncertain'].includes(pr.goalForecastReason ?? '')) continue
    const saved=result.records.find(r=>r.issue===pr.branchIssue && r.branch===pr.headRefName && !r.closedAt &&
      r.startedAt<=(pr.createdAt ?? 0))
    const prior=saved && lastPrePrEstimate(saved)
    if (prior && prior.basis!=='initial' && prior.eta>activity.observedAt) result.predictions.push(prior)
  }
  if (result.predictions.length) activity.prePrPredictions=result.predictions
  if (tracking.journal) {
    for (const pr of activity.pulls) {
      if (pr.goalForecastRange?.cohort==='checkpoint') pr.checkpointModel=checkpointGeneration
      const modeled=pr.goalForecast ?? pr.goalForecastRange
      if (modeled && pr.repositoryMedian && pr.createdAt && preferRepositoryMedian(tracking.journal.records,
          forecastStage(activity.observedAt-pr.createdAt),activity.observedAt,pr.checkpointModel)) {
        pr.originalModelEta=modeled.eta
        pr.usedRepositoryMedian=true
        delete pr.goalForecast
        pr.goalForecastRange=pr.repositoryMedian
      }
    }
    const history=(Array.isArray(repo.goalHistory?.nodes) ? repo.goalHistory.nodes : []).flatMap((node:unknown)=>
      completedGoal(node,repository,activity.base,activity.observedAt) ?? [])
    for (const n of follow) {
      const raw=repo['forecastPull'+n]
      const timeline=!forecastErrors.has('forecastPull'+n) && completedGoal(raw,repository,activity.base,activity.observedAt)
      if (timeline && timeline.pull===n) history.push(timeline)
    }
    const journal=recordForecasts(tracking.journal.records,activity,history)
    try {
      if (JSON.stringify(journal.records)!==JSON.stringify(tracking.journal.records)) await tracking.journal.save(journal.records)
      if (journal.accuracy.observed) activity.checkpointAccuracy=journal.accuracy
    } catch { activity.prePrTrackingUnavailable=true }
  }
  for (const pr of activity.pulls) {
    delete pr.repositoryMedian
    delete pr.checkpointModel
    delete pr.originalModelEta
    delete pr.usedRepositoryMedian
  }
  if (result.records.length) activity.prePrAccuracy=result.accuracy
  return activity
}

export async function readRepositoryIssuePage(input:IssuePageRequest, gh:GhRunner=activityQuery):Promise<IssuePageResult> {
  const repository=canonicalRepository(input.repository)
  if (!cursor(input.after) || !nodeId(input.viewerId) || !nodeId(input.repositoryId)) throw new Error('Invalid issue page.')
  const reply=await queryRepository(repository,issueQuery,gh,input.after)
  if (reply.data.viewer?.id!==input.viewerId || reply.data.repository.id!==input.repositoryId)
    throw new Error('GitHub account or repository changed. Refresh the project.')
  const {issues,issuePage}=projectActivity(repository,reply,'issues')
  if (!issuePage || issuePage.after===input.after) throw new Error('GitHub could not verify the next issue page. Refresh the project.')
  return {repository,issues,issuePage}
}

export async function readRepositoryMergedPage(input:IssuePageRequest, gh:GhRunner=activityQuery):Promise<MergedPageResult> {
  const repository=canonicalRepository(input.repository)
  if (!cursor(input.after) || !nodeId(input.viewerId) || !nodeId(input.repositoryId)) throw new Error('Invalid merged PR page.')
  const reply=await queryRepository(repository,mergedPageQuery,gh,input.after)
  if (reply.data.viewer?.id!==input.viewerId || reply.data.repository.id!==input.repositoryId)
    throw new Error('GitHub account or repository changed. Refresh the project.')
  const {pulls,mergedPage}=projectActivity(repository,reply,'merged')
  if (!mergedPage || mergedPage.after===input.after) throw new Error('GitHub could not verify the next merged PR page. Refresh the project.')
  return {repository,pulls,mergedPage}
}

function projectActivity(repository:string, reply:Awaited<ReturnType<typeof queryRepository>>, window?:'issues'|'merged',older:GoalTimeline[]=[],checkpoint?:CheckpointHistory,inventory?:OpenInventory,tracked:ReadonlySet<string>=new Set(),
  linked:LinkedPullDetail[]=[],mergeContext?:{pool:PullMergePool;account:string}):RepositoryActivity {
  const repo=reply.data.repository
  const errors:{path?:unknown}[]=Array.isArray(reply.errors) ? reply.errors : []
  const queueError=(error:{path?:unknown})=>Array.isArray(error?.path) &&
    error.path[0]==='repository' && error.path[1]==='mergeQueue'
  // A denied optional queue field does not degrade the ordinary issue and PR feeds.
  const responsePartial = errors.some(error=>!queueError(error))
  const base = repo.defaultBranchRef?.name
  const result: RepositoryActivity = {repository, base: branch(base) ? base : '', observedAt: reply.observedAt,
    partial: responsePartial || !branch(base), issues: [], pulls: []}
  if (!window && branch(base) && !errors.some(error=>queueError(error) || !Array.isArray(error?.path) || error.path.length<2)) {
    const count=repo.mergeQueue===null ? 0 : repo.mergeQueue?.entries?.totalCount
    if (Number.isSafeInteger(count) && count>=0) {
      result.mergeQueueDepth=count
      const entries=repo.mergeQueue?.entries?.nodes
      if (Array.isArray(entries)) result.mergeQueueEntries=entries.slice(0,openLimit).flatMap(item=>{
        const {pullRequest,position}=record(item)
        const {number,title}=record(pullRequest)
        return positive(number) ? [{number,...(typeof title==='string' && {title:title.slice(0,256)}),
          ...(typeof position==='number' && Number.isSafeInteger(position) && position>=0 && {position})}] : []
      })
    }
  }
  for (const group of ['issues','open','merged'] as const) {
    if (!Array.isArray(record(repo[group]).nodes)) (result.unavailableGroups ??= []).push(group)
  }

  const verifiedGoalChecks=new Set<Node>()
  function summarizeChecks(node: Node) {
    const commits = record(node.commits).nodes
    const commit = record(Array.isArray(commits) && commits.length === 1 && record(commits[0]).commit)
    if (commit.oid !== node.headRefOid) { result.partial = true; return {checks: 'UNKNOWN'} }
    if (commit.statusCheckRollup === null) return {checks: 'UNKNOWN'}
    const rollup = record(commit.statusCheckRollup)
    const contexts = record(rollup.contexts)
    const rows = nodes(contexts, checkLimit)
    let incomplete = responsePartial || !completePage(contexts, checkLimit) || contexts.totalCount !== rows.length
    const counts = {failed: 0, pending: 0, skipped: 0, neutral: 0, passed: 0, unknown: 0}
    for (const row of rows) counts[checkState(row)]++
    incomplete ||= counts.unknown > 0
    if (incomplete) result.partial = true
    const notes = (['failed','pending','skipped','neutral'] as const)
      .filter(kind => counts[kind]).map(kind => counts[kind] + ' ' + kind)
    if (incomplete) notes.push('Incomplete check details')
    let checks = 'UNKNOWN'
    if (counts.failed || rollup.state === 'FAILURE' || rollup.state === 'ERROR') checks = 'FAILURE'
    else if (counts.pending || rollup.state === 'PENDING' || rollup.state === 'EXPECTED') checks = 'PENDING'
    else if (!incomplete && rollup.state === 'SUCCESS' && counts.skipped) checks = counts.skipped === rows.length ? 'SKIPPED' : 'SOME_SKIPPED'
    else if (!incomplete && rollup.state === 'SUCCESS' && counts.neutral) checks = 'NEUTRAL'
    else if (!incomplete && rollup.state === 'SUCCESS' && counts.passed) checks = 'SUCCESS'
    if (!incomplete && rows.length && (checks==='SUCCESS' || checks==='PENDING' ||
        (checks==='SOME_SKIPPED' && counts.passed>0 && !counts.neutral && node.mergeStateStatus==='CLEAN'))) {
      verifiedGoalChecks.add(node)
    }
    return notes.length ? {checks, checkNote: notes.join(', ')} : {checks}
  }

  function summarizeReviews(node: Node) {
    const creator = record(node.author).login
    let incomplete = responsePartial || typeof creator !== 'string' || !creator ||
      !completePage(node.latestReviews, reviewLimit) || !completePage(node.latestOpinionatedReviews, reviewLimit)
    const approved = new Set<string>(), changes = new Set<string>(), commented = new Set<string>()
    const dismissed = new Set<string>()
    let unverifiedRequest = false, observed = false
    // A later comment can be the user's latest review while an earlier request for changes still stands.
    for (const connection of [node.latestReviews, node.latestOpinionatedReviews]) {
      for (const item of nodes(connection, reviewLimit)) {
        observed = true
        const actor = record(item.author)
        const login = actor.login
        if (actor.__typename === 'Bot' || (typeof creator === 'string' && typeof login === 'string' &&
            creator.toLowerCase() === login.toLowerCase())) {
          unverifiedRequest ||= item.state === 'CHANGES_REQUESTED'
          continue
        }
        if (actor.__typename !== 'User' || typeof login !== 'string' || !login || login.length > 80) {
          incomplete = true
          continue
        }
        if (typeof creator !== 'string' || !creator) continue
        if (item.state === 'DISMISSED') { dismissed.add(login.toLowerCase()); continue }
        if (item.state === 'PENDING') continue
        const oid = record(item.commit).oid
        if (typeof oid !== 'string' || !/^[a-f0-9]{40}$/.test(oid) ||
            !['COMMENTED','APPROVED','CHANGES_REQUESTED'].includes(String(item.state))) { incomplete = true; continue }
        if (oid !== node.headRefOid) { unverifiedRequest ||= item.state === 'CHANGES_REQUESTED'; continue }
        if (item.state === 'CHANGES_REQUESTED') changes.add(login)
        else if (item.state === 'APPROVED') approved.add(login)
        else commented.add(login)
      }
    }
    const decision = node.reviewDecision
    if (decision !== null && !['APPROVED','REVIEW_REQUIRED','CHANGES_REQUESTED'].includes(String(decision))) incomplete = true
    if (incomplete) result.partial = true
    if (changes.size || decision === 'CHANGES_REQUESTED')
      return {review: 'CHANGES_REQUESTED', ...(changes.size && {reviewers: [...changes]})}
    if (decision === 'REVIEW_REQUIRED') return {review: 'REVIEW_REQUIRED'}
    if (incomplete || unverifiedRequest) return {review: 'UNKNOWN'}
    const reviewers = [...approved].filter(login => !dismissed.has(login.toLowerCase()))
    if (reviewers.length) return {review: 'APPROVED', reviewers}
    if (commented.size) return {review: 'COMMENTED', reviewers: [...commented]}
    return {review: observed || decision === 'APPROVED' ? 'NO_CURRENT_HEAD_APPROVAL' : 'NONE'}
  }

  function nodes(connection: unknown, limit: number): Node[] {
    const {nodes, pageInfo} = record(connection)
    if (!Array.isArray(nodes)) { result.partial = true; return [] }
    if (record(pageInfo).hasNextPage !== false || nodes.length > limit) result.partial = true
    return nodes.slice(0, limit).map(record)
  }
  function literal(value: unknown, max: number) {
    if (typeof value !== 'string') { result.partial = true; return '' }
    if (value.length <= max) return value
    result.partial = true
    return value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
  }
  function labels(connection: unknown, field: string) {
    return nodes(connection, detailLimit).map(node => literal(node[field], 80)).filter(Boolean)
  }
  // Give each feed its own UTF-8 budget so large issue labels cannot displace every PR.
  function collect<T>(rows: T[], connection: unknown, limit: number, bytes: number, project: (node: Node) => T | undefined) {
    for (const node of nodes(connection, limit)) {
      const row = project(node)
      if (!row) continue
      bytes -= Buffer.byteLength(JSON.stringify(row)) + 1
      if (bytes < 0) { result.partial = true; break }
      rows.push(row)
    }
  }
  // Build links from the verified identity and a numeric ID. GitHub text stays literal.
  const prefix = 'https://github.com/' + repository
  function updated(node:Node) {
    const at=sourceTime(node.updatedAt)
    if (at===undefined) result.partial=true
    return at===undefined ? {} : {updatedAt:at}
  }
  function issue(node:Node, open = false) {
    if (!positive(node.number)) { result.partial = true; return }
    const {completed, total} = record(node.subIssuesSummary)
    const valid = typeof completed === 'number' && Number.isSafeInteger(completed) && completed >= 0 &&
      typeof total === 'number' && Number.isSafeInteger(total) && total >= completed
    if (!valid) result.partial = true
    const finish = sourceTime(node.closedAt)
    const completedGoal = !open && node.stateReason === 'COMPLETED' && finish !== undefined && finish <= result.observedAt
    const blockers=record(node.blockedBy)
    const summary=record(node.issueDependenciesSummary).blockedBy
    const blockedBy:number[]=[]
    let blockersPartial=false
    if (open && Array.isArray(blockers.nodes)) {
      blockersPartial=!completePage(blockers,5)
      for (const item of blockers.nodes.slice(0,5)) {
        const {number,state,repository:source}=record(item)
        if (state==='CLOSED') continue
        if (positive(number) && state==='OPEN' && String(record(source).nameWithOwner).toLowerCase()===repository) blockedBy.push(number)
        else blockersPartial=true
      }
      if (summary!==undefined && summary!==new Set(blockedBy).size) blockersPartial=true
    } else if (open && summary!==undefined && summary!==0) blockersPartial=true
    return {number:node.number,...(open && (summary===0 || Array.isArray(blockers.nodes)) && {blockedBy}),
      ...(blockersPartial && {blockersPartial:true as const}), ...updated(node), title: literal(node.title, 256), url: prefix + '/issues/' + node.number,
      ...(!open && finish!==undefined && finish<=result.observedAt && {closedAt:finish}),
      ...(completedGoal && {completedGoal:true as const}), ...(valid && total > 0 ? {subIssues: {completed, total}} : {}),
      assignees: labels(node.assignees, 'login'), labels: labels(node.labels, 'name')}
  }
  function exactPullCount(group:'merged'|'open') {
    const connection=record(repo[group]), total=connection.totalCount
    const denied=errors.some(({path})=>!Array.isArray(path) || path[0]==='repository' &&
      (path.length===1 || path[1]===group && (path.length===2 || path[2]==='totalCount')))
    if (denied || typeof total!=='number' || !Number.isSafeInteger(total) || total<0) return
    if (Array.isArray(connection.nodes) && (total<connection.nodes.length ||
        record(connection.pageInfo).hasNextPage===true && total<=connection.nodes.length)) return
    return total
  }
  function mergedWindow() {
    const group=record(repo.merged), rows=nodes(group,mergedLimit)
    const afterPage=record(group.pageInfo).hasNextPage
    const total=exactPullCount('merged')
    if (total!==undefined) result.mergedPullTotal=total
    let bytes=20*1024, consumed=0
    let valid=true
    const seen=new Set<number>()
    for (const node of rows) {
      const pr=pull(node,true)
      if (!pr || seen.has(pr.number)) { valid=false; continue }
      seen.add(pr.number)
      bytes-=Buffer.byteLength(JSON.stringify(pr))+1
      if (bytes<0) { result.partial=true; break }
      result.pulls.push(pr)
      consumed++
    }
    const more=afterPage===true || consumed<rows.length
    const edges=group.edges
    const after=more && Array.isArray(edges) ? record(edges[consumed-1]).cursor : null
    if (valid && nodeId(repo.id) && nodeId(reply.data.viewer?.id) && total!==undefined &&
        Array.isArray(group.nodes) && rows.length===group.nodes.length && Array.isArray(edges) && edges.length===rows.length &&
        typeof afterPage==='boolean' && (afterPage ? rows.length>0 : window==='merged' || total===rows.length) &&
        (!more || cursor(after)) && !errors.some(({path})=>Array.isArray(path) && path[1]==='merged' &&
          ['edges','pageInfo'].includes(String(path[2])))) {
      result.mergedPage={total,after:cursor(after)?after:null,repositoryId:repo.id,viewerId:reply.data.viewer.id}
    } else result.mergedPageUnavailable=true
  }
  if (window==='merged') { mergedWindow(); return result }
  const connection=record(repo.issues)
  const openIssues=nodes(connection,issueLimit)
  let bytes=40*1024
  let consumed=0
  for (const node of openIssues) {
    const row=issue(node,true)
    if (row) {
      bytes-=Buffer.byteLength(JSON.stringify(row))+1
      if (bytes<0) {result.partial=true; break}
      result.issues.push(row)
    }
    consumed++
  }
  const {totalCount,edges}=connection
  const more=record(connection.pageInfo).hasNextPage
  const needsCursor=more===true || consumed<openIssues.length
  const after=needsCursor && Array.isArray(edges) ? record(edges[consumed-1]).cursor : null
  if (typeof totalCount==='number' && Number.isSafeInteger(totalCount) && totalCount>=openIssues.length)
    result.openIssueTotal=totalCount
  const unique=new Set(openIssues.map(item=>item.number))
  if (nodeId(repo.id) && nodeId(reply.data.viewer?.id) && Array.isArray(connection.nodes) &&
      connection.nodes.length===openIssues.length && unique.size===openIssues.length && openIssues.every(item=>positive(item.number)) &&
      typeof totalCount==='number' && totalCount===result.openIssueTotal && typeof more==='boolean' &&
      (more ? openIssues.length>0 && totalCount>openIssues.length : window==='issues' || totalCount===openIssues.length) &&
      Array.isArray(edges) && edges.length===openIssues.length && (!needsCursor || cursor(after)))
    result.issuePage={total:totalCount,after:cursor(after) ? after : null,repositoryId:repo.id,viewerId:reply.data.viewer.id}
  else if (repo.id!==undefined || totalCount!==undefined || more===true) result.issuePageUnavailable=true
  if (window==='issues') return result
  function pull(node: Node, merged: boolean, closed = false): RepositoryActivity['pulls'][number] | undefined {
    if (!positive(node.number) || typeof node.isDraft !== 'boolean' || !branch(node.baseRefName) ||
        typeof node.headRefOid !== 'string' || !/^[a-f0-9]{40}$/.test(node.headRefOid)) {
      result.partial = true
      return
    }
    const mergedAt=sourceTime(node.mergedAt), closedAt=sourceTime(node.closedAt)
    if (merged ? mergedAt===undefined || mergedAt>result.observedAt : node.mergedAt!=null) {
      result.partial=true
      return
    }
    const closing: number[] = []
    for (const issue of nodes(node.closingIssuesReferences, detailLimit)) {
      const target = record(issue.repository).nameWithOwner
      if (typeof target !== 'string' || !positive(issue.number)) { result.partial = true; continue }
      if (target.toLowerCase() === repository && !closing.includes(issue.number)) closing.push(issue.number)
    }
    const createdAt=sourceTime(node.createdAt)
    const baseStatus = node.mergeable === 'CONFLICTING' || node.mergeStateStatus === 'DIRTY' ? 'conflict' :
      node.mergeStateStatus === 'BEHIND' ? 'behind' : node.mergeStateStatus === 'BLOCKED' ? 'blocked' : undefined
    return {number: node.number, ...updated(node), title: literal(node.title, 256), url: prefix + '/pull/' + node.number,
      ...(createdAt!==undefined && {createdAt}),
      ...(mergedAt!==undefined && {mergedAt}),
      ...(closed && closedAt!==undefined && closedAt<=result.observedAt && {closedAt}),
      ...(typeof node.mergeStateStatus==='string' && {mergeStateStatus:node.mergeStateStatus.slice(0,32)}),
      ...(!merged && baseStatus ? {baseStatus} : {}),
      author: node.author === null ? '' : literal(record(node.author).login, 80),
      head: node.headRefOid, base: node.baseRefName, draft: node.isDraft, merged,
      ...(merged || closed ? {review: node.reviewDecision === null ? 'NONE' : literal(node.reviewDecision, 32)} : summarizeReviews(node)),
      ...summarizeChecks(node), issues: closing}
  }
  const paths = new Map<number, Set<string>>()
  const incompleteBases = new Set<string>()
  function openRow(node:Node) {
    const row = pull(node, false)
    if (!row) return
    const files = record(node.files)
    const names = new Set<string>()
    if (record(files.pageInfo).hasNextPage !== false || !Array.isArray(files.nodes) || files.nodes.length > fileLimit)
      incompleteBases.add(row.base)
    for (const {path} of nodes(files, fileLimit)) {
      if (typeof path !== 'string' || !path || path.length > 4096) {
        incompleteBases.add(row.base)
        result.partial = true
        continue
      }
      names.add(path.normalize('NFC').toLowerCase())
    }
    paths.set(row.number, names)
    return row
  }
  const open=record(repo.open)
  const openTotal=exactPullCount('open')
  if (openTotal!==undefined) result.openPullTotal=openTotal
  const rawOpen=Array.isArray(open.nodes) ? open.nodes.slice(0,openLimit).map(record) : []
  const completeIndex=record(open.pageInfo).hasNextPage===false && Array.isArray(open.nodes) &&
    rawOpen.length===open.nodes.length && (open.totalCount===undefined || openTotal===rawOpen.length) &&
    new Set(rawOpen.map(p=>p.number)).size===rawOpen.length && rawOpen.every(p=>positive(p.number) &&
      branch(p.baseRefName) && typeof p.isDraft==='boolean' && typeof p.headRefOid==='string' && /^[a-f0-9]{40}$/.test(p.headRefOid))
  const candidates=[...(inventory?.details ?? []),...rawOpen]
  if (tracked.size) candidates.sort((a,b)=>Number(tracked.has(b.headRefName as string))-Number(tracked.has(a.headRefName as string)))
  collect(result.pulls,{...open,nodes:Array.isArray(open.nodes) ? candidates : undefined},candidates.length,32*1024,openRow)
  const openPartial=!completeIndex || result.pulls.length!==rawOpen.length
  const completeLinks=rawOpen.every(row=>completePage(row.closingIssuesReferences,detailLimit) &&
    (record(row.closingIssuesReferences).nodes as Node[]).every(link=>positive(record(link).number) && typeof record(record(link).repository).nameWithOwner==='string'))
  const completeIssues=completePage(connection,issueLimit) && connection.totalCount===result.issues.length &&
    result.issues.length===openIssues.length && openIssues.every(row=>completePage(row.labels,detailLimit) && completePage(row.assignees,detailLimit))
  const queueReadError=errors.some(({path})=>!Array.isArray(path) || path.length<2 ||
    (path[1]==='issues' || path[1]==='open') && (path.length<5 ||
      ['number','baseRefName','headRefName','headRepository','assignees','labels','closingIssuesReferences'].includes(String(path[4]))))
  result.queueCoverage=!queueReadError && (openTotal===undefined || openTotal===result.pulls.length) && !openPartial && completeLinks && completeIssues && branch(base) ? 'current' : 'partial'
  // Certify the branch binding here, before the overview truncates its PR window.
  // A fork may use the same branch name. Two PRs can also share one head across different bases.
  const heads = new Map<string,Node[]>()
  const allOpen=inventory?.peers ?? rawOpen
  const byNumber=new Map(result.pulls.map(pr=>[pr.number,pr]))
  let completeHeads = !responsePartial && (completeIndex || !!inventory)
  for (const pr of allOpen) {
    if (pr.isCrossRepository===true && !record(pr.headRepository).nameWithOwner) continue
    const source = record(pr.headRepository).nameWithOwner
    if (typeof source !== 'string' || !branch(pr.headRefName)) { completeHeads=false; continue }
    if (source.toLowerCase() !== repository) {
      const fork=byNumber.get(pr.number as number)
      if (fork && /^[\w.-]+\/[\w.-]+$/.test(source)) {fork.headRepository=source.toLowerCase(); fork.headRefName=pr.headRefName}
      continue
    }
    const matches = heads.get(pr.headRefName) ?? []
    matches.push(pr)
    heads.set(pr.headRefName,matches)
  }
  const mergedHistory=record(repo.goalHistory).nodes
  const closedHistory=record(repo.closedPulls).nodes
  const mergePolicy=gatePolicy(repo.milestoneBase)
  function bindMerge(pr:RepositoryActivity['pulls'][number],raw:Node) {
    Object.assign(pr,pullMergeModel(raw,mergedHistory,allOpen,closedHistory,repository,result.base,result.observedAt,
      pr.base===result.base ? mergePolicy : gatePolicy(undefined),pr,mergeContext))
  }
  function bindHead(pr:RepositoryActivity['pulls'][number],raw:Node,name:string,identified:boolean) {
    pr.headRepository=repository
    pr.headRefName=name
    const references=record(raw.closingIssuesReferences)
    if (identified && completePage(references,detailLimit) && (references.nodes as Node[]).length===0) {
      pr.goalLinkMissing=true
    }
    if (!identified || !completePage(references,detailLimit) ||
        (references.nodes as Node[]).length!==1 || pr.issues.length!==1) return
    pr.branchIssue=pr.issues[0]
    const parentLink=record(raw.goalIssue)
    const parent=parentLink.totalCount===1 && Array.isArray(parentLink.nodes) && parentLink.nodes.length===1
      ? record(parentLink.nodes[0]) : undefined
    if (parent?.state==='OPEN' && parent.number===pr.branchIssue &&
        String(record(parent.repository).nameWithOwner).toLowerCase()===repository) {
      const {completed,total}=record(parent.subIssuesSummary)
      if (positive(total) && typeof completed==='number' && Number.isSafeInteger(completed) && completed>=0 && completed<=total)
        pr.goalChecklist={completed,total}
    }
    const eligible=base===pr.base && raw.mergeable==='MERGEABLE' &&
      ['CLEAN','DRAFT','UNSTABLE'].includes(String(raw.mergeStateStatus)) &&
      ['NONE','APPROVED','COMMENTED'].includes(pr.review) && !pr.baseStatus && verifiedGoalChecks.has(raw)
    if (eligible) pr.goalEligible=true
    const observed=positive(record(raw.commits).totalCount) || !!raw.milestoneCommits
    const stageOnly=observed && !eligible && base===pr.base && raw.mergeable==='MERGEABLE' && pr.baseStatus!=='conflict' &&
      pr.baseStatus!=='behind' && (pr.baseStatus!=='blocked' || pr.review==='REVIEW_REQUIRED' ||
        pr.review==='CHANGES_REQUESTED' || pr.checks==='PENDING' || pr.checks==='FAILURE')
    const milestones=observed ? {policy:gatePolicy(repo.milestoneBase),live:true,stageOnly} : undefined
    const goalNodes=record(raw.goalIssue).nodes
    if (completeHeads && Array.isArray(mergedHistory) && (eligible || stageOnly) && Array.isArray(goalNodes) &&
        goalNodes.length===1 && record(goalNodes[0]).number===pr.branchIssue) {
      const first=pullGoalModel(repository,pr.base,raw,mergedHistory,result.observedAt,true,allOpen,[],milestones)
      const extra=(eligible || first.goalForecastRange) && pr.createdAt && checkpointAge(result.observedAt-pr.createdAt) ? checkpoint : undefined
      const expand=extra || older.length && (first.goalForecastReason==='history' || first.goalForecastReason==='uncertain')
      Object.assign(pr,expand ? pullGoalModel(repository,pr.base,raw,mergedHistory,result.observedAt,true,allOpen,
        extra?.rows ?? older,milestones,extra?.merges) : first)
    }
  }
  for (const [name,matches] of heads) for (const raw of matches) {
    const pr=byNumber.get(raw.number as number)
    if (!pr) continue
    const identified=completeHeads && matches.length===1
    bindHead(pr,raw,name,identified)
    if (identified) bindMerge(pr,raw)
  }
  for (const pr of result.pulls) {
    if (!pr.prMergeForecast && !pr.prMergeForecastReason) pr.prMergeForecastReason='unverified'
  }
  let linkedBudget=16*1024
  for (const {selection,raw} of linked) {
    const pr=pull(raw,false)
    if (!pr) continue
    const {projectId,workspaceId,branch:name}=selection
    bindHead(pr,raw,name,true)
    if (completeHeads) bindMerge(pr,raw)
    else pr.prMergeForecastReason='unverified'
    const selected={projectId,workspaceId,branch:name,pull:compactBranchPull(pr)}
    linkedBudget-=Buffer.byteLength(JSON.stringify(selected))+1
    if (linkedBudget<0) break
    result.verifiedLinkedPulls ??= []
    result.verifiedLinkedPulls.push(selected)
  }
  for (const row of result.pulls) {
    row.overlaps = []
    row.pathsPartial = openPartial || incompleteBases.has(row.base) || responsePartial
    for (const peer of result.pulls) {
      if (peer.base !== row.base || peer.number === row.number) continue
      for (const path of paths.get(row.number)!) {
        if (paths.get(peer.number)!.has(path)) { row.overlaps.push(peer.number); break }
      }
    }
  }
  mergedWindow()
  // Independent bounded windows preserve open work and include recent closing activity.
  const recent = (node:Node) => (updated(node).updatedAt ?? -Infinity) >= result.observedAt - recentActivityMs
  result.closedIssues = []
  result.closedPulls = []
  collect(result.closedIssues,repo.closedIssues,closedLimit,12 * 1024,node=>recent(node) ? issue(node) : undefined)
  collect(result.closedPulls,repo.closedPulls,closedLimit,12 * 1024,node=>recent(node) ? pull(node,false,true) : undefined)
  // The display feeds can truncate independently. Only publish throughput for a
  // complete open scope and two fully covered fortnights of issue history.
  if (!responsePartial && more===false && result.openIssueTotal===result.issues.length &&
      unique.size===result.issues.length && result.issues.every(i=>i.blockedBy && !i.blockersPartial)) {
    const history=completionHistory(record(repo.delivery),record(repo.closedIssues),unique,result.observedAt)
    if (history) result.completionHistory=history
    else if (repo.delivery) result.partial=true
  }
  // Open PRs can wait indefinitely on review or merge. An incomplete PR feed cannot rule that out.
  if (!responsePartial && !openPartial && Array.isArray(record(repo.closedIssues).nodes)) {
    const history = (record(repo.closedIssues).nodes as unknown[]).slice(0,closedLimit).map(record)
    const completeLinks = (open.nodes as Node[]).every(pr=>completePage(record(pr).closingIssuesReferences,detailLimit))
    for (const row of result.issues) {
      const node = openIssues.find(issue=>issue.number===row.number)
      const linked=result.pulls.filter(pr=>!pr.merged && pr.issues.includes(row.number))
      if (!completeLinks || !node || record(node.closedByPullRequestsReferences).totalCount!==linked.length ||
          linked.length>1 || linked.some(pr=>pr.branchIssue!==row.number || !pr.goalEligible)) continue
      const eta = parentCompletionEta(node,history,result.observedAt)
      if (eta !== undefined) row.goalEta = eta
    }
  }
  return result
}

function completionHistory(connection:Node, closedIssues:Node, seen:Set<unknown>, end:number) {
  const more=record(connection.pageInfo).hasNextPage
  const displayMore=record(closedIssues.pageInfo).hasNextPage
  if (!Array.isArray(connection.nodes) || typeof more!=='boolean' || !Array.isArray(closedIssues.nodes)) return
  if (typeof displayMore!=='boolean' || more && !displayMore) return
  if (displayMore && (!closedIssues.nodes.length || !more && connection.nodes.length<=closedIssues.nodes.length)) return
  const start=end-28*dayMs
  // Both aliases describe the same closed issues. Never choose one outcome
  // over a conflicting outcome or count an issue still in the open scope.
  const displayed=new Map<number,Node>()
  let boundary=end
  for (const raw of closedIssues.nodes) {
    const row=record(raw)
    const updated=sourceTime(row.updatedAt)
    if (!positive(row.number) || seen.has(row.number) || displayed.has(row.number) ||
        updated===undefined || updated>boundary) return
    boundary=updated
    displayed.set(row.number,row)
  }
  let previous=0, recent=0, oldest=end
  for (const raw of connection.nodes) {
    const row=record(raw)
    const updated=sourceTime(row.updatedAt), closed=sourceTime(row.closedAt)
    if (!positive(row.number) || seen.has(row.number) || updated===undefined || updated>oldest ||
        closed===undefined || closed>updated) return
    const other=displayed.get(row.number)
    // The shorter page can omit ties at its last update and older rows only.
    if (!other) {
      if (!displayMore || updated>boundary) return
    } else if (other.stateReason!==row.stateReason || sourceTime(other.closedAt)!==closed ||
        sourceTime(other.updatedAt)!==updated) return
    displayed.delete(row.number)
    seen.add(row.number)
    oldest=updated
    if (closed<=start) continue
    if (row.stateReason==='NOT_PLANNED' || row.stateReason==='DUPLICATE') continue
    if (row.stateReason!=='COMPLETED') return
    if (closed>end-14*dayMs) recent++
    else previous++
  }
  // GitHub orders by update, so unseen rows cannot have closed after this bound.
  if (displayed.size || more && oldest>start) return
  return {periodDays:28,previous,recent}
}
