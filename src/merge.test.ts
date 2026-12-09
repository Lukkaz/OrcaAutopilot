import { assert, test } from 'orca/testing'
import { mergeEligible, type MergePolicy } from './merge'
import type { OrcaWorkerApi } from 'orca/worker'
import { engineFor } from './engine'
import { parseConfig } from './config'
import type { PipelineRun } from './pipeline'

const head = 'a'.repeat(40)
function nativePeer(path:string) {
  return {headCommit:{oid:head},pullRequest:{headRefOid:head,baseRefName:'main',changedFiles:1,
    files:{pageInfo:{hasNextPage:false},nodes:[{path,changeType:'MODIFIED'}]}}}
}
function fixture(beforeRead?: (path:string, data:{reviews:{state:string}[]})=>void) {
  const policy: MergePolicy = {mode:'queue',base:'main',checks:[{name:'test',appId:42}],
    humanReviewers:['reviewer'],sensitivePaths:['private'],reserveIntent:async()=>{
      if (log.includes('reserve')) return false
      log.push('reserve')
      return true
    }}
  const log: string[] = []
  const data = {
    row:{id:'pr',state:'OPEN',headRefOid:head,baseRefOid:'b'.repeat(40),baseRefName:'main',author:{login:'author'},isDraft:false,
      reviewDecision:'APPROVED',isCrossRepository:false,mergeQueue:{id:'queue',
        entries:{pageInfo:{hasNextPage:false},nodes:[] as ReturnType<typeof nativePeer>[]}},
      mergeQueueEntry:null as null | {headCommit:{oid:string}},changedFiles:1},
    rules:[{type:'merge_queue',ruleset_id:1},{type:'pull_request',ruleset_id:1,parameters:{
      dismiss_stale_reviews_on_push:true,require_last_push_approval:true,required_approving_review_count:1}},
      {type:'required_status_checks',ruleset_id:1,parameters:{required_status_checks:[{context:'test',integration_id:42}]}}],
    ruleset:{id:1,enforcement:'active',bypass_actors:[] as unknown[]},
    files:[{filename:'src/app.ts',previous_filename:'src/old.ts',status:'renamed'}],
    reviews:[{state:'APPROVED',commit_id:head,user:{login:'reviewer',type:'User'}}],
    runs:{total_count:1,check_runs:[{id:99,name:'test',head_sha:head,status:'completed',conclusion:'success',app:{id:42,slug:'ci'},
      details_url:'https://github.com/org/repo/actions/runs/10/job/20'}]},
    workflow:{workflow_id:123,head_sha:head,event:'pull_request',conclusion:'success'},
    job:{run_id:10,head_sha:head,check_run_url:'https://api.github.com/repos/org/repo/check-runs/99',conclusion:'success'},
    dependencies:{} as Record<string,{number:number;state:string;stateReason:string}>,
    lose:false, apply:true
  }
  const run = async(args:string[])=>{
    if (args.includes('graphql')) {
      if (args.some(a=>a.startsWith('query=mutation'))) {
        log.push('enqueue')
        assert.ok(args.some(a=>a.includes('expectedHeadOid:$head,jump:false')))
        assert.ok(args.includes('head='+head))
        if (data.apply) data.row.mergeQueueEntry={headCommit:{oid:head}}
        if (data.lose) throw new Error('Connection lost')
        return JSON.stringify({data:{enqueuePullRequest:{mergeQueueEntry:{id:'entry'}}}})
      }
      return JSON.stringify({data:{viewer:{id:'V',login:'coordinator'},repository:{id:'R',nameWithOwner:'org/repo',pullRequest:data.row,...data.dependencies}}})
    }
    const path=args[3]
    beforeRead?.(path,data)
    if(path.includes('/rules/')) return JSON.stringify(data.rules)
    if(path.includes('/rulesets/')) return JSON.stringify(data.ruleset)
    if(path.includes('/files?')) return JSON.stringify(data.files)
    if(path.includes('/reviews?')) return JSON.stringify(data.reviews)
    if(path.includes('/check-runs?')) return JSON.stringify(data.runs)
    if(path.endsWith('/actions/runs/10')) return JSON.stringify(data.workflow)
    if(path.endsWith('/actions/jobs/20')) return JSON.stringify(data.job)
    throw new Error('Unexpected GitHub request')
  }
  return {data,log,policy,run,attempt:()=>mergeEligible('org/repo',1,head,async()=>{log.push('verify')},policy,run)}
}
test('the production tick requires deliberate head-bound approval for a supervised admission',async()=>{
  for (const mode of ['automatic','supervised','supervised-head-changed','observe']) {
    const supervised=mode.startsWith('supervised')
    const f=fixture(), repository='org/repo', prefix='engine.v1.p.org.repo.'
    const live={repositoryId:'R',viewerId:'V',viewer:'coordinator',base:'main',sha:f.data.row.baseRefOid}
    const policy=parseConfig({requiredChecks:['test'],guardedQueue:{checks:f.policy.checks,humanReviewers:f.policy.humanReviewers}})
    const run:PipelineRun={config:{id:'run',projectId:'p',repository,base:'main',agent:'codex',maxRemediations:0,assisted:mode!=='automatic'},
      status:'running',tasks:[{number:8,title:'Owned task',branch:'owned',phase:'merge',attempts:0,activity:[],terminals:[],
        pr:1,head,approvedHead:head,dependsOn:[]}]}
    const now=Date.now()
    const claim={repository,issue:8,generation:1,installation:'machine',developer:live.viewer,execution:'run-8',branch:'owned',pr:1,
      state:'active',claimedAt:now,heartbeatAt:now,expiresAt:now+1_200_000}
    const storage=new Map<string,unknown>([[prefix+'run',run],[prefix+'claim.8',claim],[prefix+'intake.clock',{next:now+300_000}],
      [prefix+'context',{...live,policy,installation:'machine',runId:'run',supervised}]])
    const orca={log:()=>{},storage:{get:async(k:string)=>structuredClone(storage.get(k) ?? null),
      set:async(k:string,v:unknown)=>storage.set(k,structuredClone(v))}} as unknown as OrcaWorkerApi
    let reservations=0
    const transport=async (args:string[])=>{
      const pr={number:1,isDraft:false,isCrossRepository:false,headRefName:'owned',baseRefName:'main',state:'OPEN',headRefOid:f.data.row.headRefOid}
      if (args[0]==='pr' && args[1]==='list') return JSON.stringify([pr])
      if (args[0]==='pr' && args[1]==='view') return JSON.stringify({...pr,reviewDecision:'APPROVED',
        statusCheckRollup:[{name:'test',conclusion:'SUCCESS'}],changedFiles:1,files:[{path:'src/app.ts'}]})
      if (args.includes('--include') && args.includes('path=claims/8.json')) return 'HTTP/2 200 OK\r\nDate: '+new Date().toUTCString()+'\r\n\r\n'+
        JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},ref:{target:{oid:head,file:{object:{isTruncated:false,text:JSON.stringify(claim)}}}}}}})
      const scopeQuery=args.find(a=>a.startsWith('query=') && a.includes('s0:object(expression:'))
      if (scopeQuery) {
        const missing=Object.fromEntries([...scopeQuery.matchAll(/(s\d+):object\(/g)].map(([,alias])=>[alias,null]))
        return JSON.stringify({data:{repository:{tip:{oid:head},...missing}}})
      }
      if (args.includes('expr='+head+':merge-intents/1/'+head+'.json')) return JSON.stringify({data:{repository:{object:null}}})
      if (args.some(a=>a.startsWith('query=mutation') && a.includes('createCommitOnBranch'))) {
        if (args.includes('path=merge-intents/1/'+head+'.json')) reservations++
        return JSON.stringify({data:{createCommitOnBranch:{commit:{oid:head}}}})
      }
      return f.run(args)
    }
    const start=()=>engineFor(orca,'p',repository,undefined,{availableMemory:()=>1024**3,readAuthority:async()=>live,verifyDesignation:async()=>{}},transport)
    const engine=start()
    await engine.tasks({readOnly:true})
    assert.equal(f.log.length,0)
    await engine.tick()
    const task=(storage.get(prefix+'run') as PipelineRun).tasks[0]
    assert.equal(task.phase,'approval',task.reason)
    assert.equal(task.submittedHead,mode==='automatic' ? head : undefined)
    assert.equal(reservations,mode==='automatic' ? 1 : 0)
    assert.equal(f.log.filter(s=>s==='enqueue').length,reservations)
    if (supervised) {
      assert.ok((await engine.tasks({readOnly:true}))[0].actions.includes('approve'))
      await engine.tick()
      assert.equal(reservations,0)
      await assert.rejects(engine.action(8,'approve','c'.repeat(40)),/current open PR/)
      await engine.action(8,'approve',head)
      assert.equal(reservations,0)
      if (mode==='supervised-head-changed') f.data.row.headRefOid='c'.repeat(40)
      await start().tick()
      const latest=(storage.get(prefix+'run') as PipelineRun).tasks[0]
      assert.equal(latest.phase,mode==='supervised' ? 'approval' : 'review',latest.reason)
      assert.equal(latest.operatorApproval,undefined)
      assert.equal(reservations,mode==='supervised' ? 1 : 0)
      assert.equal(f.log.filter(s=>s==='enqueue').length,reservations)
    } else await assert.rejects(engine.action(8,'approve',head),/unavailable/)
  }
})
test('serializes competing submissions and reconciles a lost queue response',async()=>{
  const f=fixture()
  f.data.lose=true
  assert.deepEqual(await Promise.all([f.attempt(),f.attempt()]),['queued','queued'])
  assert.equal(f.log.filter(x=>x==='enqueue').length,1)
  assert.deepEqual(f.log.slice(-4),['reserve','verify','enqueue','verify'])
})

