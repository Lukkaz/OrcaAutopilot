import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { createInterface } from 'node:readline'
import { command, requiredTool } from './policy'
import { githubOrigin } from './project-origin'
import type { RepositoryCollectionResult } from './protocol'

export interface RepositoryCollectionInput {
  projectId:string
  path:string
  repository:string
  nodeId:string
  viewerId:string
  enabledAt:number
  expectedCheckout?:string
}

type Git = (cwd:string, args:string[], stdin?:string, isolated?:boolean, confirm?:()=>Promise<boolean>)=>Promise<string>
interface Options {
  // First list page read by this visit's authority query. All mutation proofs
  // still query GitHub again and verify the repository, viewer and permission.
  firstPage?:string
  isEnabled?:()=>boolean | Promise<boolean>
  branchInUse?:(branch:string)=>Promise<boolean>
  signal?:AbortSignal
  git?:Git
  gh?:(args:string[])=>Promise<string>
}
const oid = /^[a-f0-9]{40}$/
const safeName = (s:unknown):s is string => typeof s==='string' && s.length<=200 &&
  /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(s) && !s.includes('..') &&
  s.split('/').every(p=>p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock'))
function reserved(name:string) {
  return /^(?:autopilot\/|story\/\d+-)|(?:^|\/)autopilot-\d+-/i.test(name) ||
    /^(?:head|main|master|trunk|dev|develop|development|integration|staging|stage|production|prod|stable|next|canary|nightly|qa|testing|gh-pages|v\d+(?:\.\d+)*|releases?|hotfix|maint|maintenance)(?:$|[./_-])/i.test(name)
}
function gitEnv(cwd:string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
  return {...env,GIT_CEILING_DIRECTORIES:dirname(cwd),GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',
    GIT_NO_LAZY_FETCH:'1',GIT_GRAFT_FILE:devNull,GIT_OPTIONAL_LOCKS:'0'}
}
function gitRunner(signal?:AbortSignal):Git {
  const file = requiredTool('git')
  return (cwd,args,stdin,isolated,confirm) => new Promise((resolve,reject)=>{
    const env = gitEnv(cwd)
    if (isolated) Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(cwd,'empty-global.gitconfig'),GIT_ALLOW_PROTOCOL:'https',GH_PROMPT_DISABLED:'1'})
    const child=execFile(file,['-c','core.hooksPath='+devNull,'-c','core.fsmonitor=false','-c','gc.auto=0',...args],
      {cwd,signal,env,windowsHide:true,timeout:20_000,maxBuffer:1024*1024,encoding:'utf8'},(error,stdout)=>{
        if (error || (confirm && !stdout.split(/\r?\n/).includes('commit: ok'))) reject(new Error('Collector Git operation failed'))
        else resolve(stdout.replace(/[\r\n]+$/,''))
      })
    child.stdin?.on('error',reject)
    if (confirm) {
      createInterface({input:child.stdout!}).on('line',line=>{
        if (line==='prepare: ok') void confirm().then(ok=>child.stdin?.end(ok?'commit\n':'abort\n'),()=>child.stdin?.end('abort\n'))
      })
      child.stdin?.write(stdin)
    } else child.stdin?.end(stdin)
  })
}

async function localConfig(path:string,key:string,git:Git) {
  const value=await git(path,['config','--show-scope','--get-all',key])
  const match=/^(?:local|worktree)\t([^\r\n]+)$/.exec(value)
  if (!match) throw new Error('Checkout configuration is ambiguous')
  return match[1]
}

