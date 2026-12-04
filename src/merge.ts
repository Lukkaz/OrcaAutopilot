import { checkPaths, command } from './policy'
import { pathKey } from './merge-admission'

export interface MergeIntent { repository: string; pr: number; head: string; base: string }
export interface MergePolicy {
  mode: 'manual' | 'queue'
  base: string
  checks: { name: string; appId: number; workflowId?: number }[]
  /** Human maintainers, explicitly designated by trusted base-branch policy. */
  humanReviewers: string[]
  sensitivePaths: string[]
  dependencies?: number[]
  identity?: {repositoryId:string;viewerId:string}
  /** Atomically persist intent before enqueue. Return false for any existing intent.
   * Retain across restarts and ambiguous errors. Clear only after operator reconciliation. */
  reserveIntent(intent: MergeIntent, paths: string[]): Promise<boolean>
  confirmIntent?(intent: MergeIntent): Promise<void>
}
export type MergeResult = 'waiting' | 'queueBusy' | 'dependency' | 'queued' | 'merged'
type Run = (args: string[]) => Promise<string>
type Rule = {type: string; ruleset_id: number; parameters?: {
  dismiss_stale_reviews_on_push?: boolean; require_last_push_approval?: boolean; required_approving_review_count?: number
  required_status_checks?: {context: string; integration_id: number}[]
}}
type Pr = {
  id: string; state: string; headRefOid: string; baseRefName: string; baseRefOid: string
  author: {login: string}; isDraft: boolean; reviewDecision: string; isCrossRepository: boolean
  mergeQueue: {id: string; entries?:{pageInfo:{hasNextPage:boolean};nodes:QueueEntry[]}} | null; mergeQueueEntry: {headCommit: {oid:string}} | null
  changedFiles: number
}
type QueueEntry = {headCommit:{oid:string};pullRequest:{baseRefName:string;headRefOid:string;changedFiles:number;
  files:{pageInfo:{hasNextPage:boolean};nodes:{path:string;changeType:string}[]}}}

// The current native queue, including entries created by other tools, sets the
// order. Never assume independence from a truncated list or a hidden rename source.
function queuePathsClear(row:Pr,paths:Set<string>) {
  const entries=row.mergeQueue?.entries
  if (entries?.pageInfo?.hasNextPage!==false || !Array.isArray(entries.nodes)) return false
  return entries.nodes.every(entry=>{
    const pr=entry?.pullRequest, files=pr?.files
    return pr?.baseRefName===row.baseRefName && /^[a-f0-9]{40}$/.test(pr.headRefOid) && pr.headRefOid===entry.headCommit?.oid &&
      files?.pageInfo?.hasNextPage===false && Array.isArray(files.nodes) && files.nodes.length===pr.changedFiles &&
      pr.changedFiles>0 && files.nodes.every(f=>typeof f?.path==='string' && f.path &&
        ['ADDED','REMOVED','DELETED','MODIFIED','CHANGED'].includes(f.changeType) && !paths.has(pathKey(f.path)))
  })
}
type HumanReview = {state:string; commit_id:string; user:{login:string;type:string}}
function independentlyApproved(reviews:HumanReview[], head:string, viewer:string, author:string, reviewers:string[]) {
  requireFact(reviews.length<100,'Incomplete review history')
  return reviews.some((review,i)=>{
    const login = review.user?.login?.toLowerCase()
    return review.state==='APPROVED' && review.commit_id===head && review.user.type==='User' && login!==viewer &&
      login!==author.toLowerCase() && reviewers.some(h=>h.toLowerCase()===login) &&
      !reviews.slice(i+1).some(later=>later.user?.login?.toLowerCase()===login && ['DISMISSED','CHANGES_REQUESTED'].includes(later.state))
  })
}
function readPr(dependencies:number[]) {
  const issues=dependencies.map(n=>'d'+n+':issue(number:'+n+') @include(if:$peers){number state stateReason}').join(' ')
  return `query($owner:String!,$name:String!,$n:Int!,$peers:Boolean!){viewer{id login} repository(owner:$owner,name:$name){id nameWithOwner
    ${issues}
    pullRequest(number:$n){id state headRefOid baseRefOid baseRefName author{login} isDraft reviewDecision isCrossRepository changedFiles
      mergeQueue{id entries(first:20) @include(if:$peers){pageInfo{hasNextPage} nodes{headCommit{oid} pullRequest{
        baseRefName headRefOid changedFiles files(first:100){nodes{path changeType} pageInfo{hasNextPage}}
      }}}} mergeQueueEntry{headCommit{oid}}
    }
  }}`
}
const enqueue = 'mutation($pr:ID!,$head:GitObjectID!){enqueuePullRequest(input:{pullRequestId:$pr,expectedHeadOid:$head,jump:false}){mergeQueueEntry{id}}}'
const locks = new Map<string,Promise<void>>()
function requireFact(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason)
}
function matches(row: Pr, intent: MergeIntent) {
  return row.headRefOid === intent.head && row.baseRefName === intent.base
}
function observed(row: Pr, intent: MergeIntent): MergeResult | undefined {
  requireFact(matches(row,intent),'PR head or base changed')
  if (row.state === 'MERGED') return 'merged'
  if (row.state === 'OPEN' && row.mergeQueueEntry?.headCommit?.oid === intent.head) return 'queued'
}