test('publishes the normalized rename footprint atomically and only confirms an acknowledged enqueue',async()=>{
  for (const lost of [false,true]) {
    const f=fixture(), paths:string[]=[], confirmations:string[]=[]
    f.data.lose=lost
    f.policy.reserveIntent=async(_intent,changed)=>{ paths.push(...changed); return true }
    f.policy.confirmIntent=async intent=>{ confirmations.push(intent.head) }
    f.data.files[0].previous_filename='SRC/Old.ts'
    assert.equal(await f.attempt(),'queued')
    assert.deepEqual(paths,['src/app.ts','src/old.ts'])
    assert.deepEqual(confirmations,lost ? [] : [head])
  }
})

test('actual native queue paths fence admission, including unknown coverage and rename sources',async()=>{
  for (const reason of ['overlap','old path','rename','partial files','partial queue','changed peer','independent']) {
    const reads:string[]=[]
    const f=fixture(path=>reads.push(path))
    const peer=nativePeer(reason==='overlap' ? 'SRC/App.ts' : reason==='old path' ? 'src/OLD.ts' : 'src/other.ts')
    f.data.row.mergeQueue.entries.nodes.push(peer)
    if (reason==='rename') peer.pullRequest.files.nodes[0].changeType='RENAMED'
    if (reason==='partial files') peer.pullRequest.files.pageInfo.hasNextPage=true
    if (reason==='partial queue') f.data.row.mergeQueue.entries.pageInfo.hasNextPage=true
    if (reason==='changed peer') peer.pullRequest.headRefOid='c'.repeat(40)
    if (reason==='independent') assert.equal(await f.attempt(),'queued')
    else {
      assert.equal(await f.attempt(),'queueBusy')
      assert.ok(!f.log.includes('reserve'))
      assert.ok(!reads.some(p=>/reviews|check-runs|rules/.test(p)))
      f.data.row.mergeQueue.entries={pageInfo:{hasNextPage:false},nodes:[]}
      assert.equal(await f.attempt(),'queued')
    }
  }
})