async function checkout(path:string,git:Git) {
  if (!isAbsolute(path)) throw new Error('Expected absolute checkout path')
  const [top,fetch,push,gitDir,origin,commonDir]=await Promise.all([
    git(path,['rev-parse','--show-toplevel']),git(path,['remote','get-url','--all','origin']),
    git(path,['remote','get-url','--push','--all','origin']),git(path,['rev-parse','--absolute-git-dir']),
    localConfig(path,'remote.origin.url',git),git(path,['rev-parse','--path-format=absolute','--git-common-dir'])
  ])
  const repository=githubOrigin(fetch)
  const root=await realpath(path)
  if (normalize(await realpath(top))!==normalize(root) || githubOrigin(push)!==repository || githubOrigin(origin)!==repository) {
    throw new Error('Checkout identity changed')
  }
  const dirs=await Promise.all([gitDir,commonDir].map(async path=>{
    const dir=await realpath(path),stat=await lstat(dir,{bigint:true})
    if (!stat.isDirectory() || !stat.ino) throw new Error('Unverifiable Git directory')
    return [dir,stat.dev.toString(),stat.ino.toString(),stat.birthtimeNs.toString()]
  }))
  const checkout=createHash('sha256').update(JSON.stringify([root,dirs,origin,fetch,push])).digest('hex')
  return {repository,checkout}
}

export function inspectCollectionCheckout(path:string,signal?:AbortSignal):Promise<{repository:string;checkout:string}> {
  return checkout(path,gitRunner(signal))
}

const identityFields='id nameWithOwner isFork isArchived viewerPermission defaultBranchRef{name target{oid}}'
const sourceFields='id number state mergedAt headRefName headRefOid baseRefName headRepository{id} baseRepository{id} isCrossRepository author{... on User{id}} mergeCommit{oid}'
export const collectionListQuery='query ListMerged($owner:String!,$name:String!,$after:String){viewer{id} repository(owner:$owner,name:$name){'+identityFields+
  ' pullRequests(states:MERGED,first:25,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{'+sourceFields+' updatedAt headRef{target{oid}}}}}}'
const proofQuery='query VerifyMerged($owner:String!,$name:String!,$n:Int!,$branch:String!,$ref:String!){viewer{id} repository(owner:$owner,name:$name){'+identityFields+
  ' pullRequest(number:$n){'+sourceFields+' commits(last:1){nodes{commit{oid}}} timelineItems(last:1,itemTypes:[HEAD_REF_RESTORED_EVENT]){nodes{__typename} pageInfo{hasNextPage hasPreviousPage}}}'+
  ' history:pullRequests(first:1,headRefName:$branch){nodes{id} totalCount} asBase:pullRequests(states:OPEN,first:1,baseRefName:$branch){totalCount}'+
  ' ref(qualifiedName:$ref){name prefix target{oid} refUpdateRule{__typename} branchProtectionRule{id} associatedPullRequests(first:1,states:OPEN){totalCount}}'+
  ' branchProtectionRules(first:100){nodes{pattern} pageInfo{hasNextPage}}}}'

