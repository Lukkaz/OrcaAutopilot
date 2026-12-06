import {sourceTime} from './activity-time.ts'
import {pullGoalFields} from './pull-goal.ts'
import {checkpointAge} from './checkpoint-eta.ts'

type Pull=Record<string,unknown>
type Page={nodes?:Pull[];totalCount?:number;pageInfo?:{hasNextPage?:boolean;endCursor?:string|null}}
type Reply={data:{viewer?:{id?:string};repository:{id?:string;nameWithOwner:string;open?:Page;[key:string]:unknown}};errors?:unknown[]}
export type OpenInventory={peers:Pull[];details:Pull[]}

const continuation=`query OpenForecastPeers($owner:String!,$name:String!,$after:String!) {
  viewer{id} repository(owner:$owner,name:$name){id nameWithOwner
    open:pullRequests(first:100,after:$after,states:[OPEN],orderBy:{field:UPDATED_AT,direction:DESC}){
      totalCount pageInfo{hasNextPage endCursor} nodes{number updatedAt mergedAt baseRefName headRefName headRefOid
        headRepository{nameWithOwner} ${pullGoalFields}
        closingIssuesReferences(first:10){nodes{number repository{nameWithOwner}} pageInfo{hasNextPage}}
      }
    }
  }
}`

// Keep the rich activity feed bounded. Only the compact branch/peer inventory
// must cover every open PR, including ordinary pulls that are still unfinished.
export async function readOpenInventory(reply:Reply,branches:ReadonlySet<string>,fragments:string,
  fetch:(doc:string,after?:string)=>Promise<Reply>):Promise<OpenInventory|undefined> {
  const repo=reply.data.repository,page=repo.open,total=page?.totalCount
  if (page?.pageInfo?.hasNextPage!==true || !Array.isArray(page.nodes) ||
      typeof total!=='number' || !Number.isSafeInteger(total) || total<=page.nodes.length || !repo.id || !reply.data.viewer?.id) return
  const complete=(r:Reply)=>r.data?.viewer?.id===reply.data.viewer?.id && r.data?.repository?.id===repo.id &&
    r.data.repository.nameWithOwner===repo.nameWithOwner && !r.errors?.length
  const peers=new Map<number,Pull>()
  function accept(p:Pull) {
    const n=p?.number
    if (typeof n!=='number' || !Number.isSafeInteger(n) || n<=0 || peers.has(n) || p.state!=='OPEN' ||
        typeof p.headRefName!=='string' || !p.headRefName || p.mergedAt!==null ||
        typeof p.isCrossRepository!=='boolean' || !p.isCrossRepository &&
          (p.headRepository as {nameWithOwner?:string})?.nameWithOwner?.toLowerCase()!==repo.nameWithOwner.toLowerCase()) return false
    peers.set(n,p)
    return true
  }
  if (!page.nodes.every(accept)) return
  const first=new Set(peers.keys()),visited=new Set<string>()
  let next=page.pageInfo
  while (next.hasNextPage) {
    const after=next.endCursor
    if (typeof after!=='string' || !after || after.length>1024 || visited.has(after) || peers.size>=total) return
    visited.add(after)
    let response:Reply
    try {response=await fetch(continuation,after)} catch {return}
    const more=response.data?.repository?.open
    if (!complete(response) || more?.totalCount!==total || !Array.isArray(more.nodes) || !more.nodes.length ||
        more.nodes.length>100 || !more.nodes.every(accept) || typeof more.pageInfo?.hasNextPage!=='boolean') return
    next=more.pageInfo
  }
  if (peers.size!==total) return
  const now=Date.now()
  const targets=[...peers.entries()].filter(([n,p])=>!first.has(n) && !p.isCrossRepository &&
    (branches.has(p.headRefName as string) || (p.goalIssue as {totalCount?:number})?.totalCount===1 &&
      checkpointAge(now-(sourceTime(p.createdAt) ?? 0))))
  targets.sort((a,b)=>Number(branches.has(b[1].headRefName as string))-Number(branches.has(a[1].headRefName as string)))
  const details:Pull[]=[]
  for (let i=0;i<targets.length;i+=6) {
    const batch=targets.slice(i,i+6)
    const query='query OpenBranchDetails($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner '+
      batch.map(([n])=>'p'+n+':pullRequest(number:'+n+'){...openActivityPull}').join(' ')+'}}\n'+fragments
    let response:Reply
    try {response=await fetch(query)} catch {continue}
    if (!complete(response)) continue
    for (const [n,p] of batch) {
      const full=response.data.repository['p'+n] as Pull|undefined
      if (!full || full.number!==n || full.state!=='OPEN' || full.isCrossRepository!==false || full.mergedAt!==null ||
          (full.headRepository as {nameWithOwner?:string})?.nameWithOwner?.toLowerCase()!==repo.nameWithOwner.toLowerCase() ||
          full.headRefName!==p.headRefName || full.baseRefName!==p.baseRefName || full.headRefOid!==p.headRefOid ||
          full.updatedAt!==p.updatedAt) continue
      peers.set(n,full)
      details.push(full)
    }
  }
  return {peers:[...peers.values()],details}
}
