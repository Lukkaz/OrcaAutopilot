import { checkPaths, command } from './policy'

export interface MergeIntent { repository: string; pr: number; head: string; base: string }
export interface MergePolicy {
  mode: 'manual' | 'queue'
  base: string
  checks: { name: string; appId: number; workflowId?: number }[]
  /** Human maintainers, explicitly designated by trusted base-branch policy. */
  humanReviewers: string[]
  sensitivePaths: string[]
  /** Atomically persist intent before enqueue. Return false for any existing intent.
   * Retain across restarts and ambiguous errors. Clear only after operator reconciliation. */
  reserveIntent(intent: MergeIntent): Promise<boolean>
}
export type MergeResult = 'waiting' | 'queued' | 'merged'
type Run = (args: string[]) => Promise<string>
type Rule = {type: string; ruleset_id: number; parameters?: {
  dismiss_stale_reviews_on_push?: boolean; require_last_push_approval?: boolean; required_approving_review_count?: number
  required_status_checks?: {context: string; integration_id: number}[]
}}
type Pr = {
  id: string; state: string; headRefOid: string; baseRefName: string; baseRefOid: string
  author: {login: string}; isDraft: boolean; reviewDecision: string; isCrossRepository: boolean
  mergeQueue: {id: string} | null; mergeQueueEntry: {headCommit: {oid:string}} | null
  changedFiles: number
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
const readPr = 'query($owner:String!,$name:String!,$n:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$n){id state headRefOid baseRefOid baseRefName author{login} isDraft reviewDecision isCrossRepository changedFiles mergeQueue{id} mergeQueueEntry{headCommit{oid}}}}}'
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
  verifyOwnership: () => Promise<unknown>, policy: MergePolicy,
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
    const snapshot = async () => {
      const result = await graph(readPr,'-f','owner='+owner,'-f','name='+name,'-F','n='+pr)
      const row: Pr = result.repository?.pullRequest
      requireFact(row?.id && result.viewer?.login,'PR or viewer unavailable')
      return {row,viewer:String(result.viewer.login).toLowerCase()}
    }
    const intent: MergeIntent = {repository:repository.toLowerCase(),pr,head:expectedHead,base:policy.base}
    await verifyOwnership()
    const {row,viewer} = await snapshot()
    const existing = observed(row,intent)
    if (existing) return existing
    const eligible = (p: Pr) => p.state === 'OPEN' && p.isDraft === false && p.isCrossRepository === false &&
      !!p.mergeQueue?.id && p.mergeQueueEntry === null
    requireFact(eligible(row) && row.author?.login && /^[0-9a-f]{40}$/.test(row.baseRefOid),'Open PR and merge queue required')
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
    const [files,reviews,runs] = await Promise.all([
      api<{filename:string;previous_filename?:string;status:string}[]>('pulls/'+pr+'/files?per_page=100'),
      readReviews(),
      api<{total_count:number;check_runs:{id:number;name:string;details_url:string;head_sha:string;status:string;conclusion:string;app:{id:number;slug:string}}[]}>('commits/'+expectedHead+'/check-runs?filter=latest&per_page=100')
    ])
    requireFact(files.length===row.changedFiles && files.length>0 && files.every(f=>f.filename && (f.status!=='renamed'||f.previous_filename)),'Incomplete changed-file list')
    const paths = files.flatMap(f=>f.previous_filename ? [f.filename,f.previous_filename] : [f.filename])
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
    const [{row:latest,viewer:latestViewer},latestReviews] = await Promise.all([snapshot(),readReviews()])
    requireFact(latestViewer===viewer,'GitHub viewer changed during verification')
    requireFact(matches(latest,intent) && latest.id===row.id && latest.baseRefOid===row.baseRefOid && eligible(latest),'PR changed during verification')
    if (latest.reviewDecision!=='APPROVED' || !independentlyApproved(latestReviews,expectedHead,latestViewer,latest.author.login,policy.humanReviewers)) return 'waiting'
    await verifyOwnership()
    const reserved = await policy.reserveIntent(intent)
    if (reserved) {
      await verifyOwnership()
      try { await graph(enqueue,'-f','pr='+row.id,'-f','head='+expectedHead) }
      catch { /* GitHub may already have accepted this mutation. Reconcile by reading. */ }
    }
    const result = observed((await snapshot()).row,intent)
    requireFact(result,'Merge intent unresolved. Reconcile with GitHub before retrying.')
    return result
  } finally {
    unlock()
    if (locks.get(key)===next) locks.delete(key)
  }
}