interface Pull {
  id:string; number:number; state:string; mergedAt:string; headRefName:string; headRefOid:string; baseRefName:string
  headRepository:{id:string}; baseRepository:{id:string}; isCrossRepository:boolean
  author:{id?:string}|null; mergeCommit:{oid:string}; updatedAt:string; headRef:{target:{oid:string}}|null
}
function eligible(p:Pull,i:RepositoryCollectionInput,base:string) {
  return p?.state==='MERGED' && p.id && Number.isSafeInteger(p.number) && p.number>0 &&
    Date.parse(p.mergedAt)>i.enabledAt && p.isCrossRepository===false &&
    p.headRepository?.id===i.nodeId && p.baseRepository?.id===i.nodeId && oid.test(p.headRefOid) &&
    oid.test(p.mergeCommit?.oid) && safeName(p.headRefName) && !reserved(p.headRefName) &&
    p.baseRefName===base && p.author?.id===i.viewerId && p.headRefName.toLowerCase()!==base.toLowerCase()
}
function github(i:RepositoryCollectionInput,gh:(args:string[])=>Promise<string>) {
  const [owner,name]=i.repository.split('/')
  async function query(q:string,vars:string[],response?:string) {
    const result=JSON.parse(response ?? await gh(['api','--hostname','github.com','graphql','-f','query='+q,'-f','owner='+owner,'-f','name='+name,...vars]))
    const r=result.data?.repository
    if (result.errors || result.data?.viewer?.id!==i.viewerId || r?.id!==i.nodeId ||
        r.nameWithOwner?.toLowerCase()!==i.repository.toLowerCase() || r.isFork!==false || r.isArchived!==false ||
        !['ADMIN','WRITE','MAINTAIN'].includes(r.viewerPermission) ||
        !safeName(r.defaultBranchRef?.name) || !oid.test(r.defaultBranchRef?.target?.oid)) throw new Error('Unverified GitHub identity')
    return r
  }
  const rest=async (path:string)=>JSON.parse(await gh(['api','--hostname','github.com','repos/'+i.repository+'/'+path]))
  async function listedUnprotected(p:Pull) {
    for (let page=1;page<=3;page++) {
      const rows=await rest('branches?protected=false&per_page=100&page='+page)
      if (!Array.isArray(rows) || rows.length>100) return false
      const matches=rows.filter(row=>row?.name===p.headRefName)
      if (matches.length) return matches.length===1 && matches[0].protected===false && matches[0].commit?.sha===p.headRefOid
      if (rows.length<100) return false
    }
    return false
  }
  return {list:(cursor:string,firstPage?:string)=>query(collectionListQuery,cursor?['-f','after='+cursor]:[],firstPage),async proof(p:Pull,baseTip:string,justDeleted=false) {
    const encoded=encodeURIComponent(p.headRefName)
    const unavailable=Symbol('rules unavailable')
    const [rules,compare]=await Promise.all([rest('rules/branches/'+encoded+'?per_page=1').catch(()=>unavailable),
      rest('compare/'+p.mergeCommit.oid+'...'+baseTip+'?per_page=1')])
    if ((rules!==unavailable && (!Array.isArray(rules) || rules.length)) || compare.merge_base_commit?.sha!==p.mergeCommit.oid ||
        !['ahead','identical'].includes(compare.status)) return
    const expectLive=!justDeleted && p.headRef!==null
    if (expectLive) {
      const branch=await rest('branches/'+encoded)
      if (branch.name!==p.headRefName || branch.commit?.sha!==p.headRefOid || branch.protected!==false) return
      if (rules===unavailable && !await listedUnprotected(p)) return
    } else if (rules===unavailable && !justDeleted) return
    const r=await query(proofQuery,['-F','n='+p.number,'-f','branch='+p.headRefName,'-f','ref=refs/heads/'+p.headRefName])
    const pr=r.pullRequest
    if (!eligible(pr,i,r.defaultBranchRef.name) || r.defaultBranchRef.target.oid!==baseTip ||
        pr.id!==p.id || pr.number!==p.number || pr.headRefName!==p.headRefName || pr.headRefOid!==p.headRefOid ||
        pr.mergedAt!==p.mergedAt || pr.mergeCommit.oid!==p.mergeCommit.oid || pr.commits?.nodes?.length!==1 ||
        pr.commits.nodes[0]?.commit?.oid!==p.headRefOid || !Array.isArray(pr.timelineItems?.nodes) || pr.timelineItems.nodes.length!==0 ||
        pr.timelineItems.pageInfo?.hasNextPage!==false || pr.timelineItems.pageInfo?.hasPreviousPage!==false ||
        r.asBase?.totalCount!==0 || r.history?.totalCount!==1 || r.history.nodes?.[0]?.id!==pr.id) return
    if ((r.ref!==null)!==expectLive) return
    if (!expectLive) {
      // A deleted ref has no RefUpdateRule. An exact or potentially matching classic
      // fnmatch pattern must continue to protect local copies of that name.
      const classic=r.branchProtectionRules
      if (classic?.pageInfo?.hasNextPage!==false || !Array.isArray(classic.nodes) ||
          classic.nodes.some((rule:{pattern?:string})=>{
            const pattern=rule?.pattern
            if (!pattern) return true
            const special=pattern.search(/[^a-zA-Z0-9_.\/-]/)
            return special<0 ? pattern===p.headRefName : p.headRefName.startsWith(pattern.slice(0,special))
          })) return
    } else {
      if (r.ref?.target?.oid!==p.headRefOid || r.ref.name!==p.headRefName || r.ref.prefix!=='refs/heads/' ||
          r.ref.refUpdateRule!==null || r.ref.branchProtectionRule!==null || r.ref.associatedPullRequests?.totalCount!==0) return
    }
    return {remote:r.ref!==null}
  }}
}

