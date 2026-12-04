import { sourceTime } from './activity-time.ts'
import { parseSharedStage, type StageSample } from './shared-stage.ts'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import type { MergeIntent } from './merge'
import { pathKey } from './merge-admission.ts'
import { requireClaimPaths, validClaimPaths } from './metadata.ts'
import { parseWorkflowLabels, type WorkflowLabels } from './labels.ts'
export type GhRunner = (args: string[]) => Promise<string>
export const coordinationBranch = 'autopilot/coordination'

export interface AcquisitionAttempt { head:string; generation:number }
export class ScopeContention extends Error {}
export class MergeReservationContention extends Error {}
export function acquisitionExcluded(attempt:AcquisitionAttempt, head:string, claim:Claim|null, execution:string) {
  // A different head closes the original CAS. The next generation can only have one winner.
  return head !== attempt.head && (!claim || claim.generation < attempt.generation ||
    (claim.generation === attempt.generation && claim.execution !== execution))
}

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
  maxConcurrency?: number
  allowedPaths?: string[]
  pr?: number
}
export interface ReadyIssue {
  updatedAt?: number
  number: number
  title: string
  url: string
  body: string
  labels: { name: string }[]
}
export interface PullRequest {
  isDraft: boolean
  number: number
  url: string
  headRefOid: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
}
export interface PullChecks extends PullRequest {
  createdAt?: string
  changedFiles?: number
  files?: {path:string}[]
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
const claimFields = new Set(['installation','developer','execution','branch','repository','issue','generation','claimedAt','heartbeatAt','expiresAt','state','pr','maxConcurrency','allowedPaths'])
const pullFields = 'number,url,headRefOid,state,isDraft'
export function checksPassed(pr: PullChecks, required: string[]) {
  return required.length>0 && required.every(name=>pr.statusCheckRollup.some(x=>(x.name ?? x.context)===name)) &&
    pr.statusCheckRollup.every(x=>x.conclusion==='SUCCESS' || x.state==='SUCCESS')
}
const ledgerPath = (issue: number) => `claims/${issue}.json`
const queryHeader = 'query($owner:String!,$name:String!,$ref:String!'
const lookup = queryHeader + '){repository(owner:$owner,name:$name){defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){target{oid}}}}'
const lookupOwned = queryHeader + ',$path:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} ref(qualifiedName:$ref){target{oid ... on Commit{file(path:$path){object{... on Blob{text isTruncated}}}}}}}}'
const read = 'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Blob{text isTruncated}}}}'
function writeFiles(additional:string[]=[]) {
  const additions=['{path:$path,contents:$content}',...additional].join(',')
  return 'mutation($repo:String!,$branch:String!,$oid:GitObjectID!,$path:String!,$content:Base64String!,$message:String!){createCommitOnBranch(input:{branch:{repositoryNameWithOwner:$repo,branchName:$branch},expectedHeadOid:$oid,message:{headline:$message},fileChanges:{additions:['+additions+']}}){commit{oid}}}'
}
const write = writeFiles()
const writeStage = 'mutation($repo:String!,$branch:String!,$oid:GitObjectID!,$path:String!,$content:Base64String!,$stagePath:String!,$stageContent:Base64String!,$effortPath:String!,$effortContent:Base64String!,$message:String!){createCommitOnBranch(input:{branch:{repositoryNameWithOwner:$repo,branchName:$branch},expectedHeadOid:$oid,message:{headline:$message},fileChanges:{additions:[{path:$path,contents:$content},{path:$stagePath,contents:$stageContent},{path:$effortPath,contents:$effortContent}]}}){commit{oid}}}'
function coordinationHead(response:{errors?:unknown;data?:{repository?:{defaultBranchRef?:{name:string};ref?:{target?:{oid:string}}}}}):string {
  const repo=response.data?.repository
  if (!repo?.defaultBranchRef?.name || repo.defaultBranchRef.name===coordinationBranch) throw new Error('Invalid coordination base')
  const oid=repo.ref?.target?.oid
  if (response.errors || !oid || !oidPattern.test(oid)) throw new Error('Coordination head unavailable')
  return oid
}
function datedResponse(raw:string) {
  const separator = /\r?\n\r?\n/.exec(raw)
  if (!separator) throw new Error('Missing GitHub response headers')
  const date = /^date:\s*(.+)$/im.exec(raw.slice(0,separator.index))?.[1]
  const now = Date.parse(date ?? '')
  const response = JSON.parse(raw.slice(separator.index + separator[0].length))
  if (response.errors || !Number.isFinite(now)) throw new Error('Coordination record or server time unavailable')
  return {response,now}
}
function integer(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
}
function validOwner(owner: ClaimOwner) {
  return [owner.installation, owner.developer, owner.execution, owner.branch].every(x => typeof x === 'string' && x.length > 0 && x.length<=1024)
}
function parseClaim(blob: {isTruncated?: boolean; text?: string}, repository: string, issue: number): Claim {
  if (blob?.isTruncated!==false || typeof blob.text!=='string' || blob.text.length>16384) throw new Error('Unreadable claim')
  const c: Claim = JSON.parse(blob.text)
  if (!c || Object.keys(c).some(key=>!claimFields.has(key)) || !validOwner(c) || c.repository!==repository.toLowerCase() || c.issue!==issue || !integer(c.generation) ||
    !integer(c.claimedAt) || !integer(c.heartbeatAt) || !integer(c.expiresAt) || c.heartbeatAt<c.claimedAt || c.expiresAt<=c.heartbeatAt ||
    (c.maxConcurrency!==undefined && (!integer(c.maxConcurrency) || c.maxConcurrency>30)) ||
    (c.allowedPaths!==undefined && !validClaimPaths(c.allowedPaths)) ||
    (c.pr!==undefined && !integer(c.pr)) || !['active','released'].includes(c.state)) throw new Error('Invalid stored claim')
  return c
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
    const pages = await this.json<(ReadyIssue & {pull_request?: unknown; html_url:string; updated_at?:string})[][]>(this.api(
      `repos/${this.repository}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`, '--paginate','--slurp'))
    return pages.flat().filter(i => !i.pull_request && i.labels.some(l => l.name === label))
      .map(i => ({number:i.number, title:i.title, body:i.body ?? '', updatedAt:sourceTime(i.updated_at), url:i.html_url, labels:i.labels})).sort((a,b) => a.number-b.number)
  }
  async syncWorkflowLabel(issue: number, repositoryId: string, ready: string, labels: WorkflowLabels,
    stage: keyof WorkflowLabels, authorize: ()=>Promise<void>) {
    const managed=Object.values(parseWorkflowLabels(labels,ready)).map(n=>n.toLowerCase())
    const desired=labels[stage]
    if (!integer(issue) || !repositoryId || !desired) throw new Error('Invalid label sync target')
    const {owner,name}=this.variables()
    // Use existing node IDs so a missing definition can never be created as a side effect.
    const query='query($owner:String!,$name:String!,$issue:Int!,$desired:String!){repository(owner:$owner,name:$name){id label(name:$desired){id name} issue(number:$issue){id number labels(first:100){nodes{id name} pageInfo{hasNextPage}}}}}'
    const inspect=async()=>{
      const response=await this.json<{errors?:unknown;data?:{repository:{id:string;label:{id:string;name:string}|null;issue:{
        id:string;number:number;labels:{nodes:{id:string;name:string}[];pageInfo:{hasNextPage:boolean}}}|null}}}>(
        ['api','--hostname','github.com','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name,'-F','issue='+issue,'-f','desired='+desired])
      const repo=response.data?.repository, row=repo?.issue, def=repo?.label
      if(response.errors || repo?.id!==repositoryId || !row?.id || row.number!==issue || !def?.id || def.name!==desired ||
        row.labels?.pageInfo?.hasNextPage!==false || !Array.isArray(row.labels.nodes)) throw new Error('Missing label definition, changed repository, or incomplete issue labels')
      if (!row.labels.nodes.some(l=>l.name.toLowerCase()===ready.toLowerCase())) throw new Error('Ready designation removed')
      return {row,def}
    }
    const mutate=async(action:'addLabelsToLabelable'|'removeLabelsFromLabelable',id:string,labelId:string)=>{
      await authorize()
      const query='mutation($issue:ID!,$label:ID!){'+action+'(input:{labelableId:$issue,labelIds:[$label]}){labelable{... on Issue{id}}}}'
      const result=JSON.parse(await this.graphql(query,{issue:id,label:labelId}))
      if(result.errors || result.data?.[action]?.labelable?.id!==id) throw new Error('Workflow label mutation unconfirmed')
    }
    const {row,def}=await inspect()
    if(!row.labels.nodes.some(l=>l.id===def.id)) await mutate('addLabelsToLabelable',row.id,def.id)
    for(const label of row.labels.nodes.filter(l=>l.id!==def.id && managed.includes(l.name.toLowerCase()))) {
      const fresh=await inspect()
      if (fresh.row.id!==row.id || fresh.def.id!==def.id || !fresh.row.labels.nodes.some(l=>l.id===def.id))
        throw new Error('Issue or desired status label changed')
      if(fresh.row.labels.nodes.some(l=>l.id===label.id && l.name===label.name)) await mutate('removeLabelsFromLabelable',row.id,label.id)
    }
  }
  async initializeCoordination() {
    const result = JSON.parse(await this.graphql(lookup, this.variables()))
    const repo = result.data?.repository
    if (result.errors || !repo?.defaultBranchRef?.target?.oid || repo.defaultBranchRef.name === coordinationBranch) throw new Error('Invalid coordination base')
    if (repo.ref) return
    await this.gh(this.api('repos/' + this.repository + '/git/refs', '-X','POST','-f','ref=refs/heads/' + coordinationBranch,'-f','sha=' + repo.defaultBranchRef.target.oid))
  }
  async claimSnapshot(issue: number) {
    if (!integer(issue)) throw new Error('Invalid issue number')
    const {owner, name} = this.variables()
    const tip = JSON.parse(await this.graphql(lookup, this.variables()))
    const oid = coordinationHead(tip)
    const raw = await this.graphql(read, {owner,name,expr:oid + ':' + ledgerPath(issue)}, true)
    const {response,now} = datedResponse(raw)
    const repo = response.data?.repository
    if (!repo || !('object' in repo)) throw new Error('Coordination record unavailable')
    const claim = repo.object===null ? null : parseClaim(repo.object,this.repository,issue)
    return {oid,now,claim}
  }
  async readClaim(issue: number) { return (await this.claimSnapshot(issue)).claim }
  private async commit(claim: Claim, oid: string, sample?: StageSample) {
    delete claim.maxConcurrency
    const record=JSON.stringify(claim)
    if (!integer(claim.generation) || new TextEncoder().encode(record).length>16384) throw new Error('Invalid or oversized claim write')
    const additions:Record<string,string> = {}
    if (sample) {
      const stage = parseSharedStage({...sample,version:1,issue:claim.issue,generation:claim.generation,
        execution:claim.execution,at:claim.heartbeatAt},claim)
      if (!stage) throw new Error('Unsupported task stage report')
      // Older clients accept only the original stage keys. Binding the estimate to this Git blob
      // prevents reuse after a legacy writer replaces it, even within the same heartbeat second.
      const {effort,eta,effortState,...legacyStage}=stage
      const stageText=JSON.stringify(legacyStage,null,2)+'\n'
      const stageOid=createHash('sha1').update('blob '+Buffer.byteLength(stageText)+'\0'+stageText).digest('hex')
      additions.stagePath = 'progress/'+claim.issue+'.json'
      additions.stageContent = encode(stageText)
      additions.effortPath = 'progress/'+claim.issue+'.effort.json'
      additions.effortContent = encode(JSON.stringify(effort ? {version:1,stageOid,effort,eta,effortState} : null))
    }
    const response = JSON.parse(await this.graphql(sample ? writeStage : write, {...additions,repo:this.repository, branch:coordinationBranch, oid, path:ledgerPath(claim.issue),
      content: encode(record), message: `Autopilot claim #${claim.issue} generation ${claim.generation}`}))
    if (response.errors || !oidPattern.test(response.data?.createCommitOnBranch?.commit?.oid)) throw new Error('Claim write unconfirmed')
    return claim
  }
  private expiry(now: number, ttlMs: number) {
    if (!integer(ttlMs) || ttlMs < 1000 || !Number.isSafeInteger(now + ttlMs)) throw new Error('Invalid lease duration')
    return now + ttlMs
  }
  // Older writers publish their admission policy on active leases. Respect it until upgrade or release.
  // Trees, blobs and the mutation precondition all refer to the same immutable snapshot.
  private async activeIssues(head: string) {
    const {owner,name} = this.variables()
    const lookupTree = 'query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){__typename oid}}}'
    const result = JSON.parse(await this.graphql(lookupTree,{owner,name,expr:head+':claims'}))
    const repo=result.data?.repository
    if (result.errors || !repo || !('object' in repo)) throw new Error('Incomplete claim directory lookup')
    const active=new Map<number, Claim>()
    let legacyLimit: number | undefined
    if (repo.object===null) return {active,legacyLimit}
    if (repo.object.__typename!=='Tree' || !oidPattern.test(repo.object.oid)) throw new Error('Invalid claim directory')
    const tree = await this.json<{sha:string;truncated:boolean;tree:{path:string;mode:string;type:string;sha:string;size:number}[]}>(
      this.api('repos/'+this.repository+'/git/trees/'+repo.object.oid))
    if (tree.sha!==repo.object.oid || tree.truncated!==false || !Array.isArray(tree.tree))
      throw new Error('Incomplete claim directory')
    const issues=new Set<number>()
    const entries=tree.tree.map(entry=>{
      const issue=Number(/^([1-9]\d*)\.json$/.exec(entry.path)?.[1])
      if (!integer(issue) || issues.has(issue) || entry.type!=='blob' || entry.mode!=='100644' ||
        !oidPattern.test(entry.sha) || !integer(entry.size) || entry.size>16384) throw new Error('Invalid claim directory entry')
      issues.add(issue)
      return {issue,sha:entry.sha,size:entry.size}
    })
    for (let start=0;start<entries.length;start+=25) {
      const batch=entries.slice(start,start+25)
      const fields=batch.map(({sha},i)=>`c${i}:object(oid:"${sha}"){... on Blob{oid byteSize text isTruncated}}`).join(' ')
      const response=JSON.parse(await this.graphql('query($owner:String!,$name:String!){repository(owner:$owner,name:$name){'+fields+'}}',{owner,name}))
      if (response.errors || !response.data?.repository) throw new Error('Incomplete claim batch')
      for (const [i,entry] of batch.entries()) {
        const blob=response.data.repository['c'+i]
        if (blob?.oid!==entry.sha || blob.byteSize!==entry.size) throw new Error('Incomplete claim blob')
        const claim=parseClaim(blob,this.repository,entry.issue)
        if (claim.state==='active') {
          active.set(entry.issue,claim)
          if (claim.maxConcurrency !== undefined) legacyLimit=Math.min(legacyLimit ?? claim.maxConcurrency,claim.maxConcurrency)
        }
      }
    }
    return {active,legacyLimit}
  }
  async acquire(issue: number, owner: ClaimOwner, ttlMs: number, recovered?: Claim,
    beforeCommit?:(attempt:AcquisitionAttempt)=>Promise<void>, scope?: {allowedPaths?:string[]}) {
    if (!validOwner(owner)) throw new Error('Invalid claim identity')
    const paths = scope && requireClaimPaths(scope.allowedPaths)
    const {claim, oid, now} = await this.claimSnapshot(issue)
    if (claim && (claim.execution === owner.execution || claim.branch === owner.branch)) throw new Error('Use a new execution and branch for each acquisition')
    if (claim?.state === 'active' && (claim.expiresAt > now || !recovered || !sameOwner(claim,recovered) || claim.expiresAt !== recovered.expiresAt))
      throw new Error('Claim held or recovery requires confirmed prior execution shutdown')
    const {active,legacyLimit}=await this.activeIssues(oid)
    if (active.has(issue)!==(claim?.state==='active')) throw new Error('Inconsistent claim snapshot')
    if (!active.has(issue) && legacyLimit !== undefined && active.size>=legacyLimit) throw new Error('Waiting for older client claim policy')
    const requested = paths?.map(path => path.toLowerCase())
    for (const peer of active.values()) {
      // Expiry alone does not establish that the peer stopped. Same-issue recovery was fenced above.
      if (peer.issue === issue || (!requested && !peer.allowedPaths)) continue
      if (!requested || !peer.allowedPaths)
        throw new ScopeContention('Waiting for release of issue #' + peer.issue + ' because one claim has no path scope')
      for (const path of peer.allowedPaths) {
        const held = path.toLowerCase()
        if (requested.some(p => p === held || p.startsWith(held + '/') || held.startsWith(p + '/')))
          throw new ScopeContention('Waiting for release of issue #' + peer.issue + ' with overlapping path ' + path)
      }
    }
    const generation = (claim?.generation ?? 0)+1
    const attempt = {head:oid,generation}
    const {installation,developer,execution,branch} = owner
    const proposed:Claim = {installation,developer,execution,branch,repository:this.repository.toLowerCase(),issue,generation,
      ...(paths ? {allowedPaths:paths} : {}),claimedAt:now,heartbeatAt:now,expiresAt:this.expiry(now,ttlMs),state:'active'}
    // Leave room for a later PR binding and reject locally before journaling a possible remote write.
    if (paths && Buffer.byteLength(JSON.stringify({...proposed,pr:Number.MAX_SAFE_INTEGER})) > 16384)
      throw new Error('Shorten Allowed paths to fit the 16 KiB claim and renew the ready designation')
    await beforeCommit?.(attempt)
    try {
      return await this.commit(proposed,oid)
    } catch (error) {
      const after = await this.claimSnapshot(issue)
      if (acquisitionExcluded(attempt,after.oid,after.claim,owner.execution))
        throw new Error('Coordination head changed before acquisition')
      throw error
    }
  }
  private async owned(expected: Claim, allowExpired = false) {
    if (!integer(expected.issue)) throw new Error('Invalid issue number')
    // Existing leases have a file. Read it directly from the ref target so its CAS oid
    // and server time come from the same fresh response, including before every write.
    const raw=await this.graphql(lookupOwned,{...this.variables(),path:ledgerPath(expected.issue)},true)
    const {response,now}=datedResponse(raw)
    const oid=coordinationHead(response)
    const blob=response.data.repository.ref.target.file?.object
    const claim=blob ? parseClaim(blob,this.repository,expected.issue) : null
    if (!claim || claim.state !== 'active' || !sameOwner(expected,claim) || (!allowExpired && claim.expiresAt <= now + 1000))
      throw new Error('Current ownership could not be verified')
    return {oid,now,claim}
  }
  async verify(expected: Claim) { return (await this.owned(expected)).claim }
  // Each changed path (both sides of a rename) has a persistent pointer to its
  // last reservation on this base. Read only this PR's paths at the pinned tip.
  // A different checkout may have reserved them before GitHub shows its entry.
  private async checkMergePaths(oid:string, base:string, markers:string[]) {
    const {owner,name}=this.variables()
    const peers=new Map<string,MergeIntent>()
    for (let offset=0;offset<markers.length;offset+=25) {
      const batch=markers.slice(offset,offset+25)
      const files=batch.map((path,i)=>`s${i}:object(expression:"${oid}:${path}"){... on Blob{text isTruncated}}`).join(' ')
      const query='query($owner:String!,$name:String!,$oid:GitObjectID!){repository(owner:$owner,name:$name){tip:object(oid:$oid){oid} '+files+'}}'
      const result=JSON.parse(await this.graphql(query,{owner,name,oid}))
      const repo=result.data?.repository
      if (result.errors || repo?.tip?.oid!==oid) throw new Error('Incomplete merge scope snapshot')
      for (let i=0;i<batch.length;i++) {
        const blob=repo['s'+i]
        if (blob===null) continue
        if (blob?.isTruncated!==false || typeof blob.text!=='string' || blob.text.length>8192)
          throw new Error('Unreadable merge scope reservation')
        const peer:MergeIntent=JSON.parse(blob.text)
        if (!peer || peer.repository!==this.repository.toLowerCase() || peer.base!==base || !integer(peer.pr) || !oidPattern.test(peer.head))
          throw new Error('Invalid merge scope reservation')
        peers.set(peer.pr+'/'+peer.head,peer)
      }
    }
    const pending=[...peers.values()]
    for (let offset=0;offset<pending.length;offset+=25) {
      const batch=pending.slice(offset,offset+25)
      // An operator may have reconciled and removed an ambiguous original
      // receipt. Check that removal at the same tip used by the upcoming CAS.
      const prs=batch.map((p,i)=>`p${i}:pullRequest(number:${p.pr}){number state headRefOid baseRefName mergeQueueEntry{id}}`).join(' ')
      const receipts=batch.map((p,i)=>`r${i}:object(expression:"${oid}:merge-intents/${p.pr}/${p.head}.json"){... on Blob{text isTruncated}}`).join(' ')
      const query='query($owner:String!,$name:String!,$oid:GitObjectID!){repository(owner:$owner,name:$name){tip:object(oid:$oid){oid} '+prs+' '+receipts+'}}'
      const result=JSON.parse(await this.graphql(query,{owner,name,oid}))
      const repo=result.data?.repository
      if (result.errors || repo?.tip?.oid!==oid) throw new Error('Incomplete peer merge reservation proof')
      for (const [i,peer] of batch.entries()) {
        const receipt=repo['r'+i]
        if (receipt===null) continue
        if (receipt?.isTruncated!==false || typeof receipt.text!=='string' || receipt.text.length>8192)
          throw new Error('Unreadable peer merge intent')
        const record=JSON.parse(receipt.text)
        if (record?.repository!==peer.repository || record.base!==base || record.pr!==peer.pr || record.head!==peer.head)
          throw new Error('Peer merge intent identity changed')
        const pr=repo['p'+i]
        if (pr?.number===peer.pr && (pr.state==='MERGED' || (pr.state==='CLOSED' && record.confirmed===true &&
            pr.headRefOid===peer.head && pr.baseRefName===base && pr.mergeQueueEntry===null))) continue
        throw new MergeReservationContention('Waiting for merge reservation of PR #'+peer.pr)
      }
    }
  }
  async confirmMergeIntent(expected:Claim,intent:MergeIntent) {
    const {claim,oid}=await this.owned(expected)
    if (intent.repository!==claim.repository || intent.pr!==claim.pr || !oidPattern.test(intent.head))
      throw new Error('Merge confirmation does not match the owned PR')
    const path=`merge-intents/${intent.pr}/${intent.head}.json`
    const {owner,name}=this.variables()
    const result=JSON.parse(await this.graphql(read,{owner,name,expr:oid+':'+path}))
    const blob=result.data?.repository?.object
    if (result.errors || blob?.isTruncated!==false || typeof blob.text!=='string' || blob.text.length>8192)
      throw new Error('Merge confirmation has no readable intent')
    const record=JSON.parse(blob.text)
    if (record?.repository!==intent.repository || record.base!==intent.base || record.head!==intent.head || record.pr!==intent.pr ||
        record.issue!==claim.issue || record.generation!==claim.generation || record.execution!==claim.execution)
      throw new Error('Merge reservation changed before confirmation')
    if (record.confirmed===true) return
    const response=JSON.parse(await this.graphql(write,{repo:this.repository,branch:coordinationBranch,oid,path,
      content:encode(JSON.stringify({...record,confirmed:true})),message:`Confirm merge queue entry for PR #${intent.pr}`}))
    if (response.errors || !oidPattern.test(response.data?.createCommitOnBranch?.commit?.oid)) throw new Error('Merge confirmation unverified')
  }
  async reserveMergeIntent(expected: Claim, intent: MergeIntent, paths:string[]): Promise<boolean> {
    const {claim,oid,now} = await this.owned(expected)
    if (intent.repository!==claim.repository || intent.pr!==claim.pr || !integer(intent.pr) ||
        !intent.base || !oidPattern.test(intent.head)) throw new Error('Merge intent does not match the owned PR')
    const path = `merge-intents/${intent.pr}/${intent.head}.json`
    const {owner,name} = this.variables()
    const exists=async(tip:string)=>{
      const existing = JSON.parse(await this.graphql(read,{owner,name,expr:tip + ':' + path}))
      const repo = existing.data?.repository
      if (existing.errors || !repo || !('object' in repo)) throw new Error('Merge intent lookup unconfirmed')
      return repo.object!==null
    }
    if (await exists(oid)) return false
    if (!paths?.length || paths.length>200 || paths.some(p=>typeof p!=='string' || !p || p.length>4096))
      throw new Error('Incomplete changed paths for merge reservation')
    const markers=[...new Set(paths.map(p=>'merge-scopes/'+createHash('sha256')
      .update(JSON.stringify([intent.base,pathKey(p)])).digest('hex')))].sort()
    await this.checkMergePaths(oid,intent.base,markers)
    const record = {...intent,issue:claim.issue,generation:claim.generation,execution:claim.execution,reservedAt:now}
    try {
      // One expected-head transaction creates the old-format intent plus all
      // markers. A loser retries from the new tip and sees the winning scope.
      const mutation=writeFiles(markers.map(marker=>`{path:"${marker}",contents:$content}`))
      const result = JSON.parse(await this.graphql(mutation,{repo:this.repository,branch:coordinationBranch,oid,path,
        content:encode(JSON.stringify(record)),message:`Reserve merge for PR #${intent.pr} at ${intent.head}`}))
      if (result.errors || !oidPattern.test(result.data?.createCommitOnBranch?.commit?.oid)) throw new Error('Merge reservation unconfirmed')
      return true
    } catch (error) {
      // A competing heartbeat or reservation can advance the ledger. Only a
      // different tip with the intent still absent proves this CAS was excluded.
      const latest=await this.owned(expected)
      if (latest.oid!==oid && !await exists(latest.oid)) throw new MergeReservationContention('Coordination head changed before merge reservation')
      throw error
    }
  }
  async renew(expected: Claim, ttlMs: number, pr?: number, sample?: StageSample) {
    if (pr !== undefined && !integer(pr)) throw new Error('Invalid PR number')
    const {claim, now, oid} = await this.owned(expected)
    if (claim.pr !== undefined && pr !== undefined && pr !== claim.pr) throw new Error('Claim already bound to a different PR')
    return this.commit({...claim, heartbeatAt:now, expiresAt:this.expiry(now,ttlMs), pr:pr ?? claim.pr},oid,sample)
  }
  async release(expected: Claim) {
    const {claim, oid} = await this.owned(expected,true)
    return this.commit({...claim, state:'released'},oid)
  }
  async findPr(head: string, base: string): Promise<PullRequest | null> {
    const rows = await this.json<(PullRequest & {isCrossRepository:boolean;headRefName:string;baseRefName:string})[]>(['pr','list','-R','github.com/' + this.repository,
      '--head',head,'--base',base,'--state','all','--json',pullFields + ',isCrossRepository,headRefName,baseRefName'])
    return rows.find(r => r.isCrossRepository===false && r.headRefName === head && r.baseRefName === base) ?? null
  }
  async createPr(claim: Claim, base: string, title: string, body: string) {
    const existing = await this.findPr(claim.branch,base)
    const current = await this.verify(claim)
    if (current.pr !== undefined && existing?.number !== current.pr) throw new Error('Claim is bound to a different or unavailable PR')
    if (existing) return existing
    try {
      await this.gh(this.api('repos/' + this.repository + '/pulls','-X','POST','-F','draft=true','-f','head=' + claim.branch,'-f','base=' + base,'-f','title=' + title,'-f','body=' + body))
    } catch (error) {
      const found = await this.findPr(claim.branch,base)
      if (found) return found
      throw error
    }
    const created = await this.findPr(claim.branch,base)
    if (!created) throw new Error('PR creation unconfirmed')
    return created
  }
  async checks(pr: number, includeFiles=false) {
    if (!integer(pr)) throw new Error('Invalid PR number')
    const row = await this.json<PullChecks>(['pr','view',String(pr),'-R','github.com/' + this.repository,'--json',pullFields +
      ',createdAt,reviewDecision,mergeStateStatus,statusCheckRollup'+(includeFiles ? ',changedFiles,files' : '')])
    if (!Array.isArray(row.statusCheckRollup) || row.statusCheckRollup.length >= 100) throw new Error('Check rollup may be incomplete')
    return row
  }
  async readyForReview(claim: Claim, base: string, approvedHead: string, required: string[]) {
    const current=await this.verify(claim)
    if (!integer(current.pr) || !oidPattern.test(approvedHead)) throw new Error('Missing claimed PR or reviewed head')
    const number=current.pr
    const checkIdentity=async()=>{
      const pr=await this.findPr(current.branch,base)
      if (!pr || pr.number!==number || pr.state!=='OPEN' || pr.headRefOid!==approvedHead || typeof pr.isDraft!=='boolean')
        throw new Error('PR no longer matches the reviewed head')
      return pr
    }
    const pr=await checkIdentity()
    if (!pr.isDraft) return
    const evidence=await this.checks(number)
    if (evidence.number!==number || evidence.headRefOid!==approvedHead || evidence.state!=='OPEN' || !checksPassed(evidence,required))
      throw new Error('Reviewed head lacks successful checks')
    await this.verify(current)
    if (!(await checkIdentity()).isDraft) return
    // gh pr ready has no head precondition. Re-read identity after delivery and fail closed on drift.
    try { await this.gh(['pr','ready',String(number),'-R','github.com/'+this.repository]) }
    catch (error) {
      if ((await checkIdentity()).isDraft) throw error
      return
    }
    if ((await checkIdentity()).isDraft) throw new Error('PR review readiness unconfirmed')
  }
}
