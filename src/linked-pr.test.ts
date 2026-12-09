import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { readLinkedIssueBinder } from './linked-issue-progress'
import { readRepositoryActivity } from './repository-activity'
import { register } from './worker'

const repository='team/repo'
const source={id:'R',nameWithOwner:'Team/Repo'}
const branch='feature/Exact'
const page=(nodes:unknown[])=>({nodes,pageInfo:{hasNextPage:false}})
const pull={
  number:12,state:'OPEN',mergedAt:null,isCrossRepository:false,isDraft:true,reviewDecision:null,
  headRefName:branch,headRefOid:'a'.repeat(40),headRepository:source,repository:source,baseRefName:'release',
  files:page([]),latestReviews:page([]),latestOpinionatedReviews:page([]),closingIssuesReferences:page([])
}
const workspace=(projectId:string,name:string)=>{
  const path='C:/workspace/'+name
  return {id:projectId+'::'+path,projectId,kind:'worktree' as const,hostId:'local',name,path,branch:'refs/heads/'+branch}
}
const linked=(w:ReturnType<typeof workspace>,n:number)=>{
  return {...w,repoId:w.projectId,projectId:'github:Team/Repo',isArchived:false,linkedPR:n,linkedItems:[
    {provider:'github',type:'pr',url:'https://github.com/Team/Repo/pull/'+n,number:n,origins:[{kind:'observed'}]}
  ]}
}
const listing=(worktrees:unknown[])=>({ok:true,result:{worktrees,totalCount:worktrees.length,truncated:false}})
const checkout=async()=>({repository,ref:'refs/heads/'+branch})

test('the mounted activity readers honor a checkout selection in a partial same-ref feed',async()=>{
  const selected=workspace('first','target'), sibling=workspace('first','sibling'), clone=workspace('second','clone')
  const other=workspace('second','mismatched')
  const workspaces=[selected,sibling,clone,other]
  const projects=[{id:'first',name:'First',path:selected.path},{id:'second',name:'Second',path:clone.path}]
    .map(project=>({...project,kind:'git' as const,hostId:'local'}))
  const host=mockHost({capabilities:['workspace:read','agent:read','storage:own'],results:{
    'project.list':{projects,truncated:false},'workspace.list':{workspaces,truncated:false},
    'agents.list':{agents:[{state:'working',agent:'codex',sessionId:'agent',terminalId:null,title:null,stateStartedAt:Date.now()}]}
  }})
  let target={...pull}
  let localLinks=[linked(selected,12),linked(other,22)]
  let complete=false
  let calls=0
  let runtime!:ReturnType<typeof register>
  const unexpected=():never=>{throw Error('Unexpected adapter call')}
  const worker=await mountWorker({default(orca){
    runtime=register(orca,{
      github:unexpected,policy:unexpected,engine:unexpected,identity:unexpected,cliAgents:unexpected,ledger:unexpected,
      prepare:unexpected,designate:unexpected,createIssue:unexpected,verify:unexpected,
      origin:async()=>repository,
      observationIdentity:async()=>({nodeId:'R',account:'V',visibility:'private',writable:false,stations:'absent'}),
      readLinks:()=> readLinkedIssueBinder(async()=>listing(localLinks),checkout),
      repositoryActivity:(repo,tracking,selections)=>readRepositoryActivity(repo,async args=>{
        const doc=args[5]
        if (doc.includes('query OpenForecastPeers')) throw Error('Feed continuation unavailable')
        if (doc.includes('query LinkedOpenPulls')) {
          calls++
          assert.ok(doc.includes('p12:pullRequest(number:12)') || doc.includes('p22:pullRequest(number:22)'))
          return JSON.stringify({data:{viewer:{id:'V'},repository:{...source,p12:target,
            p22:{...pull,number:22,headRefName:branch.toLowerCase()}}}})
        }
        const colliding={...pull,number:19,baseRefName:'main'}
        const open=complete ? {...page([pull,colliding]),totalCount:2} :
          {nodes:[colliding,{...pull,number:20}],totalCount:5,pageInfo:{hasNextPage:true,endCursor:'more'}}
        return JSON.stringify({data:{viewer:{id:'V'},repository:{...source,defaultBranchRef:{name:'main'},
          open,merged:page([]),issues:page([]),closedIssues:page([]),closedPulls:page([])}}})
      },tracking,selections)
    })
  },deactivate:()=>runtime.close()},{host})
  const bindings=(a:Awaited<ReturnType<typeof readRepositoryActivity>>|undefined)=>
    a?.verifiedLinkedPulls?.map(({projectId,workspaceId,branch,pull})=>[projectId,workspaceId,branch,pull.number])
  try {
    const inventory=await worker.request('dashboard.inventory')
    assert.deepEqual(inventory.nativeSessions?.filter(row=>row.linkedPR).map(row=>[row.workspaceId,row.linkedPR]).sort(),
      [[selected.id,12],[other.id,22]].sort())
    const expected=[['first',selected.id,branch,12]]
    const project=await worker.request('dashboard.repositoryActivity',{projectId:'first'})
    assert.deepEqual(bindings(project),expected)
    assert.deepEqual(project.pulls.map(p=>[p.number,p.headRefName]),[[19,branch],[20,branch]])
    assert.equal(project.partial,true)
    assert.equal(bindings(await worker.request('dashboard.repositoryActivity',{projectId:'second'})),undefined)
    const overview=await worker.request('dashboard.overview')
    assert.deepEqual(overview.projects.flatMap(p=>bindings(p.repositoryActivity) ?? []),expected)

    complete=true
    const collision=await worker.request('dashboard.repositoryActivity',{projectId:'first',refresh:true})
    assert.deepEqual(bindings(collision),expected)
    assert.ok(collision.pulls.every(row=>row.goalLinkMissing===undefined))
    for (const change of [{state:'CLOSED'}, {state:'MERGED'}, {headRepository:{...source,id:'fork'}},
      {repository:{...source,id:'moved'}}, {headRefName:branch.toLowerCase()}, {number:13}]) {
      target={...pull,...change}
      assert.equal(bindings(await worker.request('dashboard.repositoryActivity',{projectId:'first',refresh:true})),undefined)
    }
    target={...pull}
    assert.deepEqual(bindings(await worker.request('dashboard.repositoryActivity',{projectId:'first',refresh:true})),expected)
    localLinks=[linked(other,22)]
    await worker.request('dashboard.inventory',{refresh:true})
    assert.equal(bindings(await worker.request('dashboard.repositoryActivity',{projectId:'first'})),undefined)
    assert.equal(calls,11)
  } finally {await worker.deactivate()}
})