async function localBranch(path:string,p:Pull,git:Git) {
  const full='refs/heads/'+p.headRefName
  const rows=(await git(path,['for-each-ref','--ignore-case','--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)',full]))
    .split(/\r?\n/).filter(Boolean).map(line=>line.split('\0')).filter(([name])=>name.toLowerCase()===full.toLowerCase())
  if (!rows.length) return 'absent'
  const [name,tip,sym,remote,upstream]=rows[0]
  if (rows.length!==1 || name!==full || tip!==p.headRefOid || sym!=='' || remote!=='origin' || upstream!==full) return 'hold'
  const [source,target]=await Promise.all(['remote','merge'].map(key=>localConfig(path,'branch.'+p.headRefName+'.'+key,git)))
  return source==='origin' && target===full ? 'exact':'hold'
}

async function staleTrackingRef(path:string,p:Pull,git:Git) {
  const branch='refs/heads/'+p.headRefName
  const tracking='refs/remotes/origin/'+p.headRefName
  if (await git(path,['for-each-ref','--format=%(upstream)',branch])!==tracking) return
  // A custom fetch mapping can make this name cache a different source branch.
  // Keep ambiguous configurations, including multiple overlapping refspecs.
  const fetch=(await git(path,['config','--get-all','remote.origin.fetch'])).replace(/^\+/,'')
  if (fetch!=='refs/heads/*:refs/remotes/origin/*' && fetch!==branch+':'+tracking) return
  const observed=await git(path,['for-each-ref','--ignore-case','--format=%(refname)%00%(objectname)%00%(symref)',tracking])
  if (observed===tracking+'\0'+p.headRefOid+'\0') return tracking
}

async function worktreeGuards(path:string,branch:string,git:Git) {
  const [listing,common]=await Promise.all([git(path,['worktree','list','--porcelain','-z']),
    git(path,['rev-parse','--path-format=absolute','--git-common-dir'])])
  if (!listing.endsWith('\0\0')) return
  const guards:{path:string;verify:string}[]=[]
  const records=listing.slice(0,-2).split('\0\0')
  if (records.length>32) return
  for (const record of records) {
    const [where,...fields]=record.split('\0')
    if (!where.startsWith('worktree ') || fields.some(f=>f.startsWith('prunable') || f==='bare')) return
    const ref=fields.find(f=>f.startsWith('branch '))?.slice(7), head=fields.find(f=>f.startsWith('HEAD '))?.slice(5)
    if (ref?.toLowerCase()===('refs/heads/'+branch).toLowerCase() || !head || !oid.test(head)) return
    const dir=normalize(await git(where.slice(9),['rev-parse','--absolute-git-dir']))
    const main=dir===normalize(common)
    if (!main && (dirname(dir)!==join(normalize(common),'worktrees') || !safeName(basename(dir)))) return
    // A detached rebase or bisect can still own the branch recorded in its state.
    const markers=['rebase-merge','rebase-apply','BISECT_START','sequencer']
    // Single-step operations on a detached HEAD can lack a sequencer directory.
    if (!ref) markers.push('MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD')
    for (const marker of markers) {
      try { await lstat(join(dir,marker)); return }
      catch (error) { if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error }
    }
    if (ref?.startsWith('refs/heads/') && safeName(ref.slice(11))) guards.push({path:where.slice(9),verify:'symref-verify HEAD '+ref})
    else if (!ref && fields.includes('detached')) guards.push({path:where.slice(9),verify:'verify HEAD '+head})
    else return
  }
  return guards.length ? guards : undefined
}

export async function collectionWorktreeMayUseBranch(path:string,branch:string,signal?:AbortSignal) {
  try { return !await worktreeGuards(path,branch,gitRunner(signal)) }
  catch { return true }
}