test('a newly queued conflicting PR seen during final verification holds the owned intent',async()=>{
  const f=fixture(path=>{
    if (path.includes('/check-runs?')) f.data.row.mergeQueue.entries.nodes.push(nativePeer('src/app.ts'))
  })
  assert.equal(await f.attempt(),'queueBusy')
  assert.ok(!f.log.includes('reserve'))
  assert.ok(!f.log.includes('enqueue'))
})

test('a missing or reopened dependency prevents reservation even after initial readiness',async()=>{
  let reopen=true
  const f=fixture(path=>{
    if (reopen && path.includes('/check-runs?')) f.data.dependencies.d8.state='OPEN'
  })
  f.policy.dependencies=[8]
  assert.equal(await f.attempt(),'dependency')
  f.data.dependencies.d8={number:8,state:'CLOSED',stateReason:'COMPLETED'}
  assert.equal(await f.attempt(),'dependency')
  assert.ok(!f.log.includes('reserve'))
  reopen=false
  f.data.dependencies.d8.state='CLOSED'
  assert.equal(await f.attempt(),'queued')
})

test('a stop or policy change after reservation preserves the intent without enqueueing',async()=>{
  const f=fixture()
  await assert.rejects(mergeEligible('org/repo',1,head,async base=>{
    if (base!==undefined) assert.equal(base,f.data.row.baseRefOid)
    if (f.log.includes('reserve')) throw new Error('Emergency stop')
  },f.policy,f.run),/Emergency stop/)
  assert.deepEqual(f.log,['reserve'])
})
test('unconfirmed durable intent suppresses a second enqueue',async()=>{
  const f=fixture()
  f.data.lose=true
  f.data.apply=false
  await assert.rejects(f.attempt(),/unresolved/)
  await assert.rejects(f.attempt(),/unresolved/)
  assert.equal(f.log.filter(x=>x==='enqueue').length,1)
})
test('an allowed reviewer withdrawing approval during CI verification prevents queue reservation',async()=>{
  const f=fixture((path,data)=>{
    if (path.endsWith('/actions/jobs/20')) data.reviews[0].state='DISMISSED'
  })
  f.data.runs.check_runs[0].app.slug='github-actions'
  f.policy.checks[0].workflowId=123
  assert.equal(await f.attempt(),'waiting')
  assert.ok(!f.log.includes('reserve'))
  assert.ok(!f.log.includes('enqueue'))
})
test('GitHub Actions approval binds the actual job and workflow identity',async()=>{
  for(const substitution of ['none','workflow','job','trigger']){
    const f=fixture()
    f.data.runs.check_runs[0].app.slug='github-actions'
    f.policy.checks[0].workflowId=123
    if(substitution==='workflow') f.data.workflow.workflow_id=999
    if(substitution==='job') f.data.job.check_run_url='https://api.github.com/repos/org/repo/check-runs/100'
    if(substitution==='trigger') f.data.workflow.event='pull_request_target'
    if(substitution==='none') assert.equal(await f.attempt(),'queued')
    else {
      await assert.rejects(f.attempt(),/workflow or job/)
      assert.ok(!f.log.includes('reserve'))
    }
  }
})
test('waits for an independent current human review without reserving intent',async()=>{
  for (const change of ['bot','author','stale','pending']){
    const f = fixture()
    if (change==='bot') f.data.reviews[0].user.type='Bot'
    if (change==='author') f.data.row.author.login='reviewer'
    if (change==='stale') f.data.reviews[0].commit_id='d'.repeat(40)
    if (change==='pending') f.data.row.reviewDecision='REVIEW_REQUIRED'
    assert.equal(await f.attempt(),'waiting')
    assert.ok(!f.log.includes('reserve'))
  }
})
test('fails closed on policy, identity, scope and incomplete evidence',async()=>{
  type F = ReturnType<typeof fixture>
  const changes: ((f:F)=>void)[] = [
    f=>{f.policy.mode='manual'},f=>{f.data.ruleset.bypass_actors.push({actor_id:1})},
    f=>{f.data.ruleset.enforcement='evaluate'},f=>{f.data.rules.shift()},
    f=>{f.data.row.headRefOid='c'.repeat(40)},f=>{f.data.row.baseRefName='other'},
    f=>{f.policy.identity={repositoryId:'other',viewerId:'V'}},f=>{f.policy.identity={repositoryId:'R',viewerId:'other'}},
    f=>{f.data.files[0].previous_filename='private/credentials.txt'},f=>{f.data.row.changedFiles=2},
    f=>{f.data.runs.check_runs[0].app.id=43},
    f=>{f.data.runs.total_count=2},f=>{f.data.runs.check_runs[0].conclusion='skipped'},
    f=>{
      f.data.runs.check_runs[0].app.id=15368
      f.policy.checks[0].appId=15368
      f.data.rules[2].parameters!.required_status_checks![0].integration_id=15368
    }
  ]
  for(const change of changes){
    const f=fixture()
    change(f)
    await assert.rejects(f.attempt())
    assert.ok(!f.log.includes('enqueue'))
  }
})