test('the installed link shape is scoped to an unambiguous checkout with the exact origin and symbolic ref',async()=>{
  const main=workspace('first','main'), row=linked(main,12)
  const bind=(rows:unknown[],readCheckout=checkout)=>readLinkedIssueBinder(async()=>listing(rows),readCheckout)
  assert.deepEqual(await (await bind([row])).pull?.(main,branch),{repository,number:12})
  const windowsPath=main.path.replaceAll('/','\\')
  const windowsId=main.projectId+'::'+windowsPath
  const windows=await bind([{...row,path:windowsPath,id:windowsId}])
  assert.deepEqual(await windows.pull?.({...main,path:windowsPath,id:windowsId},branch),{repository,number:12})
  for (const change of [{linkedPR:'12'}, {linkedPR:-1}, {linkedPR:0}, {linkedPR:12.5}, {linkedPR:2_147_483_648},
    {isArchived:true}, {linkedItems:[{...row.linkedItems[0],provider:'gitlab'}]},
    {linkedItems:[{...row.linkedItems[0],url:'https://github.com/Else/Repo/pull/12'}]},
    {linkedItems:[{...row.linkedItems[0],number:13}]}, {linkedItems:[...row.linkedItems,...row.linkedItems]}]) {
    assert.equal(await (await bind([{...row,...change}])).pull?.(main,branch),undefined)
  }
  for (const worktree of [{...main,id:'wrong'}, {...main,path:'C:/different'}, {...main,projectId:'other'},
    {...main,hostId:'runtime:other'}]) {
    assert.equal(await (await bind([row])).pull?.(worktree,branch),undefined)
  }
  assert.equal(await (await bind([row,{...row}])).pull?.(main,branch),undefined)
  assert.equal(await (await bind([row],async()=>({...await checkout(),repository:'team/else'}))).pull?.(main,branch),undefined)
  assert.equal(await (await bind([row])).pull?.(main,branch.toLowerCase()),undefined)
})