// Git only accepts HEAD verification in the ref transaction of its own worktree.
// Prepare read-only transactions in siblings while committing the selected checkout's
// deletion. Git releases the verification locks on abort or pipe closure.
async function holdHead(cwd:string,verify:string,signal?:AbortSignal) {
  const child=execFile(requiredTool('git'),['-c','core.hooksPath='+devNull,'update-ref','--no-deref','--stdin'],
    {cwd,env:gitEnv(cwd),signal,windowsHide:true})
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()))
  const ready=new Promise<void>((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',()=>reject(new Error('Worktree HEAD changed')))
    child.stdin!.once('error',reject)
    createInterface({input:child.stdout!}).on('line',line=>{if (line==='prepare: ok') resolve()})
  })
  const timer=setTimeout(()=>child.kill(),5000)
  try {
    child.stdin!.write('start\n'+verify+'\nprepare\n')
    await ready
  } catch (error) {
    child.kill()
    await closed
    throw error
  } finally { clearTimeout(timer) }
  return {active:()=>child.exitCode===null && !child.killed,release:async()=>{
    child.stdin!.end('abort\n')
    await closed
  }}
}

async function deleteLocal(input:RepositoryCollectionInput,p:Pull,base:string,git:Git,
  permit:()=>Promise<boolean>,signal?:AbortSignal) {
  const guards=await worktreeGuards(input.path,p.headRefName,git)
  if (!guards) return false
  const root=normalize(await realpath(input.path))
  const holds:Awaited<ReturnType<typeof holdHead>>[]=[]
  let ownHead=''
  try {
    for (const guard of guards) {
      if (normalize(await realpath(guard.path))===root) ownHead=guard.verify
      else holds.push(await holdHead(guard.path,guard.verify,signal))
    }
    // Preserve unique local history after a squash/rebase. Verify both the local
    // default branch and its exact snapshot in the same transaction as deletion.
    const baseRef='refs/heads/'+base
    const localBase=await git(input.path,['for-each-ref','--format=%(refname)%00%(objectname)%00%(symref)',baseRef])
    const [name,baseTip,symbolic]=localBase.split('\0')
    if (name!==baseRef || !oid.test(baseTip) || symbolic!=='') return false
    if (await git(input.path,['merge-base',p.headRefOid,baseTip])!==p.headRefOid) return false
    const tracking=await staleTrackingRef(input.path,p,git)
    if (!ownHead || await localBranch(input.path,p,git)!=='exact' ||
        JSON.stringify(await worktreeGuards(input.path,p.headRefName,git))!==JSON.stringify(guards) ||
        !await permit() || !holds.every(h=>h.active()) || signal?.aborted) return false
    // Verifying HEAD with dereferencing also locks its referent. Listing both
    // the default ref and its symbolic HEAD would be a duplicate transaction.
    const checks=ownHead==='symref-verify HEAD '+baseRef ? ['verify HEAD '+baseTip] : ['option no-deref',ownHead,'verify '+baseRef+' '+baseTip]
    const deletions=['refs/heads/'+p.headRefName,...(tracking?[tracking]:[])].flatMap(ref=>['option no-deref','delete '+ref+' '+p.headRefOid])
    const txn=['start',...checks,...deletions,'prepare',''].join('\n')
    // An OID lease alone accepts a ref that has become a symbolic alias of
    // another ref at that SHA. Recheck ref type and mapping under Git's locks.
    await git(input.path,['update-ref','--stdin'],txn,false,async()=>
      await localBranch(input.path,p,git)==='exact' && (!tracking || await staleTrackingRef(input.path,p,git)===tracking) &&
      holds.every(h=>h.active()) && await permit())
    return true
  } finally { await Promise.all(holds.map(h=>h.release())) }
}

async function deleteRemote(i:RepositoryCollectionInput,p:Pull,git:Git,permit:()=>Promise<boolean>) {
  // The selected checkout may configure push rewrites, mirrors, hooks and extra
  // refspecs. Construct the single leased push in an empty private bare repo.
  const temp=await mkdtemp(join(tmpdir(),'orca-collector-'))
  try {
    await writeFile(join(temp,'empty-global.gitconfig'),'',{flag:'wx',mode:0o600})
    await git(temp,['init','--bare','--template=','.'],undefined,true)
    const gh=requiredTool('gh').replaceAll('\\','/').replaceAll("'","'\\''")
    const ref='refs/heads/'+p.headRefName
    if (!await permit()) return false
    const receipt=await git(temp,['-c',"credential.helper=!'"+gh+"' auth git-credential",'-c','http.followRedirects=false',
      'push','--porcelain','--no-verify','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+ref+':'+p.headRefOid,
      'https://github.com/'+i.repository+'.git',':'+ref],undefined,true)
    return receipt.split(/\r?\n/).includes('-\t:'+ref+'\t[deleted]')
  } finally { await rm(temp,{recursive:true,force:true}) }
}

