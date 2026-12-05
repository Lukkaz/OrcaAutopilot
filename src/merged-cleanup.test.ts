import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'orca/testing'
import { existingBranchNames, recordCreatedBranch, recordCleanBranch, deleteLocalLeftover,
  deleteMergedRemote, mergedCleanupQueue, publicationCreated } from './merged-cleanup'
import type { PipelineTask } from './pipeline'
import type { Claim } from './github'
import type { OrcaWorkerApi } from 'orca/worker'
import { createExecution } from './execution'
import { checkPublication } from './publication'

const repository='owner/repo', branch='autopilot-1-run', base='main', viewerId='viewer', repositoryId='repo'
function git(path:string,...args:string[]) {
  return execFileSync('git',['-C',path,'-c','user.name=Test','-c','user.email=test@example.test','-c','commit.gpgSign=false',...args],
    {encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
}
async function fixture(temp:string) {
  const root=join(temp,'project'), writer=join(temp,'writer'), remote=join(temp,'remote')
  git(temp,'init','-b',base,root)
  git(root,'commit','--allow-empty','-m','Initial')
  git(root,'remote','add','origin','https://github.com/'+repository+'.git')
  const initial=git(root,'rev-parse','HEAD')
  const existing=await existingBranchNames(root,branch)
  git(root,'worktree','add','-b',branch,writer,initial)
  const proof=await recordCreatedBranch(root,writer,repository,branch,initial,existing)
  assert.ok(proof)
  await writeFile(join(writer,'feature'),'feature')
  git(writer,'add','feature')
  git(writer,'commit','-m','Feature')
  const head=git(writer,'rev-parse','HEAD')
  const target={repository,repositoryId,viewerId,base,branch,head,pr:2}
  git(root,'merge','--squash',branch)
  git(root,'commit','-m','Squash feature')
  const mergeOid=git(root,'rev-parse','HEAD')
  assert.throws(()=>git(root,'merge-base','--is-ancestor',head,mergeOid))
  git(root,'clone','--bare','.',remote)
  const removed=await recordCleanBranch(proof,writer,repository,branch,head)
  const ref='refs/heads/'+branch
  let writes=0,protectedBranch=false,mismatch=false,race=false,lost=false,stacked=false,reused=false
  let timeline:unknown={nodes:[],pageInfo:{hasNextPage:false,hasPreviousPage:false},totalCount:7}
  const run=async(args:string[])=>{
    const query=args.find(a=>a.startsWith('query=')) ?? ''
    if (query.includes('branchProtectionRules')) {
      assert.ok(!query.includes('pullRequest('),'Existing branches require only the contents-read branch endpoint')
      return JSON.stringify({data:{node:{id:repositoryId,branchProtectionRules:{nodes:[],pageInfo:{hasNextPage:false}}}}})
    }
    if(args.some(a=>a.includes('/rules/branches/'))) return '[]'
    if(args.some(a=>a.includes('/compare/'))) return JSON.stringify({status:'behind',base_commit:{sha:mergeOid},
      merge_base_commit:{sha:git(remote,'merge-base',mergeOid,'refs/heads/'+base)}})
    if (!query) return JSON.stringify({name:branch,protected:protectedBranch,commit:{sha:git(remote,'rev-parse',ref)}})
    if (query.includes('mutation')) {
      assert.ok(query.includes('beforeOid:$old') && query.includes('force:false') && query.includes('0'.repeat(40)))
      assert.ok(args.includes('repo='+repositoryId) && args.includes('ref='+ref) && args.includes('old='+head))
      writes++
      if (race) git(remote,'update-ref',ref,mergeOid,head)
      git(remote,'update-ref','-d',ref,head)
      if (lost) throw Error('Lost response')
      return '{}'
    }
    const current=git(remote,'for-each-ref','--format=%(objectname)',ref)
    assert.ok(query.includes('timelineItems(last:1,itemTypes:[HEAD_REF_RESTORED_EVENT]){nodes{__typename} pageInfo{hasNextPage hasPreviousPage}}'))
    const pr={number:2,state:'MERGED',merged:true,headRefName:branch,headRefOid:head,baseRefName:base,
      timelineItems:timeline,headRepository:{id:mismatch?'fork':repositoryId},baseRepository:{id:repositoryId},mergeCommit:{oid:mergeOid}}
    return JSON.stringify({data:{viewer:{id:viewerId},node:{id:repositoryId,nameWithOwner:repository,viewerPermission:'WRITE',
      isArchived:false,defaultBranchRef:{name:base,target:{oid:git(remote,'rev-parse','refs/heads/'+base)}},
      ref:current ? {prefix:'refs/heads/',name:branch,target:{oid:current}} : null,pullRequest:pr,
      users:{nodes:reused ? [{number:2},{number:3}] : [{number:2}],totalCount:reused?2:1},
      dependents:{totalCount:stacked?1:0}}}})
  }
  const state={protect:()=>{protectedBranch=true},fork:()=>{mismatch=true},race:()=>{race=true},lose:()=>{lost=true},
    timeline:(value:unknown)=>{timeline=value},
    stacked:()=>{stacked=true},reused:()=>{reused=true},rewritten:()=>{git(remote,'update-ref','refs/heads/'+base,initial,mergeOid)},writes:()=>writes}
  return {root,writer,remote,ref,initial,head,proof,target,removed,mergeOid,run,state}
}
function integration(name:string,fn:(f:Awaited<ReturnType<typeof fixture>>,temp:string)=>Promise<void>) {
  test(name,async()=>{
    const temp=await mkdtemp(join(tmpdir(),'autopilot-merged-'))
    try {await fn(await fixture(temp),temp)} finally {await rm(temp,{recursive:true,force:true})}
  })
}
integration('removes squash-merged leftovers by exact old SHA and preserves tags and other branches',async(f,temp)=>{
  git(f.root,'worktree','remove',f.writer)
  git(f.root,'tag',branch,f.head)
  git(f.root,'branch','keep',f.head)
  git(f.root,'worktree','add',join(temp,'other-worktree'),'keep')
  await deleteLocalLeftover(f.root,f.target,f.removed,()=>{})
  assert.equal(git(f.root,'for-each-ref',f.ref),'')
  assert.equal(git(f.root,'rev-parse','refs/tags/'+branch),f.head)
  assert.equal(git(f.root,'rev-parse','refs/heads/keep'),f.head)
  await deleteLocalLeftover(f.root,f.target,f.removed,()=>{})
})
for(const change of ['new commit','dirty file']) integration('keeps the worktree after a late '+change,async f=>{
  let removed=false
  const workspace={id:'w',kind:'worktree',projectId:'p',hostId:'local',path:f.writer,branch}
  const host={call:async(method:string)=> {
    if (method==='workspace.list') return {workspaces:[workspace],truncated:false}
    if (method==='agents.list') return {agents:[]}
    if (method==='terminal.list') return {terminals:[],truncated:false}
    throw Error('Unexpected host call')
  }}
  const execution=createExecution({host} as unknown as OrcaWorkerApi,async()=>{removed=true},undefined,undefined,undefined,async target=>target.id)
  const task:PipelineTask={workspace:'w',number:1,pr:2,localBranch:branch,branch,title:'Feature',head:f.head,approvedHead:f.head,
    authoredHead:f.head,dependsOn:[],phase:'cleanup',attempts:0,activity:[],terminals:[],createdBranches:{w:f.proof}}
  await assert.rejects(execution.cleanup({projectId:'p',repository,id:'run',base,agent:'codex',maxRemediations:0},task,undefined,async()=>{
    if (change==='new commit') git(f.writer,'commit','--allow-empty','-m','Keep')
    else await writeFile(join(f.writer,'late'),'keep')
  }))
  assert.equal(removed,false)
  assert.equal(task.cleanupJournal?.w.removedBranch,undefined)
})
test('publication grants remote cleanup ownership only for an acknowledged creation',async()=>{
  const initial='a'.repeat(40),head='b'.repeat(40),ref='refs/heads/autopilot-1-abcd'
  const claim={repository,branch:'autopilot-1-abcd'} as Claim
  const receipt={url:'https://api.github.com/repos/'+repository+'/git/'+ref,ref,object:{type:'commit',sha:initial}}
  for(const mode of ['created','lost','preexisting','other'] as const) {
    let recorded=false
    await checkPublication(claim,initial,undefined,head,async()=>{},async args=>{
      if(args.includes('graphql')) return JSON.stringify({data:{repository:{defaultBranchRef:{name:base},
        ref:mode==='preexisting'?{target:{oid:initial}}:null}}})
      if(args.includes('POST')) {
        if(mode==='lost') throw Error('Lost response')
        return JSON.stringify(mode==='other'?{...receipt,ref:'refs/heads/unrelated'}:receipt)
      }
      return JSON.stringify({name:claim.branch,protected:false,commit:{sha:initial}})
    },undefined,async()=>{recorded=true})
    assert.equal(recorded,mode==='created')
  }
})
integration('blocks a reused worktree branch, dirty and ignored files, or hidden index entries',async f=>{
  const existing=await existingBranchNames(f.root,branch)
  assert.equal(await recordCreatedBranch(f.root,f.writer,repository,branch,f.head,existing),undefined)
  await writeFile(join(f.writer,'local'),'untracked')
  await assert.rejects(recordCleanBranch(f.proof,f.writer,repository,branch,f.head))
  await writeFile(join(f.proof.common,'info','exclude'),'local\n')
  await assert.rejects(recordCleanBranch(f.proof,f.writer,repository,branch,f.head))
  await rm(join(f.writer,'local'))
  git(f.writer,'update-index','--assume-unchanged','feature')
  await writeFile(join(f.writer,'feature'),'dirty')
  await assert.rejects(recordCleanBranch(f.proof,f.writer,repository,branch,f.head))
})
integration('preserves occupied branches, changed origin, another clone and concurrent advances',async(f,temp)=>{
  git(f.root,'worktree','remove',f.writer)
  const other=join(temp,'other')
  git(f.root,'worktree','add',other,branch)
  await assert.rejects(deleteLocalLeftover(f.root,f.target,f.removed,()=>{}))
  git(f.root,'worktree','remove',other)
  git(f.root,'clone','.',other)
  git(other,'remote','set-url','origin',f.proof.origin)
  await assert.rejects(deleteLocalLeftover(other,f.target,f.removed,()=>{}))
  git(f.root,'remote','set-url','origin','https://github.com/other/repo')
  await assert.rejects(deleteLocalLeftover(f.root,f.target,f.removed,()=>{}))
  git(f.root,'remote','set-url','origin',f.proof.origin)
  await assert.rejects(deleteLocalLeftover(f.root,f.target,f.removed,()=>{git(f.root,'update-ref',f.ref,f.mergeOid,f.head)}))
  assert.equal(git(f.root,'rev-parse',f.ref),f.mergeOid)
  git(f.root,'update-ref','-d',f.ref,f.mergeOid)
  git(f.root,'branch',branch,f.head)
  await assert.rejects(deleteLocalLeftover(f.root,f.target,f.removed,()=>{}))
  assert.equal(git(f.root,'rev-parse',f.ref),f.head)
})
integration('preserves the original PR head restored to the same SHA before the first cleanup attempt',async f=>{
  git(f.remote,'update-ref','-d',f.ref,f.head)
  git(f.remote,'update-ref',f.ref,f.head,'0'.repeat(40))
  const complete={hasPreviousPage:false,hasNextPage:false}
  for(const timeline of [{nodes:[{__typename:'HeadRefRestoredEvent'}],pageInfo:complete},undefined,{nodes:[]},
    {nodes:[],pageInfo:{...complete,hasPreviousPage:true}},{nodes:[],pageInfo:{...complete,hasNextPage:true}},
    {totalCount:0,pageInfo:complete}]) {
    f.state.timeline(timeline)
    let marked=false
    await assert.rejects(deleteMergedRemote(f.target,f.run,async()=>{marked=true},false))
    assert.equal(marked,false)
    assert.equal(f.state.writes(),0)
    assert.equal(git(f.remote,'rev-parse',f.ref),f.head)
  }
})
for (const mode of ['race','protect','fork','lose','stacked','reused','rewritten'] as const) integration('guards remote CAS on '+mode,async f=>{
  f.state[mode]()
  let marked=false
  await assert.rejects(deleteMergedRemote(f.target,f.run,async()=>{marked=true},false))
  assert.equal(marked,mode==='race' || mode==='lose')
  if(mode==='lose') {
    await deleteMergedRemote(f.target,f.run,async()=>assert.fail(),true)
    git(f.remote,'update-ref',f.ref,f.head)
    await assert.rejects(deleteMergedRemote(f.target,f.run,async()=>assert.fail(),true))
    assert.equal(f.state.writes(),1)
  } else assert.equal(git(f.remote,'rev-parse',f.ref),mode==='race' ? f.mergeOid : f.head)
})
integration('a fresh scheduler drains journaled debt after restart and ignores inherited tasks',async f=>{
  git(f.root,'worktree','remove',f.writer)
  const values=new Map<string,unknown>([['installation','mine']])
  const store={get:async<T>(key:string)=>(structuredClone(values.get(key)) ?? null) as T|null,
    set:async(key:string,value:unknown)=>{values.set(key,structuredClone(value))}}
  const config={projectId:'p',repository,id:'run',base,agent:'codex',maxRemediations:0}
  const owner={installation:'mine',repositoryId,viewerId}
  const claim:Claim={repository,branch,developer:'user',installation:'mine',execution:'run-1',generation:1,
    issue:1,pr:2,state:'released',claimedAt:1,heartbeatAt:1,expiresAt:2}
  const task:PipelineTask={workspace:'writer',number:1,pr:2,localBranch:branch,branch,title:'Feature',head:f.head,approvedHead:f.head,
    authoredHead:f.head,dependsOn:[],phase:'complete',attempts:0,activity:[],terminals:[]}
  const queue=()=>mergedCleanupQueue(store,repository,f.run,async()=>claim,async()=>f.root,()=>{},()=>{})
  await queue().enqueue(config,task,claim,owner)
  assert.equal(values.size,1)
  task.cleanupJournal={writer:{branch,head:f.head,common:f.proof.common,path:f.writer,confirmed:true,removedBranch:f.removed}}
  await publicationCreated(store,claim,owner)
  await queue().enqueue(config,task,claim,owner)
  const busy=join(f.proof.common,'refs','heads',branch+'.lock')
  await writeFile(busy,'',{flag:'wx'})
  await queue().retry()
  assert.equal(f.state.writes(),1)
  assert.equal(git(f.remote,'for-each-ref',f.ref),'')
  assert.equal(git(f.root,'rev-parse',f.ref),f.head)
  await rm(busy)
  // Expire the persisted five-minute deadline before constructing the next scheduler.
  const debt=values.get('merged-ref-debt.v1.run-1') as {next:number}
  assert.ok(debt.next>Date.now())
  debt.next=0
  await queue().retry()
  assert.equal(git(f.root,'for-each-ref',f.ref),'')
  await queue().enqueue(config,task,claim,owner)
  await queue().retry()
  assert.equal(f.state.writes(),1)
})
