import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { activityQuery, command } from './policy.ts'
import { githubOrigin } from './project-origin.ts'
import { sourceTime } from './activity-time.ts'
import { validBranch, validId, validRepo, type RefGeneration, type FirstPrOpening } from './first-pr-episodes.ts'

export const headLimit=8
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

export async function firstPrCheckout(path:string, branch?:string) {
  if (!isAbsolute(path) || branch!==undefined && !validBranch(branch)) return
  const git=(...args:string[])=>command('git',['-C',path,...args])
  const [directory,remote,head]=await Promise.all([
    git('rev-parse','--path-format=absolute','--git-common-dir','--show-toplevel'),
    git('remote','get-url','--all','origin'),
    branch===undefined ? undefined : git('symbolic-ref','--quiet','HEAD')
  ])
  const [common,top,...extra]=directory.split(/\r?\n/)
  if (extra.length || !common || !top || await realpath(top)!==await realpath(path) ||
      branch!==undefined && head!=='refs/heads/'+branch) return
  const resolved=await realpath(common)
  const root=digest(resolved), repo=githubOrigin(remote)
  return {repo,root,ref:async (name:string)=>{
    const ref=await readRef(git,resolved,root,repo,name)
    if (branch!==undefined && await git('symbolic-ref','--quiet','HEAD')!=='refs/heads/'+branch) return
    return ref
  }}
}

async function readRef(git:(...args:string[])=>Promise<string>, common:string, root:string, repo:string,
    branch:string):Promise<RefGeneration|undefined> {
  if (!validBranch(branch)) return
  const log=await open(join(common,'logs','refs','heads',branch),'r')
  try {
    const first=Buffer.alloc(8192)
    const {bytesRead}=await log.read(first,0,first.length,0)
    const content=first.subarray(0,bytesRead)
    const newline=content.indexOf(10)
    if (newline<0) return
    const line=content.subarray(0,newline).toString('utf8')
    const created=/^(0{40}|0{64}) ([a-f0-9]{40}|[a-f0-9]{64}) .* (\d{1,12}) [+-]\d{4}\t/.exec(line)
    if (!created) return
    const born=Number(created[3])*1000
    if (!Number.isSafeInteger(born) || born<=0 || born>Date.now()) return
    const [resolved,remote]=await Promise.all([
      git('rev-parse','--path-format=absolute','--git-common-dir','--verify','--end-of-options','refs/heads/'+branch+'^{commit}'),
      git('remote','get-url','--all','origin')
    ])
    const [currentRoot,oid,...extra]=resolved.split(/\r?\n/)
    if (extra.length || !currentRoot || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid) ||
        await realpath(currentRoot)!==common || githubOrigin(remote)!==repo) return
    const current=await log.stat({bigint:true})
    if (current.ino<=0n || current.birthtimeNs<=0n) return
    const reopened=await open(join(common,'logs','refs','heads',branch),'r')
    try {
      const named=await reopened.stat({bigint:true})
      const next=Buffer.alloc(bytesRead)
      const again=await reopened.read(next,0,bytesRead,0)
      if (current.ino!==named.ino || current.dev!==named.dev || current.birthtimeNs!==named.birthtimeNs || again.bytesRead<newline+1 ||
          !next.subarray(0,newline).equals(content.subarray(0,newline))) return
    } finally { await reopened.close() }
    return {root,token:digest(JSON.stringify([line,String(current.dev),String(current.ino),String(current.birthtimeNs)])),born,oid}
  } finally { await log.close() }
}

export async function readFirstPrHeads(repository:string, branches:readonly string[], gh=activityQuery) {
  if (!validRepo(repository) || !branches.length || branches.length>headLimit || !branches.every(validBranch))
    throw new Error('Invalid first-PR lookup.')
  const [owner,name]=repository.split('/')
  const fields=branches.map((branch,i)=>'head'+i+':pullRequests(first:20,states:[OPEN,CLOSED,MERGED],headRefName:'+
    JSON.stringify(branch)+'){totalCount pageInfo{hasNextPage} nodes{id createdAt state headRefName isCrossRepository headRepository{id nameWithOwner} repository{id}}}')
  const document='query FirstPrHeads($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner defaultBranchRef{name} '+fields.join(' ')+'}}'
  const raw=await gh(['api','--hostname','github.com','graphql','-f','query='+document,'-f','owner='+owner,'-f','name='+name])
  if (Buffer.byteLength(raw)>512*1024) throw new Error('First-PR response exceeds read limit.')
  const reply=JSON.parse(raw)
  const repo=reply?.data?.repository
  const viewerId=reply?.data?.viewer?.id
  const repositoryId=repo?.id
  const base=repo?.defaultBranchRef?.name
  if (!validId(repositoryId) || !validId(viewerId) || repo.nameWithOwner?.toLowerCase()!==repository ||
      typeof base!=='string' || !base || reply.errors!==undefined && (!Array.isArray(reply.errors) ||
        reply.errors.some((e:{path?:unknown[]})=>e?.path?.[0]!=='repository' || !/^head\d+$/.test(String(e.path?.[1])))))
    throw new Error('First-PR repository or account unavailable.')
  const heads=new Map<string,FirstPrOpening[]>()
  branches.forEach((branch,i)=>{
    const field='head'+i, list=repo[field]
    if (reply.errors?.some((e:{path:unknown[]})=>e.path[1]===field) || list?.pageInfo?.hasNextPage!==false ||
        !Array.isArray(list.nodes) || list.nodes.length>20 || list.totalCount!==list.nodes.length) return
    const exact:FirstPrOpening[]=[]
    const ids=new Set<string>()
    for (const node of list.nodes) {
      const at=sourceTime(node?.createdAt)
      if (!validId(node?.id) || ids.has(node.id) || node.headRefName!==branch || !at || node.repository?.id!==repositoryId ||
          typeof node.isCrossRepository!=='boolean' || !['OPEN','CLOSED','MERGED'].includes(node.state)) return
      ids.add(node.id)
      if (node.isCrossRepository && node.headRepository?.id!==repositoryId) continue
      if (node.isCrossRepository || node.headRepository?.id!==repositoryId ||
          node.headRepository.nameWithOwner?.toLowerCase()!==repository) return
      exact.push({id:node.id,at,state:node.state})
    }
    heads.set(branch,exact)
  })
  return {repositoryId,viewerId,base,heads}
}
