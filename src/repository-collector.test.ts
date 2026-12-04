import { assert, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { devNull, tmpdir } from 'node:os'
import { collectMergedBranches, inspectCollectionCheckout, type RepositoryCollectionInput } from './repository-collector'

function run(path:string,args:string[],stdin?:string) {
  return execFileSync('git',['-c','core.hooksPath='+devNull,'-c','commit.gpgSign=false',...args],
    {cwd:path,input:stdin,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']}).replace(/[\r\n]+$/,'')
}
async function setup(temp:string) {
  const root=join(temp,'checkout'), remote=join(temp,'server'), branch='alice/feature'
  run(temp,['init','-q','-b','main',root])
  run(temp,['init','-q','--bare',remote])
  const commit=()=>run(root,['-c','user.name=Test','-c','user.email=test@example.test','commit','-q','--allow-empty','-m','change'])
  commit()
  const tip=run(root,['rev-parse','HEAD'])
  commit()
  const base=run(root,['rev-parse','HEAD'])
  run(root,['branch',branch,tip])
  run(root,['remote','add','origin','https://github.com/example/repo.git'])
  run(root,['config','branch.'+branch+'.remote','origin'])
  run(root,['config','branch.'+branch+'.merge','refs/heads/'+branch])
  const tracking='refs/remotes/origin/'+branch
  run(root,['update-ref',tracking,tip])
  run(root,['push','--quiet',remote,'main',branch])
  const ref=(path:string)=>run(path,['for-each-ref','--format=%(objectname)','refs/heads/'+branch])
  const timestamp='2026-01-01T00:00:00Z'
  // GitHub can return an unfiltered totalCount even when the filtered connection
  // contains zero restoration events.
  const timelineItems={totalCount:3,nodes:[] as {__typename:string}[],pageInfo:{hasNextPage:false,hasPreviousPage:false}}
  const pr={id:'PR',number:10,state:'MERGED',mergedAt:timestamp,updatedAt:timestamp,headRefName:branch,
    baseRefName:'main',headRefOid:tip,isCrossRepository:false,author:{id:'user'},headRepository:{id:'repo'},
    baseRepository:{id:'repo'},mergeCommit:{oid:base},commits:{nodes:[{commit:{oid:tip}}]},timelineItems}
  const input:RepositoryCollectionInput={projectId:'project',nodeId:'repo',viewerId:'user',path:root,repository:'example/repo',enabledAt:Date.parse(timestamp)-1000}
  const state={enabled:true,user:'user',permission:'WRITE',protected:false,rules:[] as unknown[],rulesDenied:false,listed:[] as unknown[],classic:[] as string[],openBase:0,
    openHead:0,partial:false,more:false,reused:false,compare:'identical',onProof:()=>{},beforePush:()=>{},beforeTxn:()=>{},proofs:0,queries:0}
  const gh=async(args:string[])=>{
    state.queries++
    if (args[3].includes('/rules/branches/')) {
      if (state.rulesDenied) throw new Error('Rules unavailable')
      return JSON.stringify(state.rules)
    }
    if (args[3].includes('/branches?protected=false&')) return JSON.stringify(state.listed)
    if (args[3].includes('/branches/')) return JSON.stringify({name:branch,protected:state.protected,commit:{sha:ref(remote)}})
    if (args[3].includes('/compare/')) return JSON.stringify({status:state.compare,merge_base_commit:{sha:base}})
    const list=args.some(arg=>arg.includes('query ListMerged'))
    if (!list) { state.proofs++;state.onProof() }
    const remoteTip=ref(remote)
    const source=remoteTip?{name:branch,prefix:'refs/heads/',target:{oid:remoteTip},branchProtectionRule:state.protected?{id:'rule'}:null,
      refUpdateRule:null,associatedPullRequests:{totalCount:state.openHead}}:null
    const repository={id:'repo',nameWithOwner:input.repository,isFork:false,isArchived:false,viewerPermission:state.permission,defaultBranchRef:{name:'main',target:{oid:base}},
      pullRequests:{nodes:[{...pr,headRef:source}],pageInfo:{hasNextPage:state.more,endCursor:'next'}},pullRequest:pr,ref:source,
      asBase:{totalCount:state.openBase},history:{nodes:[{id:'PR'}],totalCount:state.reused?2:1},
      branchProtectionRules:{nodes:state.classic.map(pattern=>({pattern})),pageInfo:{hasNextPage:false}}}
    return JSON.stringify({data:{viewer:{id:state.user},repository},...(state.partial?{errors:[{}]}:{})})
  }
  const git=async(path:string,args:string[],stdin?:string,isolated?:boolean,confirm?:()=>Promise<boolean>)=>{
    if (args.includes('push')) {
      assert.equal(isolated,true)
      assert.ok(path!==root)
      assert.ok(args.includes('--force-with-lease=refs/heads/'+branch+':'+tip))
      state.beforePush()
      return run(path,args.map(a=>a==='https://github.com/example/repo.git'?remote:a),stdin)
    }
    if (confirm) {
      if (!await confirm()) throw new Error('Changed transaction')
      state.beforeTxn()
      return run(path,args,stdin+'commit\n')
    }
    return run(path,args,stdin)
  }
  const scan=()=>collectMergedBranches(input,{isEnabled:()=>state.enabled,branchInUse:async()=>false,git,gh})
  return {input,root,remote,branch,tracking,tip,base,ref,state,pr,gh,git,scan}
}
async function fixture(check:(f:Awaited<ReturnType<typeof setup>>,dir:string)=>Promise<void>) {
  const dir=await mkdtemp(join(tmpdir(),'orca-collector-test-'))
  try { await check(await setup(dir),dir) }
  finally { await rm(dir,{recursive:true,force:true}) }
}

test('collects the two exact refs and repeats without more changes',()=>fixture(async f=>{
  const first=await f.scan()
  assert.deepEqual(first,{scanned:1,localDeleted:1,remoteDeleted:1,retained:0,partial:false})
  assert.equal(f.ref(f.root),'')
  assert.equal(f.ref(f.remote),'')
  assert.equal(run(f.root,['for-each-ref','--format=%(objectname)',f.tracking]),'')
  assert.equal(run(f.root,['config','--get','branch.'+f.branch+'.remote']),'origin')
  assert.deepEqual(await f.scan(),{scanned:1,localDeleted:0,remoteDeleted:0,retained:0,partial:false})
}))

test('a second clone cleans its local copy after remote deletion, using production Git',()=>fixture(async(f,temp)=>{
  const clone=join(temp,'second-clone')
  run(temp,['clone','-q','-b','main',f.remote,clone])
  run(clone,['branch','--track',f.branch,'origin/'+f.branch])
  run(clone,['remote','set-url','origin','https://github.com/example/repo.git'])
  assert.equal((await f.scan()).remoteDeleted,1)
  assert.equal(f.ref(clone),f.tip)
  const pin=await inspectCollectionCheckout(clone)
  const result=await collectMergedBranches({...f.input,path:clone,expectedCheckout:pin.checkout},{gh:f.gh,isEnabled:()=>true})
  assert.equal(result.localDeleted,1)
  assert.equal(result.remoteDeleted,0)
  assert.equal(f.ref(clone),'')
  assert.equal(run(clone,['for-each-ref','--format=%(objectname)',f.tracking]),'')
}))

test('retains moved or symbolic tracking refs and names outside the configured upstream mapping',()=>fixture(async f=>{
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  run(f.root,['update-ref',f.tracking,f.base,f.tip])
  assert.equal((await f.scan()).localDeleted,1)
  assert.equal(run(f.root,['rev-parse',f.tracking]),f.base)

  run(f.root,['branch',f.branch,f.tip])
  run(f.root,['update-ref','refs/remotes/origin/other',f.tip])
  run(f.root,['symbolic-ref',f.tracking,'refs/remotes/origin/other'])
  assert.equal((await f.scan()).localDeleted,1)
  assert.equal(run(f.root,['symbolic-ref',f.tracking]),'refs/remotes/origin/other')

  run(f.root,['branch',f.branch,f.tip])
  run(f.root,['symbolic-ref','--delete',f.tracking])
  run(f.root,['update-ref',f.tracking,f.tip])
  run(f.root,['config','remote.origin.fetch','+refs/heads/*:refs/remotes/custom/*'])
  run(f.root,['update-ref','refs/remotes/custom/'+f.branch,f.tip])
  assert.equal((await f.scan()).localDeleted,1)
  assert.equal(run(f.root,['rev-parse',f.tracking]),f.tip)
  assert.equal(run(f.root,['rev-parse','refs/remotes/custom/'+f.branch]),f.tip)
}))

test('an updated tracking ref invalidates the entire pending local deletion',()=>fixture(async f=>{
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  f.state.beforeTxn=()=>run(f.root,['update-ref',f.tracking,f.base,f.tip])
  assert.equal((await f.scan()).localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
  assert.equal(run(f.root,['rev-parse',f.tracking]),f.base)
}))

test('native Git retains a tracking ref that became a symbolic alias at the same SHA during deletion',()=>fixture(async f=>{
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  run(f.root,['update-ref','refs/remotes/origin/other',f.tip])
  let swapped=false
  const r=await collectMergedBranches(f.input,{gh:f.gh,isEnabled:()=>{
    if (f.state.proofs===2 && !swapped) {
      run(f.root,['symbolic-ref',f.tracking,'refs/remotes/origin/other'])
      swapped=true
    }
    return true
  }})
  assert.ok(swapped)
  assert.equal(r.localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
  assert.equal(run(f.root,['symbolic-ref',f.tracking]),'refs/remotes/origin/other')
}))

test('another author keeps their remote and local branches',()=>fixture(async f=>{
  f.pr.author.id='teammate'
  assert.equal((await f.scan()).localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
  assert.equal(f.ref(f.remote),f.tip)
}))

test('an older first list page cannot authorize a mutation after write access changes',()=>fixture(async f=>{
  const firstPage=await f.gh(['api','--hostname','github.com','graphql','query ListMerged'])
  f.state.permission='READ'
  const result=await collectMergedBranches(f.input,{firstPage,gh:f.gh,git:f.git,
    isEnabled:()=>true,branchInUse:async()=>false})
  assert.equal(result.scanned,1)
  assert.equal(result.remoteDeleted+result.localDeleted,0)
  assert.equal(f.ref(f.remote),f.tip)
  assert.equal(f.ref(f.root),f.tip)
}))

test('preserves occupied and dirty linked worktrees and locks their observed HEADs',()=>fixture(async(f,temp)=>{
  const linked=join(temp,'linked')
  run(f.root,['worktree','add','-q',linked,f.branch])
  await writeFile(join(linked,'untracked.txt'),'local')
  assert.equal((await f.scan()).retained,1)
  assert.equal(f.ref(f.remote),f.tip)
  assert.equal(await readFile(join(linked,'untracked.txt'),'utf8'),'local')
  run(linked,['switch','-qc','another'])
  f.state.beforeTxn=()=>run(linked,['switch','-q',f.branch])
  assert.equal((await f.scan()).localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
}))

test('single-step operation markers in a detached worktree retain both refs',()=>fixture(async f=>{
  run(f.root,['switch','--detach'])
  for (const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD']) {
    const path=join(run(f.root,['rev-parse','--absolute-git-dir']),marker)
    await writeFile(path,f.base+'\n',{flag:'wx'})
    assert.equal((await f.scan()).retained,1)
    assert.equal(f.ref(f.root),f.tip)
    assert.equal(f.ref(f.remote),f.tip)
    await rm(path)
  }
}))

test('uses distinct expected-tip leases for races at push and local update',()=>fixture(async f=>{
  f.state.beforePush=()=>run(f.remote,['update-ref','refs/heads/'+f.branch,f.base,f.tip])
  assert.equal((await f.scan()).remoteDeleted,0)
  assert.equal(f.ref(f.remote),f.base)
  assert.equal(f.ref(f.root),f.tip)
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.base])
  f.state.beforeTxn=()=>run(f.root,['update-ref','refs/heads/'+f.branch,f.base,f.tip])
  assert.equal((await f.scan()).localDeleted,0)
  assert.equal(f.ref(f.root),f.base)
}))

test('unoccupied local refs can be collected from a linked checkout while another branch is checked out',()=>fixture(async(f,temp)=>{
  const linked=join(temp,'linked')
  run(f.root,['worktree','add','-q','-b','other',linked])
  f.input.path=linked
  await writeFile(join(f.root,'untracked.txt'),'work in progress')
  const result=await f.scan()
  assert.equal(result.remoteDeleted,1)
  assert.equal(result.localDeleted,1)
  assert.equal(await readFile(join(f.root,'untracked.txt'),'utf8'),'work in progress')
}))

test('rejects multiple origin URLs, push redirection, subdirectories and an old checkout pin',()=>fixture(async f=>{
  const initial=await inspectCollectionCheckout(f.root)
  assert.deepEqual(await inspectCollectionCheckout(f.root),initial)
  run(f.root,['config','--add','remote.origin.url','https://github.com/example/second.git'])
  await assert.rejects(()=>inspectCollectionCheckout(f.root))
  run(f.root,['config','--replace-all','remote.origin.url','https://github.com/example/repo.git'])
  run(f.root,['config','remote.origin.pushurl','https://github.com/example/second.git'])
  await assert.rejects(()=>inspectCollectionCheckout(f.root))
  run(f.root,['config','--unset','remote.origin.pushurl'])
  await assert.rejects(()=>inspectCollectionCheckout(join(f.root,'.git')))
  run(f.root,['remote','set-url','origin','git@github.com:example/repo.git'])
  f.input.expectedCheckout=initial.checkout
  const r=await f.scan()
  assert.equal(r.partial,true)
  assert.equal(r.scanned,0)
}))

test('rechecks PR state, dependency PRs, identity and liveness after selection',()=>fixture(async f=>{
  for (const change of [
    ()=>{f.pr.state='OPEN'},()=>{f.state.openHead=1},()=>{f.state.openBase=1},()=>{f.state.user='other'},
    ()=>{f.state.enabled=false},()=>{f.state.permission='READ'},()=>{f.state.protected=true},()=>{f.state.reused=true},
    ()=>{f.pr.commits.nodes[0].commit.oid=f.base},()=>{f.pr.timelineItems.nodes.push({__typename:'HeadRefRestoredEvent'})},
    ()=>{f.pr.timelineItems.pageInfo.hasPreviousPage=true},()=>{f.pr.timelineItems.pageInfo.hasNextPage=true},
    ()=>{run(f.root,['remote','set-url','origin','https://github.com/example/other.git'])}
  ]) {
    f.state.proofs=0
    f.state.onProof=()=>{if (f.state.proofs===2) change()}
    const result=await f.scan()
    assert.equal(result.localDeleted+result.remoteDeleted,0)
    assert.equal(f.ref(f.remote),f.tip)
    assert.equal(f.ref(f.root),f.tip)
    Object.assign(f.state,{enabled:true,user:'user',permission:'WRITE',openHead:0,openBase:0,protected:false,reused:false})
    Object.assign(f.pr,{state:'MERGED',commits:{nodes:[{commit:{oid:f.tip}}]},timelineItems:{totalCount:3,nodes:[],pageInfo:{hasNextPage:false,hasPreviousPage:false}}})
  }
}))

test('missing or ambiguous evidence, cutoff, cancellation and partial pages preserve refs',()=>fixture(async f=>{
  const preserve=async()=>{const r=await f.scan(); assert.equal(r.localDeleted+r.remoteDeleted,0)}
  const enabledAt=f.input.enabledAt
  f.input.enabledAt=Date.parse(f.pr.mergedAt)
  await preserve()
  f.input.enabledAt=enabledAt
  f.input.expectedCheckout='old checkout'
  await preserve()
  delete f.input.expectedCheckout
  for (const name of ['main','develop','release/2.0','stable','integration','autopilot/coordination','autopilot/presence','story/123-managed','-option']) {
    f.pr.headRefName=name
    await preserve()
  }
  f.pr.headRefName=f.branch
  f.pr.baseRefName='release'
  await preserve()
  f.pr.baseRefName='main'
  f.pr.headRepository.id='fork'
  await preserve()
  f.pr.headRepository.id='repo'
  f.state.partial=true
  assert.equal((await f.scan()).partial,true)
  f.state.partial=false
  f.state.rules=[{type:'deletion'}]
  f.state.more=true
  assert.equal((await f.scan()).partial,true)
  f.state.more=false
  f.state.rules=[]
  f.state.compare='diverged'
  await preserve()
  f.state.compare='identical'
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  f.state.classic=['alice/*']
  await preserve()
  f.state.classic=[]
  const controller=new AbortController()
  controller.abort()
  assert.equal((await collectMergedBranches(f.input,{signal:controller.signal,isEnabled:()=>true,gh:f.gh})).scanned,0)
  assert.equal((await collectMergedBranches(f.input,{gh:f.gh})).scanned,0)
  assert.equal(f.ref(f.root),f.tip)
}))

test('an untracked copy at the same OID and a missing upstream both preserve the remote',()=>fixture(async f=>{
  run(f.root,['config','--add','branch.'+f.branch+'.merge','refs/heads/other'])
  assert.equal((await f.scan()).remoteDeleted,0)
  run(f.root,['config','--replace-all','branch.'+f.branch+'.merge','refs/heads/'+f.branch])
  run(f.root,['config','--unset','branch.'+f.branch+'.remote'])
  assert.equal((await f.scan()).remoteDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
  run(f.root,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  assert.equal((await f.scan()).remoteDeleted,0)
  assert.equal(f.ref(f.remote),f.tip)
}))

test('remote collection requires complete workstation occupancy evidence',()=>fixture(async f=>{
  for (const branchInUse of [undefined,async()=>true,async()=>{throw new Error('inventory incomplete')}]) {
    const r=await collectMergedBranches(f.input,{gh:f.gh,git:f.git,isEnabled:()=>true,branchInUse})
    assert.equal(r.remoteDeleted+r.localDeleted,0)
  }
  assert.equal(f.ref(f.remote),f.tip)
}))

test('native Git initializes the isolated push repository before the final occupancy check',()=>fixture(async f=>{
  let checked=false
  const r=await collectMergedBranches(f.input,{isEnabled:()=>true,gh:f.gh,branchInUse:async()=>{
    // This gate is reached only after the real Git executable reads the private
    // global configuration and successfully initializes the temporary bare repo.
    checked=true
    return true
  }})
  assert.ok(checked)
  assert.deepEqual(r,{scanned:1,remoteDeleted:0,localDeleted:0,retained:1,partial:false})
  assert.equal(f.ref(f.remote),f.tip)
}))

test('unavailable rules require positive live membership at the leased SHA; the receipt is valid only for this deletion',()=>fixture(async f=>{
  f.state.rulesDenied=true
  for (const listing of [[],[{name:f.branch,protected:true,commit:{sha:f.tip}}],
    [{name:f.branch,protected:false,commit:{sha:f.base}}],[{name:'elsewhere',protected:false,commit:{sha:f.tip}}]]) {
    f.state.listed=listing
    const result=await f.scan()
    assert.equal(result.remoteDeleted+result.localDeleted,0)
  }
  f.state.listed=[{name:f.branch,protected:false,commit:{sha:f.tip}}]
  const result=await f.scan()
  assert.equal(result.remoteDeleted,1)
  assert.equal(result.localDeleted,1)
  run(f.root,['branch',f.branch,f.tip])
  const later=await f.scan()
  assert.equal(later.localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
}))

test('local deletion requires independent commit reachability from the local default branch',()=>fixture(async f=>{
  run(f.remote,['update-ref','-d','refs/heads/'+f.branch,f.tip])
  run(f.root,['switch','--orphan','fresh'])
  run(f.root,['-c','user.email=test@example.test','-c','user.name=Test','commit','-q','--allow-empty','-m','squashed'])
  run(f.root,['branch','-M','main'])
  assert.equal((await f.scan()).localDeleted,0)
  assert.equal(f.ref(f.root),f.tip)
}))
