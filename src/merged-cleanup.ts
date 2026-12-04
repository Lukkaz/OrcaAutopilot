import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { requiredTool } from './policy'
import { issueBranch, worktreeName } from './pipeline'
import type { PipelineConfig, PipelineTask } from './pipeline'
import type { Claim, GhRunner } from './github'

const oid = /^[0-9a-f]{40}$/
const api = ['api','--hostname','github.com']
class InconsistentEvidence extends Error {}
function requireProof(ok:unknown): asserts ok {
  if (!ok) throw new InconsistentEvidence('Merged branch cleanup evidence changed or is unavailable')
}

function gitOptions(path:string,args:string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  return {argv:['-C',path,'-c','core.hooksPath='+devNull,'-c','core.fsmonitor=false',...args],
    options:{windowsHide:true,timeout:20_000,maxBuffer:4*1024*1024,encoding:'utf8' as const,env:{...env,GIT_NO_REPLACE_OBJECTS:'1',GIT_OPTIONAL_LOCKS:'0'}}}
}
function git(path:string,args:string[]) {
  const {argv,options}=gitOptions(path,args)
  return new Promise<string>((accept,reject) => {
    const child = execFile(requiredTool('git'),argv,options,
      (error,stdout) => error ? reject(new Error('Git could not verify or remove the owned branch')) : accept(stdout.replace(/[\r\n]+$/,'')))
    child.stdin?.end()
  })
}