/**
 * Queue-enabled repositories only. GitHub's merge queue serializes integration across machines.
 * The mutation fences the head and has no administrator bypass. Keep the base branch,
 * rulesets and trusted CI app configuration under administrative control. Treat a returned
 * queued result as pending until a subsequent read observes merged.
 */
export async function mergeEligible(repository: string, pr: number, expectedHead: string,
  verifyOwnership: (baseOid?:string) => Promise<unknown>, policy: MergePolicy,
  run: Run = args => command('gh',args)): Promise<MergeResult> {
  requireFact(policy?.mode === 'queue','Manual merge policy')
  requireFact(/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repository) && Number.isSafeInteger(pr) && pr>0 && /^[0-9a-f]{40}$/.test(expectedHead),'Invalid merge target')
  requireFact(policy.base && policy.checks.length && policy.checks.every(c=>c.name && Number.isSafeInteger(c.appId) && c.appId>0) &&
    policy.humanReviewers.length && policy.humanReviewers.every(login=>/^[a-z0-9-]+$/i.test(login)), 'Trusted checks and human reviewers required')
  const key = repository.toLowerCase() + '/' + policy.base
  const prior = locks.get(key) ?? Promise.resolve()
  let unlock!: () => void
  const next = new Promise<void>(resolve=>{unlock=resolve})
  locks.set(key,next)
  try {
    await prior
    const root = 'repos/' + repository + '/'
    const api = async <T>(path: string): Promise<T> => JSON.parse(await run(['api','--hostname','github.com',root + path]))
    const graph = async (query: string, ...args: string[]) => {
      const response = JSON.parse(await run(['api','--hostname','github.com','graphql','-f','query=' + query,...args]))
      requireFact(!response.errors && response.data,'GitHub GraphQL operation unconfirmed')
      return response.data
    }
    const [owner,name] = repository.split('/')
    const dependencies=policy.dependencies ?? []
    requireFact(dependencies.every(n=>Number.isSafeInteger(n) && n>0),'Invalid merge dependency')
    const query=readPr(dependencies)
    const snapshot = async (peers=true) => {
      const result = await graph(query,'-f','owner='+owner,'-f','name='+name,'-F','n='+pr,'-F','peers='+peers)
      const row: Pr = result.repository?.pullRequest
      requireFact(row?.id && result.viewer?.login,'PR or viewer unavailable')
      if (policy.identity) requireFact(result.viewer.id===policy.identity.viewerId && result.repository.id===policy.identity.repositoryId &&
        result.repository.nameWithOwner?.toLowerCase()===repository.toLowerCase(),'Queue repository or viewer changed')
      const ready=dependencies.every(n=>{
        const issue=result.repository['d'+n]
        return issue?.number===n && issue.state==='CLOSED' && issue.stateReason==='COMPLETED'
      })
      return {row,viewer:String(result.viewer.login).toLowerCase(),ready}
    }
    const intent: MergeIntent = {repository:repository.toLowerCase(),pr,head:expectedHead,base:policy.base}
    requireFact(await verifyOwnership()!==false,'Current ownership could not be verified')
    const {row,viewer,ready} = await snapshot()
    const existing = observed(row,intent)
    if (existing) return existing
    if (!ready) return 'dependency'
    const eligible = (p: Pr) => p.state === 'OPEN' && p.isDraft === false && p.isCrossRepository === false &&
      !!p.mergeQueue?.id && p.mergeQueueEntry === null
    requireFact(eligible(row) && row.author?.login && /^[0-9a-f]{40}$/.test(row.baseRefOid),'Open PR and merge queue required')
    if (row.reviewDecision!=='APPROVED') return 'waiting'
    const files=await api<{filename:string;previous_filename?:string;status:string}[]>('pulls/'+pr+'/files?per_page=100')
    requireFact(files.length===row.changedFiles && files.length>0 && files.every(f=>f.filename && (f.status!=='renamed'||f.previous_filename)),'Incomplete changed-file list')
    const paths = files.flatMap(f=>f.previous_filename ? [f.filename,f.previous_filename] : [f.filename])
    const changed=new Set(paths.map(pathKey))
    if (!queuePathsClear(row,changed)) return 'queueBusy'
    const rules = await api<Rule[]>('rules/branches/' + encodeURIComponent(policy.base))
    const required = rules.filter(r=>['pull_request','merge_queue','required_status_checks'].includes(r.type))
    requireFact(required.some(r=>r.type==='merge_queue') && required.some(r=>r.type==='pull_request' &&
      r.parameters?.dismiss_stale_reviews_on_push === true && r.parameters.require_last_push_approval === true &&
      Number(r.parameters.required_approving_review_count)>=1),'Missing enforced queue and independent approval protections')
    for (const id of new Set(required.map(r=>r.ruleset_id))) {
      requireFact(Number.isSafeInteger(id) && id>0,'Missing ruleset identity')
      const detail = await api<{id:number;enforcement:string;bypass_actors:unknown[]}>('rulesets/'+id)
      requireFact(detail.id===id && detail.enforcement==='active' && Array.isArray(detail.bypass_actors) && !detail.bypass_actors.length,'Ruleset bypass or incomplete visibility')
    }
    const enforced = required.filter(r=>r.type==='required_status_checks').flatMap(r=>r.parameters?.required_status_checks ?? [])
    requireFact(policy.checks.every(c=>enforced.some(e=>e.context===c.name && e.integration_id===c.appId)) &&
      enforced.every(e=>policy.checks.some(c=>e.context===c.name && e.integration_id===c.appId)),
      'Trusted CI identities differ from enforced checks on the target branch')
    const readReviews = () => api<HumanReview[]>('pulls/'+pr+'/reviews?per_page=100')
    const [reviews,runs] = await Promise.all([
      readReviews(),
      api<{total_count:number;check_runs:{id:number;name:string;details_url:string;head_sha:string;status:string;conclusion:string;app:{id:number;slug:string}}[]}>('commits/'+expectedHead+'/check-runs?filter=latest&per_page=100')
    ])
    checkPaths(paths)
    requireFact(!paths.some(path=>policy.sensitivePaths.some(p=>path.toLowerCase()===p.toLowerCase() || path.toLowerCase().startsWith(p.toLowerCase()+'/'))),'Protected path requires manual merge')
    if (row.reviewDecision!=='APPROVED' || !independentlyApproved(reviews,expectedHead,viewer,row.author.login,policy.humanReviewers)) return 'waiting'
    requireFact(runs.total_count===runs.check_runs.length && policy.checks.every(c=>{
      const hits = runs.check_runs.filter(r=>r.name===c.name)
      return hits.length===1 && hits[0].head_sha===expectedHead && hits[0].app?.id===c.appId &&
        hits[0].status==='completed' && hits[0].conclusion==='success'
    }),'Trusted CI run missing, ambiguous or unsuccessful')
    for (const c of policy.checks) {
      const check = runs.check_runs.find(r=>r.name===c.name)!
      if (check.app.slug!=='github-actions' && check.app.id!==15368 && c.workflowId===undefined) continue
      requireFact(Number.isSafeInteger(c.workflowId) && Number(c.workflowId)>0,'Pin the GitHub Actions workflow identity')
      const link = new URL(check.details_url)
      const jobPath = /^\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(link.pathname)
      requireFact(link.origin==='https://github.com' && jobPath?.[1].toLowerCase()===repository.toLowerCase(),'Invalid GitHub Actions job identity')
      const [workflow,job] = await Promise.all([
        api<{workflow_id:number;head_sha:string;event:string;conclusion:string}>('actions/runs/'+jobPath[2]),
        api<{run_id:number;head_sha:string;check_run_url:string;conclusion:string}>('actions/jobs/'+jobPath[3])
      ])
      const checkUrl = 'https://api.github.com/repos/'+repository+'/check-runs/'+check.id
      requireFact(workflow.workflow_id===c.workflowId && workflow.head_sha===expectedHead && workflow.event==='pull_request' &&
        workflow.conclusion==='success' && job.head_sha===expectedHead && String(job.run_id)===jobPath[2] &&
        job.check_run_url?.toLowerCase()===checkUrl.toLowerCase() && job.conclusion==='success','GitHub Actions workflow or job did not match the trusted run')
    }
    const [{row:latest,viewer:latestViewer,ready:stillReady},latestReviews] = await Promise.all([snapshot(),readReviews()])
    requireFact(latestViewer===viewer,'GitHub viewer changed during verification')
    requireFact(matches(latest,intent) && latest.id===row.id && eligible(latest),'PR changed during verification')
    if (latest.baseRefOid!==row.baseRefOid || latest.mergeQueue?.id!==row.mergeQueue?.id) return 'queueBusy'
    if (!stillReady) return 'dependency'
    if (!queuePathsClear(latest,changed)) return 'queueBusy'
    if (latest.reviewDecision!=='APPROVED' || !independentlyApproved(latestReviews,expectedHead,latestViewer,latest.author.login,policy.humanReviewers)) return 'waiting'
    if (await verifyOwnership(latest.baseRefOid)===false) return 'queueBusy'
    const reserved = await policy.reserveIntent(intent,[...changed])
    let acknowledged=false
    if (reserved) {
      requireFact(await verifyOwnership(latest.baseRefOid)!==false,'Reserved merge intent needs reconciliation after the base changed')
      try {
        const response=await graph(enqueue,'-f','pr='+row.id,'-f','head='+expectedHead)
        acknowledged=!!response.enqueuePullRequest?.mergeQueueEntry?.id
      }
      catch { /* GitHub may already have accepted this mutation. Reconcile by reading. */ }
    }
    const result = observed((await snapshot(false)).row,intent)
    requireFact(result,'Merge intent unresolved. Reconcile with GitHub before retrying.')
    if (acknowledged && result==='queued' && policy.confirmIntent) {
      try { await policy.confirmIntent(intent) }
      catch { /* Keep the original reservation on uncertainty. A later verified merge releases the scope. */ }
    }
    return result
  } finally {
    unlock()
    if (locks.get(key)===next) locks.delete(key)
  }
}
