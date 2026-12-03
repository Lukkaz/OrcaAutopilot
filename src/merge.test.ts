import { assert, test } from 'orca/testing'
import { mergeEligible, type MergePolicy } from './merge'

const head = 'a'.repeat(40)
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
      reviewDecision:'APPROVED',isCrossRepository:false,mergeQueue:{id:'queue'},mergeQueueEntry:null as null | {headCommit:{oid:string}},changedFiles:1},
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
      return JSON.stringify({data:{viewer:{login:'coordinator'},repository:{pullRequest:data.row}}})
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
  return {data,log,policy,attempt:()=>mergeEligible('org/repo',1,head,async()=>{log.push('verify')},policy,run)}
}
test('serializes competing submissions and reconciles a lost queue response',async()=>{
  const f=fixture()
  f.data.lose=true
  assert.deepEqual(await Promise.all([f.attempt(),f.attempt()]),['queued','queued'])
  assert.equal(f.log.filter(x=>x==='enqueue').length,1)
  assert.deepEqual(f.log.slice(-4),['reserve','verify','enqueue','verify'])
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