async function fileIdentity(path:string,directory=false) {
  const stat = await lstat(path,{bigint:true})
  requireProof((directory ? stat.isDirectory() : stat.isFile()) && stat.ino && stat.birthtimeNs)
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/')
}
async function clone(path:string) {
  const common = await realpath(await git(path,['rev-parse','--path-format=absolute','--git-common-dir']))
  return {common,cloneId:await fileIdentity(common,true)}
}
async function origin(path:string,repository:string) {
  const url = await git(path,['remote','get-url','--all','origin'])
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url)
  requireProof(match?.[1].toLowerCase() === repository.toLowerCase() && await git(path,['remote','get-url','--all','--push','origin']) === url)
  return url
}
export interface CreatedBranchProof {
  branch:string; common:string; cloneId:string; origin:string; gitDirId:string; logId:string
}
export interface RemovedBranchProof extends CreatedBranchProof {
  path:string; head:string; logDigest:string
}
export async function existingBranchNames(path:string,name:string) {
  const list = await git(path,['for-each-ref','--format=%(refname)','refs/heads'])
  return new Set(list.toLowerCase().split('\n').filter(ref=>ref.split('/').at(-1)===name.toLowerCase()))
}
async function logPath(path:string,branch:string) {
  await git(path,['check-ref-format','refs/heads/'+branch])
  return git(path,['rev-parse','--path-format=absolute','--git-path','logs/refs/heads/'+branch])
}
export async function recordCreatedBranch(source:string,path:string,repository:string,branch:string,base:string,existing:Set<string>) {
  if (existing.has('refs/heads/'+branch.toLowerCase())) return
  const target = await clone(path)
  requireProof((await clone(source)).common === target.common)
  const file = await logPath(path,branch)
  // Reftable, disabled reflogs and reused branches cannot supply this creation receipt.
  const log = await readFile(file,'utf8')
  requireProof(oid.test(base) && log.startsWith('0'.repeat(40)+' '+base+' ') && log.trimEnd().split('\n').length===1)
  return {...target,branch,origin:await origin(path,repository),logId:await fileIdentity(file),
    gitDirId:await fileIdentity(await git(path,['rev-parse','--absolute-git-dir']),true)}
}
export async function recordCleanBranch(proof:CreatedBranchProof,path:string,repository:string,branch:string,head:string):Promise<RemovedBranchProof> {
  const identity = await clone(path)
  requireProof(identity.common===proof.common && identity.cloneId===proof.cloneId && proof.branch===branch &&
    await origin(path,repository)===proof.origin && await fileIdentity(await git(path,['rev-parse','--absolute-git-dir']),true)===proof.gitDirId)
  const file = await logPath(path,branch)
  requireProof(await fileIdentity(file)===proof.logId && await git(path,['symbolic-ref','HEAD'])==='refs/heads/'+branch &&
    await git(path,['rev-parse','HEAD'])===head)
  requireProof(!(await git(path,['status','--porcelain=v1','--ignored','--untracked-files=all','--ignore-submodules=none'])) &&
    !(await git(path,['ls-files','-v','-z'])).split('\0').some(row=>row && !row.startsWith('H ')))
  return {...proof,path,head,logDigest:createHash('sha256').update(await readFile(file)).digest('hex')}
}
export type MergeTarget = {
  repository:string; repositoryId:string; viewerId:string; base:string; branch:string; pr:number; head:string
}
const mergeQuery = `query($repo:ID!,$number:Int!,$ref:String!,$branch:String!){viewer{id} node(id:$repo){... on Repository{
  id nameWithOwner viewerPermission isArchived defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){name prefix target{oid}}
  users:pullRequests(headRefName:$branch,first:2){totalCount nodes{number}}
  dependents:pullRequests(baseRefName:$branch,states:OPEN,first:1){totalCount}
  pullRequest(number:$number){number state merged headRefName headRefOid baseRefName headRepository{id} baseRepository{id} mergeCommit{oid}
    timelineItems(last:1,itemTypes:[HEAD_REF_RESTORED_EVENT]){nodes{__typename} pageInfo{hasNextPage hasPreviousPage}}}
}}}`
export async function inspectMergedRef(target:MergeTarget,branch:string,run:GhRunner,local=false) {
  requireProof(oid.test(target.head) && Number.isSafeInteger(target.pr) && target.pr>0 && branch &&
    branch.toLowerCase()!==target.base.toLowerCase() && target.branch.toLowerCase()!==target.base.toLowerCase())
  const ref = 'refs/heads/'+branch
  const response = JSON.parse(await run([...api,'graphql','-f','query='+mergeQuery,'-f','repo='+target.repositoryId,
    '-F','number='+target.pr,'-f','ref='+ref,'-f','branch='+branch]))
  const repo=response.data?.node, pr=repo?.pullRequest
  requireProof(!response.errors && response.data?.viewer?.id===target.viewerId && repo?.id===target.repositoryId &&
    repo.nameWithOwner?.toLowerCase()===target.repository.toLowerCase() && repo.isArchived===false &&
    ['WRITE','MAINTAIN','ADMIN'].includes(repo.viewerPermission) && repo.defaultBranchRef?.name===target.base &&
    pr?.number===target.pr && pr.state==='MERGED' && pr.merged===true && oid.test(pr.mergeCommit?.oid) &&
    pr.headRepository?.id===target.repositoryId && pr.baseRepository?.id===target.repositoryId &&
    pr.headRefName===target.branch && pr.headRefOid===target.head && pr.baseRefName===target.base)
  const restores=pr.timelineItems
  requireProof(Array.isArray(restores?.nodes) && restores.nodes.length===0 &&
    restores.pageInfo?.hasPreviousPage===false && restores.pageInfo?.hasNextPage===false)
  const users=repo.users
  requireProof(repo.dependents?.totalCount===0 && Array.isArray(users?.nodes) && users.totalCount===users.nodes.length &&
    (branch===target.branch ? users.totalCount===1 && users.nodes[0]?.number===target.pr : users.totalCount===0))
  const tip=repo.defaultBranchRef.target?.oid
  requireProof(oid.test(tip))
  if (tip!==pr.mergeCommit.oid) {
    const compare=JSON.parse(await run([...api,'repos/'+target.repository+'/compare/'+pr.mergeCommit.oid+'...'+tip+'?per_page=1']))
    requireProof(compare.base_commit?.sha===pr.mergeCommit.oid && compare.merge_base_commit?.sha===pr.mergeCommit.oid && compare.status==='ahead')
  }
  if (repo.ref===null) {
    if (local) {
      const patterns='query($repo:ID!){node(id:$repo){... on Repository{id branchProtectionRules(first:100){pageInfo{hasNextPage} nodes{pattern}}}}}'
      const rulesResponse=JSON.parse(await run([...api,'graphql','-f','query='+patterns,'-f','repo='+target.repositoryId]))
      requireProof(!rulesResponse.errors && rulesResponse.data?.node?.id===target.repositoryId)
      const classic=rulesResponse.data.node.branchProtectionRules
      requireProof(classic?.pageInfo?.hasNextPage===false && Array.isArray(classic.nodes))
      for (const rule of classic.nodes) {
        requireProof(typeof rule?.pattern==='string' && rule.pattern)
        // Keep uncertain wildcard matches, including escaped and bracket expressions.
        const prefix=rule.pattern.split(/[?*\[\\]/,1)[0]
        requireProof(prefix===rule.pattern ? prefix!==branch : !branch.startsWith(prefix))
      }
      const rules=JSON.parse(await run([...api,'repos/'+target.repository+'/rules/branches/'+encodeURIComponent(branch)+'?per_page=1']))
      requireProof(Array.isArray(rules) && !rules.length)
    }
    return null
  }
  requireProof(repo.ref?.prefix==='refs/heads/' && repo.ref.name===branch && oid.test(repo.ref.target?.oid))
  const data = JSON.parse(await run([...api,'repos/'+target.repository+'/branches/'+encodeURIComponent(branch)]))
  requireProof(data.name===branch && data.protected===false && data.commit?.sha===repo.ref.target.oid)
  return data.commit.sha as string
}
const deleteQuery = `mutation($repo:ID!,$ref:GitRefname!,$old:GitObjectID!){
  updateRefs(input:{repositoryId:$repo,refUpdates:[{name:$ref,beforeOid:$old,afterOid:"0000000000000000000000000000000000000000",force:false}]}){clientMutationId}}`
export async function deleteMergedRemote(target:MergeTarget,run:GhRunner,markAttempt:()=>Promise<void>,attempted:boolean) {
  const current=await inspectMergedRef(target,target.branch,run)
  if (current===null) return
  requireProof(current===target.head && !attempted)
  await markAttempt()
  requireProof(await inspectMergedRef(target,target.branch,run)===target.head)
  await run([...api,'graphql','-f','query='+deleteQuery,'-f','repo='+target.repositoryId,
    '-f','ref=refs/heads/'+target.branch,'-f','old='+target.head])
  requireProof(await inspectMergedRef(target,target.branch,run)===null)
}

export async function verifyClone(project:string,repository:string,proof:CreatedBranchProof) {
  const current=await clone(project)
  requireProof(current.common===proof.common && current.cloneId===proof.cloneId && await origin(project,repository)===proof.origin)
}
// Lock all registered HEADs together with the expected old branch, so a concurrent
// switch in any inventoried checkout either finishes first or fails the transaction.
async function headGuards(project:string,proof:RemovedBranchProof) {
  const inventory=await git(project,['worktree','list','--porcelain','-z'])
  const guards:{path:string;branch:string}[]=[]
  requireProof(inventory.endsWith('\0\0'))
  for (const row of inventory.slice(0,-2).split('\0\0')) {
    const [first,...fields]=row.split('\0')
    requireProof(first.startsWith('worktree ') && !fields.some(f=>f.startsWith('prunable') || f==='bare'))
    const path=first.slice(9)
    requireProof(isAbsolute(path) && resolve(path)!==resolve(proof.path))
    const branch=fields.find(f=>f.startsWith('branch '))?.slice(7)
    // Detached worktrees can reserve a branch during a rebase or bisect.
    requireProof(branch && branch!=='refs/heads/'+proof.branch && /^refs\/heads\/[^\s"]+$/.test(branch))
    requireProof((await clone(path)).common===proof.common)
    guards.push({path,branch})
  }
  return guards
}
// update-ref only addresses HEAD in its own worktree. Keep its transaction
// prepared until the expected-old deletion completes in the project.
async function prepare(path:string,instructions:string[]) {
  const {argv,options}=gitOptions(path,['update-ref','--stdin'])
  const child=execFile(requiredTool('git'),argv,{...options,timeout:0})
  const timeout=setTimeout(()=>child.kill(),20_000)
  const done=new Promise<boolean>(accept=>{
    child.once('error',()=>accept(false))
    child.once('close',code=>accept(code===0))
  })
  const input=child.stdin!, lines=createInterface({input:child.stdout!})[Symbol.asyncIterator]()
  input.on('error',()=>{})
  input.write(['start',...instructions,'prepare',''].join('\n'))
  try {
    requireProof((await lines.next()).value==='start: ok' && (await lines.next()).value==='prepare: ok')
    return {alive:()=>child.exitCode===null && child.signalCode===null,finish:async(commit:boolean)=>{
      const deadline=setTimeout(()=>child.kill(),20_000)
      input.end(commit?'commit\n':'abort\n')
      const ok=await done
      clearTimeout(deadline)
      if (commit) requireProof(ok)
    }}
  } catch(error) {input.end();await done;throw error} finally {clearTimeout(timeout)}
}
export async function deleteLocalLeftover(project:string,target:MergeTarget,proof:RemovedBranchProof,checkpoint:()=>void) {
  const {branch,head}=proof, ref='refs/heads/'+branch
  requireProof(oid.test(head) && branch!==target.base)
  await verifyClone(project,target.repository,proof)
  await git(project,['check-ref-format',ref])
  const list=await git(project,['for-each-ref','--format=%(refname)%00%(objectname)%00%(symref)%00%(worktreepath)',ref])
  if (!list) return
  requireProof(list===[ref,head,'',''].join('\0'))
  await git(project,['merge-base','--is-ancestor',head,target.head])
  const file=await logPath(project,branch)
  requireProof(await fileIdentity(file)===proof.logId && createHash('sha256').update(await readFile(file)).digest('hex')===proof.logDigest)
  await lstat(proof.path).then(()=>{throw new Error('Removed workspace path reappeared')},error=>{if(error.code!=='ENOENT') throw error})
  const guards=await headGuards(project,proof), held:Awaited<ReturnType<typeof prepare>>[]=[]
  checkpoint()
  try {
    for(const guard of guards) held.push(await prepare(guard.path,['option no-deref','symref-verify HEAD '+guard.branch]))
    const deletion=await prepare(project,['option no-deref','delete '+ref+' '+head])
    held.push(deletion)
    requireProof(JSON.stringify(await headGuards(project,proof))===JSON.stringify(guards))
    requireProof(await fileIdentity(file)===proof.logId && createHash('sha256').update(await readFile(file)).digest('hex')===proof.logDigest)
    await verifyClone(project,target.repository,proof)
    requireProof(held.every(guard=>guard.alive()))
    checkpoint()
    held.pop()
    await deletion.finish(true)
  } finally {await Promise.all(held.map(guard=>guard.finish(false)))}
}

type Owner = {repositoryId?:string; viewerId?:string; installation:string}
type Store = {get:<T>(key:string)=>Promise<T|null>;set:(key:string,value:unknown)=>Promise<unknown>}
type Receipt = {repositoryId:string; viewerId:string; generation:number; installation:string; branch:string}
interface CleanupDebt {
  target:MergeTarget; claim:Claim; author:RemovedBranchProof; locals:RemovedBranchProof[]
  remote:boolean; attempted:boolean; next:number
}
const receiptKey=(claim:Claim)=>'merged-ref-created.'+claim.execution
export async function publicationCreated(store:Store,claim:Claim,owner:Owner) {
  if (!owner.repositoryId || !owner.viewerId) return
  await store.set(receiptKey(claim),{repositoryId:owner.repositoryId,viewerId:owner.viewerId,
    generation:claim.generation,installation:owner.installation,branch:claim.branch} satisfies Receipt)
}
function sameOwner(current:Claim|null,expected:Claim) {
  return current?.execution===expected.execution && current.generation===expected.generation && current.issue===expected.issue &&
    current.installation===expected.installation && current.developer===expected.developer && current.repository===expected.repository &&
    current.branch===expected.branch && current.pr===expected.pr &&
    (current.state==='released' || (current.state==='active' && current.expiresAt>Date.now()))
}
export function mergedCleanupQueue(store:Store,repository:string,run:GhRunner,readClaim:(issue:number)=>Promise<Claim|null>,
  projectPath:()=>Promise<string>,checkpoint:()=>void,log:(message:string)=>void) {
  const index='merged-ref-debt.v1'
  async function enqueue(c:PipelineConfig,t:PipelineTask,claim:Claim,owner:Owner) {
    const author=t.workspace && t.cleanupJournal?.[t.workspace]?.removedBranch
    // Inherited journals and ambiguous worktree removals have no durable clean-removal receipt.
    if (!author || !owner.repositoryId || !owner.viewerId) return
    requireProof(t.pr && t.pr===claim.pr && t.authoredHead===t.approvedHead && author.head===t.head &&
      t.head===t.approvedHead && claim.branch===issueBranch(c,t) && claim.execution===c.id+'-'+t.number &&
      claim.repository===repository.toLowerCase() && claim.installation===owner.installation)
    const existing=await store.get<CleanupDebt|'done'>(index+'.'+claim.execution)
    if (existing==='done') return
    if (!existing) {
      const local=worktreeName(c.id,t.number)
      const locals:RemovedBranchProof[]=[]
      for (const [id,entry] of Object.entries(t.cleanupJournal ?? {})) {
        const proof=entry.removedBranch
        if (!entry.confirmed || !proof) continue
        const name=proof.branch.split('/').at(-1)!
        const review=t.reviewWorkspaces?.find(r=>r.workspace===id && r.branch===proof.branch && r.head===proof.head)
        requireProof(proof.branch===entry.branch && proof.head===entry.head && proof.path===entry.path &&
          proof.common===author.common && proof.cloneId===author.cloneId &&
          (id===t.workspace ? name===local && proof.branch===t.localBranch : review && name.startsWith(local+'-review-') &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(name.slice((local+'-review-').length))))
        locals.push(proof)
      }
      const receipt=await store.get<Receipt>(receiptKey(claim))
      const remote=receipt?.repositoryId===owner.repositoryId && receipt.viewerId===owner.viewerId &&
        receipt.branch===claim.branch && receipt.installation===claim.installation && receipt.generation===claim.generation
      const target={repository,repositoryId:owner.repositoryId,viewerId:owner.viewerId,base:c.base,branch:claim.branch,head:author.head,pr:t.pr}
      await store.set(index+'.'+claim.execution,{claim,author,locals,remote,attempted:false,target,next:0} satisfies CleanupDebt)
    }
    const keys=await store.get<string[]>(index) ?? []
    if (!keys.includes(claim.execution)) await store.set(index,[...keys,claim.execution])
  }
  async function retry() {
    const keys=await store.get<string[]>(index) ?? []
    const remaining:string[]=[]
    for (const id of keys) {
      const key=index+'.'+id
      const debt=await store.get<CleanupDebt|'done'>(key)
      if (!debt || debt==='done') continue
      remaining.push(id)
      if (Date.now()<debt.next) continue
      const {target,claim}=debt
      debt.next=Date.now()+5*60_000
      await store.set(key,debt)
      try {
        requireProof(target.repository===repository && claim.repository===repository.toLowerCase() && target.branch===claim.branch &&
          target.pr===claim.pr && target.head===debt.author.head && id===claim.execution && claim.installation===await store.get<string>('installation'))
        const project=await projectPath()
        const verify=async()=>{
          requireProof(sameOwner(await readClaim(claim.issue),claim))
          await verifyClone(project,repository,debt.author)
          checkpoint()
        }
        await verify()
        if (debt.remote) {
          try {
            await deleteMergedRemote(target,run,async()=>{await verify();debt.attempted=true;await store.set(key,debt)},debt.attempted)
            debt.remote=false
            await store.set(key,debt)
          } catch(error) {
            // Once a conflicting ref/PR is observed, later restoration of the same
            // name and OID cannot establish ownership again. Only reconcile absence.
            if (error instanceof InconsistentEvidence && !debt.attempted) {
              debt.attempted=true
              await store.set(key,debt)
            }
            log('Merged remote branch retained for issue #'+claim.issue)
          }
        }
        for (const proof of [...debt.locals]) {
          try {
            if (proof.branch!==target.branch) {
              const published=await inspectMergedRef(target,target.branch,run)
              requireProof(published===null || published===target.head)
            }
            const counterpart=await inspectMergedRef(target,proof.branch,run,true)
            requireProof(counterpart===null || counterpart===proof.head)
            await verify()
            await deleteLocalLeftover(project,target,proof,checkpoint)
          } catch { log('Merged local branch retained for issue #'+claim.issue);continue }
          debt.locals=debt.locals.filter(other=>other!==proof)
          await store.set(key,debt)
        }
        if (!debt.locals.length && !debt.remote) {
          await store.set(key,'done')
          remaining.pop()
        }
      } catch {log('Merged branch maintenance deferred for issue #'+claim.issue)}
    }
    if (remaining.length!==keys.length) await store.set(index,remaining)
  }
  return {enqueue,retry}
}
