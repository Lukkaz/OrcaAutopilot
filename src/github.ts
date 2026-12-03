export type GhRunner = (args: string[]) => Promise<string>
export const coordinationBranch = 'autopilot/coordination'

export interface ClaimOwner {
  installation: string
  developer: string
  execution: string
  branch: string
}
export interface Claim extends ClaimOwner {
  repository: string
  issue: number
  generation: number
  claimedAt: number
  heartbeatAt: number
  expiresAt: number
  state: 'active' | 'released'
  pr?: number
}
export interface ReadyIssue {
  number: number
  title: string
  url: string
  body: string
  labels: { name: string }[]
}
export interface PullRequest {
  number: number
  url: string
  headRefOid: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
}
export interface PullChecks extends PullRequest {
  reviewDecision: string
  mergeStateStatus: string
  statusCheckRollup: { __typename: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string }[]
}
interface RepoInfo {
  nameWithOwner: string
  defaultBranchRef: { name: string } | null
  viewerPermission: string
  isArchived: boolean
  hasIssuesEnabled: boolean
  mergeCommitAllowed: boolean
  rebaseMergeAllowed: boolean
  squashMergeAllowed: boolean
}
type Observation<T> = { available: true; value: T } | { available: false; reason: string }
async function observe<T>(read: Promise<T>): Promise<Observation<T>> {
  try { return { available: true, value: await read } }
  catch (error) { return { available: false, reason: String(error).slice(0, 500) } }
}
const oidPattern = /^[a-f0-9]{40}$/
const pullFields = 'number,url,headRefOid,state'
const ledgerPath = (issue: number) => `claims/${issue}.json`
const queryHeader = 'query($owner:String!,$name:String!,$ref:String!'
const lookup = queryHeader + '){repository(owner:$owner,name:$name){defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){target{oid}}}}'
const read = 'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Blob{text isTruncated}}}}'
const write = 'mutation($repo:String!,$branch:String!,$oid:GitObjectID!,$path:String!,$content:Base64String!,$message:String!){createCommitOnBranch(input:{branch:{repositoryNameWithOwner:$repo,branchName:$branch},expectedHeadOid:$oid,message:{headline:$message},fileChanges:{additions:[{path:$path,contents:$content}]}}){commit{oid}}}'
function integer(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
}
function validOwner(owner: ClaimOwner) {
  return [owner.installation, owner.developer, owner.execution, owner.branch].every(x => typeof x === 'string' && x.length > 0)
}
function sameOwner(a: Claim, b: Claim) {
  return a.repository === b.repository && a.issue === b.issue && a.generation === b.generation &&
    a.execution === b.execution && a.installation === b.installation && a.branch === b.branch && a.developer === b.developer
}
function encode(value: string) {
  return btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join(''))
}
export class GitHub {
  readonly repository: string
  private readonly gh: GhRunner
  constructor(repository: string, gh: GhRunner) {
    if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Expected GitHub owner/name')
    this.repository = repository
    this.gh = gh
  }
  private async json<T>(args: string[]): Promise<T> {
    return JSON.parse(await this.gh(args)) as T
  }
  private graphql(query: string, fields: Record<string, string>, include = false) {
    const args = ['api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + query]
    for (const [key, value] of Object.entries(fields)) args.push('-f', key + '=' + value)
    if (include) args.push('--include')
    return this.gh(args)
  }
  private variables() {
    const [owner, name] = this.repository.split('/')
    return { owner, name, ref: 'refs/heads/' + coordinationBranch }
  }
  private api(path: string, ...flags: string[]) {
    return ['api', '--hostname', 'github.com', path, ...flags]
  }
  async inspect() {
    const repo = await this.json<RepoInfo>(['repo', 'view', 'github.com/' + this.repository, '--json', 'nameWithOwner,defaultBranchRef,viewerPermission,isArchived,hasIssuesEnabled,mergeCommitAllowed,rebaseMergeAllowed,squashMergeAllowed'])
    const root = 'repos/' + this.repository
    const branch = encodeURIComponent(repo.defaultBranchRef?.name ?? '')
    const [viewer, labels, protection, rules, workflows, instructions] = await Promise.all([
      this.json<{login: string}>(this.api('user')),
      observe(this.json<{name:string}[][]>(this.api(root + '/labels?per_page=100','--paginate','--slurp')).then(pages => pages.flat().map(l => l.name))),
      observe(this.json<{protected:boolean}>(this.api(root + '/branches/' + branch)).then(b => b.protected)),
      observe(this.json<{type:string}[]>(this.api(root + '/rules/branches/' + branch))),
      observe(this.json<{workflows:{name:string;state:string}[]}[]>(this.api(root + '/actions/workflows?per_page=100','--paginate','--slurp')).then(pages => pages.flatMap(p => p.workflows))),
      observe(this.json<{name:string}[]>(this.api(root + '/contents/')).then(rows => rows.map(r => r.name).filter(n => ['AGENTS.md','CLAUDE.md','CONTRIBUTING.md'].includes(n)))),
    ])
    return { repo, viewer: viewer.login, labels, protection, rules, workflows, instructions }
  }
  async readyIssues(label = 'ai:ready'): Promise<ReadyIssue[]> {
    if (!label.trim()) throw new Error('Expected a ready label')
    const pages = await this.json<(ReadyIssue & {pull_request?: unknown; html_url:string})[][]>(this.api(
      `repos/${this.repository}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`, '--paginate','--slurp'))
    return pages.flat().filter(i => !i.pull_request && i.labels.some(l => l.name === label))
      .map(i => ({number:i.number, title:i.title, body:i.body ?? '', url:i.html_url, labels:i.labels})).sort((a,b) => a.number-b.number)
  }
  async initializeCoordination() {
    const result = JSON.parse(await this.graphql(lookup, this.variables()))
    const repo = result.data?.repository
    if (result.errors || !repo?.defaultBranchRef?.target?.oid || repo.defaultBranchRef.name === coordinationBranch) throw new Error('Invalid coordination base')
    if (repo.ref) return
    await this.gh(this.api('repos/' + this.repository + '/git/refs', '-X','POST','-f','ref=refs/heads/' + coordinationBranch,'-f','sha=' + repo.defaultBranchRef.target.oid))
  }
  private async snapshot(issue: number) {
    if (!integer(issue)) throw new Error('Invalid issue number')
    const {owner, name} = this.variables()
    const tip = JSON.parse(await this.graphql(lookup, this.variables()))
    const oid = tip.data?.repository?.ref?.target?.oid
    if (tip.errors || !oidPattern.test(oid)) throw new Error('Coordination head unavailable')
    const raw = await this.graphql(read, {owner,name,expr:oid + ':' + ledgerPath(issue)}, true)
    const separator = /\r?\n\r?\n/.exec(raw)
    if (!separator) throw new Error('Missing GitHub response headers')
    const date = /^date:\s*(.+)$/im.exec(raw.slice(0,separator.index))?.[1]
    const now = Date.parse(date ?? '')
    const response = JSON.parse(raw.slice(separator.index + separator[0].length))
    const repo = response.data?.repository
    if (response.errors || !Number.isFinite(now) || !repo || !('object' in repo)) throw new Error('Coordination record or server time unavailable')
    let claim: Claim | null = null
    if (repo.object !== null) {
      const blob = repo.object
      if (blob?.isTruncated !== false || typeof blob.text !== 'string') throw new Error('Unreadable claim')
      const c: Claim = JSON.parse(blob.text)
      if (!c || !validOwner(c) || c.repository !== this.repository.toLowerCase() || c.issue !== issue || !integer(c.generation) ||
        !integer(c.claimedAt) || !integer(c.heartbeatAt) || !integer(c.expiresAt) || c.heartbeatAt < c.claimedAt || c.expiresAt <= c.heartbeatAt ||
        (c.pr !== undefined && !integer(c.pr)) || !['active','released'].includes(c.state)) throw new Error('Invalid stored claim')
      claim = c
    }
    return { oid: oid as string, now, claim }
  }
  async readClaim(issue: number) { return (await this.snapshot(issue)).claim }
  private async commit(claim: Claim, oid: string) {
    const response = JSON.parse(await this.graphql(write, {repo:this.repository, branch:coordinationBranch, oid, path:ledgerPath(claim.issue),
      content: encode(JSON.stringify(claim)), message: `Autopilot claim #${claim.issue} generation ${claim.generation}`}))
    if (response.errors || !oidPattern.test(response.data?.createCommitOnBranch?.commit?.oid)) throw new Error('Claim write unconfirmed')
    return claim
  }
  private expiry(now: number, ttlMs: number) {
    if (!integer(ttlMs) || ttlMs < 1000 || !Number.isSafeInteger(now + ttlMs)) throw new Error('Invalid lease duration')
    return now + ttlMs
  }
  async acquire(issue: number, owner: ClaimOwner, ttlMs: number, recovered?: Claim) {
    if (!validOwner(owner)) throw new Error('Invalid claim identity')
    const {claim, oid, now} = await this.snapshot(issue)
    if (claim && (claim.execution === owner.execution || claim.branch === owner.branch)) throw new Error('Use a new execution and branch for each acquisition')
    if (claim?.state === 'active' && (claim.expiresAt > now || !recovered || !sameOwner(claim,recovered) || claim.expiresAt !== recovered.expiresAt))
      throw new Error('Claim held or recovery requires confirmed prior execution shutdown')
    return this.commit({...owner, repository:this.repository.toLowerCase(), issue, generation:(claim?.generation ?? 0)+1,
      claimedAt:now, heartbeatAt:now, expiresAt:this.expiry(now,ttlMs), state:'active'},oid)
  }
  private async owned(expected: Claim, allowExpired = false) {
    const snapshot = await this.snapshot(expected.issue)
    const claim = snapshot.claim
    if (!claim || claim.state !== 'active' || !sameOwner(expected,claim) || (!allowExpired && claim.expiresAt <= snapshot.now + 1000))
      throw new Error('Current ownership could not be verified')
    return {...snapshot, claim}
  }
  async verify(expected: Claim) { return (await this.owned(expected)).claim }
  async renew(expected: Claim, ttlMs: number, pr?: number) {
    if (pr !== undefined && !integer(pr)) throw new Error('Invalid PR number')
    const {claim, now, oid} = await this.owned(expected)
    return this.commit({...claim, heartbeatAt:now, expiresAt:this.expiry(now,ttlMs), pr:pr ?? claim.pr},oid)
  }
  async release(expected: Claim) {
    const {claim, oid} = await this.owned(expected,true)
    return this.commit({...claim, state:'released'},oid)
  }
  async findPr(head: string, base: string): Promise<PullRequest | null> {
    const rows = await this.json<(PullRequest & {isCrossRepository:boolean;headRefName:string;baseRefName:string})[]>(['pr','list','-R','github.com/' + this.repository,
      '--head',head,'--base',base,'--state','all','--json',pullFields + ',isCrossRepository,headRefName,baseRefName'])
    return rows.find(r => !r.isCrossRepository && r.headRefName === head && r.baseRefName === base) ?? null
  }
  async createPr(claim: Claim, base: string, title: string, body: string) {
    const existing = await this.findPr(claim.branch,base)
    if (existing) return existing
    await this.verify(claim)
    try {
      await this.gh(this.api('repos/' + this.repository + '/pulls','-X','POST','-f','head=' + claim.branch,'-f','base=' + base,'-f','title=' + title,'-f','body=' + body))
    } catch (error) {
      const found = await this.findPr(claim.branch,base)
      if (found) return found
      throw error
    }
    const created = await this.findPr(claim.branch,base)
    if (!created) throw new Error('PR creation unconfirmed')
    return created
  }
  async checks(pr: number) {
    if (!integer(pr)) throw new Error('Invalid PR number')
    const row = await this.json<PullChecks>(['pr','view',String(pr),'-R','github.com/' + this.repository,'--json',pullFields + ',reviewDecision,mergeStateStatus,statusCheckRollup'])
    if (!Array.isArray(row.statusCheckRollup) || row.statusCheckRollup.length >= 100) throw new Error('Check rollup may be incomplete')
    return row
  }
}