export async function collectMergedBranches(input:RepositoryCollectionInput,options:Options={}):Promise<RepositoryCollectionResult> {
  const result={scanned:0,remoteDeleted:0,localDeleted:0,retained:0,partial:false}
  const enabled=async()=>!options.signal?.aborted && await options.isEnabled?.()===true && !options.signal?.aborted
  try {
    if (!await enabled() || !input.projectId || !input.nodeId || !input.viewerId || !isAbsolute(input.path) ||
        !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(input.repository) || !Number.isSafeInteger(input.enabledAt) || input.enabledAt<=0) return result
    const git=options.git??gitRunner(options.signal)
    const api=github(input,options.gh??(args=>command('gh',args)))
    const pin=await checkout(input.path,git)
    if (pin.repository!==input.repository.toLowerCase() || (input.expectedCheckout!==undefined && input.expectedCheckout!==pin.checkout)) {
      result.partial=true
      return result
    }
    const permit=async()=>(await checkout(input.path,git)).checkout===pin.checkout && await enabled()
    const seen=new Set<string>()
    let cursor=''
    for (let page=0;page<4;page++) {
      if (!await permit()) { result.partial=true; break }
      const snapshot=await api.list(cursor,page===0 ? options.firstPage : undefined)
      const {nodes,pageInfo}=snapshot.pullRequests
      if (!Array.isArray(nodes) || nodes.length>25 || typeof pageInfo?.hasNextPage!=='boolean') throw new Error('Incomplete PR page')
      for (const p of nodes as Pull[]) {
        if (!await enabled()) { result.partial=true; return result }
        if (!eligible(p,input,snapshot.defaultBranchRef.name) || seen.has(p.id)) continue
        seen.add(p.id)
        result.scanned++
        let retained=false
        try {
          const local=await localBranch(input.path,p,git)
          if (local==='absent' && p.headRef===null) continue
          if (local!=='exact' || (p.headRef!==null && p.headRef?.target?.oid!==p.headRefOid)) { result.retained++; continue }
          const baseTip=snapshot.defaultBranchRef.target.oid
          if (!await worktreeGuards(input.path,p.headRefName,git)) { result.retained++; continue }
          const proof=await api.proof(p,baseTip)
          if (!proof) { result.retained++; continue }
          if (proof.remote) {
            const deleted=await deleteRemote(input,p,git,async()=>{
              if (!p.headRef || await options.branchInUse?.(p.headRefName)!==false) return false
              const fresh=await api.proof(p,baseTip)
              return !!(fresh?.remote && await localBranch(input.path,p,git)==='exact' &&
                await worktreeGuards(input.path,p.headRefName,git) && await permit())
            })
            if (!deleted) { result.retained++; continue }
            result.remoteDeleted++
          }
          // At this point proof.remote means this pass just received a confirmed
          // deletion receipt for this exact candidate. Never persist this exception.
          const fresh=await api.proof(p,baseTip,proof.remote)
          if (fresh && !fresh.remote && await deleteLocal(input,p,snapshot.defaultBranchRef.name,git,permit,options.signal)) result.localDeleted++
          else retained=true
        } catch { result.partial=true; retained=true }
        if (retained) result.retained++
      }
      if (!pageInfo.hasNextPage || (nodes.length && Date.parse(nodes[nodes.length-1].updatedAt)<=input.enabledAt)) break
      if (!nodes.length || !pageInfo.endCursor || pageInfo.endCursor===cursor || page===3) { result.partial=true; break }
      cursor=pageInfo.endCursor
    }
  } catch { result.partial=true }
  return result
}
