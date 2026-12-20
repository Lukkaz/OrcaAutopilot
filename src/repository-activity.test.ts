import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { assert } from 'orca/testing'
import { readRepositoryActivity, readRepositoryMergedPage, readRepositoryIssuePage } from './repository-activity'
import { createPullMergePool } from './pr-merge-forecast.ts'

const head = 'a'.repeat(40)
const page = (nodes: unknown[], hasNextPage = false) => ({nodes, pageInfo: {hasNextPage}})
const updatedAt = "2025-10-01T10:11:12Z"
const issue = {updatedAt, number: 7, title: '<b>[run](bad)</b>', subIssuesSummary: {completed: 0, total: 0},
  assignees: page([{login: 'alice'}]), labels: page([{name: 'ai:ready'}])}
const successful = {__typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS'}
const commit = (oid = head, contexts: unknown[] = [successful], more = false, state = 'SUCCESS') =>
  ({nodes: [{commit: {oid, statusCheckRollup: {state, contexts: {...page(contexts, more), totalCount: contexts.length}}}}]})
const pull = {
  updatedAt, number: 12, title: 'Manual contribution', author: {login: 'bob'}, headRefOid: head,
  baseRefName: 'release', isDraft: true, mergedAt: null, reviewDecision: 'REVIEW_REQUIRED',
  commits: commit(), latestReviews: page([]), latestOpinionatedReviews: page([]), files: page([]), closingIssuesReferences: page([
    {number: 7, repository: {nameWithOwner: 'Team/Repo'}},
    {number: 8, repository: {nameWithOwner: 'Else/Repo'}}
  ])
}
const repo = {nameWithOwner: 'Team/Repo', defaultBranchRef: {name: 'main'}, issues: page([issue]), closedIssues: page([]), closedPulls: page([]), open: page([pull]), merged: page([])}
const read = (fields: Record<string, unknown>) => readRepositoryActivity('team/repo', async () =>
  JSON.stringify({data: {repository: {...repo, ...fields}}}))

test('closed history limits do not hide live PR coverage, admission identity, or verified open dependencies',async()=>{
  const issues={...page([{...issue,issueDependenciesSummary:{blockedBy:0}}, {...issue,number:2,
    blockedBy:page([{number:7,state:'OPEN',repository:{nameWithOwner:'TEAM/repo'}},
      {number:4,state:'OPEN',repository:{nameWithOwner:'other/repo'}},{number:5,state:'CLOSED'}],true)}]),totalCount:2}
  const active={...pull,createdAt:updatedAt,mergeStateStatus:'CLEAN',headRefName:'implement',headRepository:{nameWithOwner:'Team/Repo'}}
  const result=await read({issues,open:page([active]),merged:page([],true),mergeQueue:{entries:{
    totalCount:1,nodes:[{position:1,pullRequest:{number:12,title:'In queue'}}]}}})
  assert.equal(result.partial,true)
  assert.equal(result.queueCoverage,'current')
  assert.deepEqual(result.mergeQueueEntries,[{number:12,position:1,title:'In queue'}])
  assert.deepEqual(result.issues.map(i=>[i.blockedBy,i.blockersPartial]),[[[],undefined],[[7],true]])
  assert.deepEqual([result.pulls[0].createdAt,result.pulls[0].mergeStateStatus,result.pulls[0].headRefName],
    [Date.parse(updatedAt),'CLEAN','implement'])
  const limited=await read({issues,open:page([active],true),mergeQueue:null})
  assert.deepEqual([limited.queueCoverage,limited.mergeQueueDepth],['partial',0])
})

test('a null top-level feed marks only its category unavailable and preserves sibling observations', async () => {
  const activity = await readRepositoryActivity('team/repo', async () => JSON.stringify({
    data: {repository: {...repo, issues: null}},
    errors: [{path:['repository','issues'],message:'Issue records unavailable'}]
  }))
  assert.deepEqual(activity.unavailableGroups,['issues'])
  assert.equal(activity.partial,true)
  assert.deepEqual(activity.pulls.map(p=>p.number),[12])
  const knownEmpty=await read({issues:page([])})
  assert.deepEqual(knownEmpty.unavailableGroups ?? [],[])
})

test('uses one host-pinned read with independent PR feeds and literal observational GitHub rows', async () => {
  let calls = 0
  const activity = await readRepositoryActivity('TEAM/Repo', async args => {
    calls++
    assert.deepEqual(args.slice(0, 5), ['api', '--hostname', 'github.com', 'graphql', '-f'])
    assert.deepEqual(args.slice(6), ['-f', 'owner=team', '-f', 'name=repo'])
    assert.ok(args[5].startsWith('query=query '))
    assert.ok((args[5].match(/subIssuesSummary\s*\{ completed total \}/g)?.length ?? 0)>=2)
    assert.equal(args[5].match(/subIssues\(first:12\)/g)?.length, 2)
    assert.ok(args[5].includes('issueDependenciesSummary { blockedBy }'))
    assert.ok(args[5].includes('states:[OPEN]') && args[5].includes('states:[MERGED]'))
    assert.match(args[5],/merged:pullRequests\(first:20,[^)]*\)\s*\{\s*totalCount edges \{ cursor \} nodes \{ \.\.\.activityPull \}/)
    assert.match(args[5],/goalHistory:pullRequests\(first:60,[^)]*\)\s*\{\s*pageInfo \{ hasNextPage endCursor \} nodes \{ number baseRefName mergedAt/)
    assert.ok(args[5].includes('headRefName headRepository { nameWithOwner }'))
    assert.ok(!/mutation|labels:\s*\[/i.test(args[5]))
    return JSON.stringify({data: {repository: {...repo,
      merged: page([{...pull, number: 13, mergedAt: new Date().toISOString()}, {...pull, number: 14, mergedAt: '2001-01-01T00:00:00Z'}])}}})
  })
  assert.equal(calls, 1)
  assert.equal(activity.repository, 'team/repo')
  assert.equal(activity.partial, false)
  assert.equal(activity.base, 'main')
  assert.deepEqual(activity.issues, [{updatedAt:Date.parse(updatedAt), number: 7, title: issue.title, assignees: ['alice'], labels: ['ai:ready'], url: 'https://github.com/team/repo/issues/7'}])
  assert.equal(activity.pulls.length, 3)
  assert.equal(activity.pulls[2].number,14)
  assert.deepEqual(activity.pulls[0], {updatedAt:Date.parse(updatedAt), number: 12, title: pull.title, author: 'bob', head, base: 'release', draft: true, merged: false,
    review: 'REVIEW_REQUIRED', checks: 'SUCCESS', issues: [7], url: 'https://github.com/team/repo/pull/12', overlaps: [], pathsPartial: false, prMergeForecastReason:'unverified'})
  assert.equal(activity.pulls[1].merged, true)
  assert.equal(activity.pulls[1].base, 'release')
})

function linkedPullFixture() {
  const now=Date.now(), at=(minutesAgo:number)=>new Date(now-minutesAgo*60_000).toISOString()
  const source={nameWithOwner:'team/repo'}, one=(node:unknown)=>({nodes:[node],totalCount:1})
  const sample=(number:number,merged:boolean)=>{
    const opened=merged ? 1000 : 15, closed=merged ? at(opened-60) : null
    return {number,repository:source,baseRefName:'main',state:merged ? 'MERGED':'OPEN',
      isCrossRepository:false,createdAt:at(opened),mergedAt:closed,
      goalIssue:one({number:number+100,repository:source,state:merged ? 'CLOSED':'OPEN',stateReason:merged ? 'COMPLETED':null,
        createdAt:at(opened+90),closedAt:closed,subIssuesSummary:{total:0},issueDependenciesSummary:{blockedBy:0},
        closing:one({number,repository:source}),changes:{pageInfo:{hasPreviousPage:false},nodes:merged ?
          [{__typename:'ClosedEvent',closer:{__typename:'PullRequest',number,repository:source}}]:[]}})}
  }
  const skipped={...successful,conclusion:'SKIPPED'}
  const current={...pull,...sample(12,false),headRefName:'feature',headRepository:source,updatedAt:at(1),
    closingIssuesReferences:page([{number:112,repository:source}]),mergeStateStatus:'CLEAN',mergeable:'MERGEABLE',
    reviewDecision:null,commits:commit(head,[successful,skipped])}
  const history=[...Array(20).fill(null),...Array.from({length:3},(_,i)=>sample(i+20,true))]
  const run=(overrides:Record<string,unknown>,rows:unknown[]=history)=>read({open:page([{...current,...overrides}]),goalHistory:{nodes:rows}})
  return {now,at,sample,one,current,run,history,skipped}
}

test('falls back to a smaller rich read on a resource failure and retains the historical commit identity',async()=>{
  const {current,history}=linkedPullFixture()
  let calls=0
  const a=await readRepositoryActivity('team/repo',async args=>{
    calls++
    if (calls===1) throw Error('gh operation failed (connectivity or timeout).')
    assert.ok(args[5].includes('open:pullRequests(first:6,'))
    assert.match(args[5],/checkpointDraft:[\s\S]*headRefOid\s*}/)
    return JSON.stringify({data:{repository:{...repo,open:page([current]),goalHistory:{nodes:history}}}})
  })
  assert.equal(calls,2)
  assert.equal(a.pulls[0].branchIssue,112)
})

test('a full raw branch index remains valid when reviewer data fills the display budget',async()=>{
  const {current,history}=linkedPullFixture()
  const approvals=page(Array.from({length:20},(_,i)=>({state:'APPROVED',author:{__typename:'User',login:'a'.repeat(70)+i},commit:{oid:head}})))
  const noise=Array.from({length:29},(_,i)=>({...current,number:200+i,headRefName:'other-'+i,title:'t'.repeat(256),
    reviewDecision:'APPROVED',latestReviews:approvals,goalIssue:{totalCount:0,nodes:[]},closingIssuesReferences:page([])}))
  const tracking={branchNames:['feature'],branches:[],records:[],repositoryId:'R',viewerId:'V',save:async()=>{}}
  const a=await readRepositoryActivity('team/repo',async()=>JSON.stringify({data:{viewer:{id:'V'},repository:{
    ...repo,id:'R',open:{...page([...noise,current]),totalCount:30},goalHistory:{nodes:history}
  }}}),tracking)
  assert.ok(a.pulls.length<30)
  assert.equal(a.queueCoverage,'partial')
  assert.equal(a.pulls.find(p=>p.headRefName==='feature')?.branchIssue,112)
})

test('recovers an off-page worktree and includes unresolved peers beyond the rich activity feed',async()=>{
  const {current,at,sample,history,one}=linkedPullFixture()
  const target={...current,createdAt:at(25)}
  const headOnly={...current,goalIssue:{nodes:[],totalCount:0},closingIssuesReferences:page([])}
  const first=Array.from({length:30},(_,i)=>({...headOnly,number:200+i,headRefName:'other-'+i}))
  const samplePeer=sample(18,false)
  const unresolved={...headOnly,...samplePeer,headRefName:'older-work',createdAt:at(120),
    goalIssue:one({...samplePeer.goalIssue.nodes[0] as object,createdAt:at(200)})}
  const tracking={branches:[],branchNames:['feature'],records:[],repositoryId:'R',viewerId:'V',save:async()=>{}}
  let mode='fork',continued=0,details=0
  const read=()=>readRepositoryActivity('team/repo',async args=>{
    const query=args[5]
    const shared={id:'R',nameWithOwner:'team/repo'}
    const collision={...headOnly,number:61,headRefName:'feature',baseRefName:'release',
      isCrossRepository:mode!=='ambiguous',headRepository:{nameWithOwner:mode==='ambiguous' ? 'team/repo' : 'fork/repo'}}
    let fields
    if (query.includes('query OpenForecastPeers')) {
      continued++
      assert.ok(args.includes('after=cursor30'))
      fields={...shared,open:{...page([mode==='duplicate' ? first[0] : target,unresolved,collision]),totalCount:33}}
    } else if (query.includes('query OpenBranchDetails')) {
      details++
      fields={...shared,p12:{...target,headRefOid:mode==='moved' ? 'b'.repeat(40) : head},p61:collision}
    } else fields={...repo,...shared,open:{totalCount:33,nodes:first,pageInfo:{hasNextPage:true,endCursor:'cursor30'}},
      goalHistory:{nodes:history}}
    return JSON.stringify({data:{viewer:{id:'V'},repository:fields}})
  },tracking)
  const result=await read(),observed=result.pulls.find(p=>p.number===12)
  assert.equal(result.openPullTotal,33)
  assert.equal(result.queueCoverage,'partial')
  assert.equal(observed?.branchIssue,112)
  assert.equal(observed?.goalForecastRange?.cohort,'checkpoint')
  assert.equal(observed?.goalForecastRange?.censored,1)
  assert.equal(observed?.pathsPartial,true)
  assert.equal(continued,1)
  assert.equal(details,1)
  mode='ambiguous'
  assert.equal((await read()).pulls.find(p=>p.number===12)?.branchIssue,undefined)
  mode='moved'
  assert.equal((await read()).pulls.some(p=>p.number===12),false)
  mode='duplicate'
  assert.equal((await read()).pulls.some(p=>p.number===12),false)
})

test('delayed linked PR enrichment cannot refresh the issue observation or shift a fortnight boundary',async t=>{
  const now=Date.now()
  let clock=now
  t.mock.method(Date,'now',()=>clock)
  const closedAt=new Date(now-14*86400000+1000).toISOString()
  const closed={number:100,closedAt,updatedAt:closedAt,stateReason:'COMPLETED'}
  const activity=await readRepositoryActivity('team/repo',async args=>{
    if (args[5].includes('query LinkedOpenPulls')) clock+=7*60_000
    return JSON.stringify({data:{viewer:{id:'V1'},repository:{...repo,id:'R1',issues:{...page([]),totalCount:0},
      closedIssues:page([{...issue,...closed}]),delivery:page([closed])}}})
  },undefined,{viewerId:'V1',repositoryId:'R1',selections:[{projectId:'p',workspaceId:'w',branch:'feature',number:12}]})
  assert.equal(clock,now+7*60_000)
  assert.equal(activity.observedAt,now)
  assert.equal(activity.completionHistory?.recent,1)
})

test('reads current-head milestones for a blocked review and rejects mismatched supplemental heads',async()=>{
  const {current,at}=linkedPullFixture()
  let sideHead=head
  const fetch=async(args:string[])=>{
    const detail=args[5].includes('query MilestoneDetails')
    const fields=detail ? {
      milestoneBase:{name:'main',branchProtectionRule:null,refUpdateRule:null,rules:{...page([
        {type:'REQUIRED_STATUS_CHECKS',parameters:{requiredStatusChecks:[{context:'unit'}]}},
        {type:'PULL_REQUEST',parameters:{requiredApprovingReviewCount:1}}
      ])}},p12:{number:12,headRefOid:sideHead,reviewDecision:'REVIEW_REQUIRED',author:{login:'writer'},
        milestoneCommits:{totalCount:1,...commit(head,[{...successful,name:'unit',startedAt:at(12),completedAt:at(8)}])},
        milestoneReviews:{...page([]),totalCount:0},milestoneHeadEvents:page([])}
    } : {...repo,open:page([{...current,commits:{...current.commits,totalCount:1},mergeStateStatus:'BLOCKED',reviewDecision:'REVIEW_REQUIRED'}]),
      goalHistory:{nodes:[]}}
    return JSON.stringify({data:{viewer:{id:'V1'},repository:{...fields,id:'R1',nameWithOwner:'team/repo'}}})
  }
  const readSteps=async()=>(await readRepositoryActivity('team/repo',fetch)).pulls[0]
  const waiting=await readSteps()
  assert.equal(waiting.goalEligible,undefined)
  assert.equal(waiting.goalSteps?.ci,'passed')
  assert.equal(waiting.goalSteps?.review,'waiting')
  assert.equal(waiting.goalSteps?.remaining,67)
  sideHead='c'.repeat(40)
  assert.equal((await readSteps()).goalSteps?.remaining,undefined)
})

test('activity and its forecast journal are JSON-safe with CI only, review only or neither',async()=>{
  const {current,at}=linkedPullFixture()
  for (const gates of ['ci','review','neither']) {
    const reviewDecision=gates==='review' ? 'APPROVED' : null
    const commits={...commit(head,gates==='ci' ? [{...successful,name:'unit',completedAt:at(2)}] : []),totalCount:1}
    const fetch=async(args:string[])=>{
      const fields=args[5].includes('query MilestoneDetails') ? {
        milestoneBase:{name:'main',branchProtectionRule:null,refUpdateRule:null,rules:page([])},
        p12:{number:12,headRefOid:head,reviewDecision,author:current.author,milestoneCommits:commits,
          milestoneReviews:{...page([]),totalCount:0},milestoneHeadEvents:page([])}
      } : {...repo,open:page([{...current,commits,reviewDecision}]),merged:page([{...pull,number:13,mergedAt:at(1)}]),goalHistory:{nodes:[]}}
      return JSON.stringify({data:{viewer:{id:'V'},repository:{...fields,id:'R',nameWithOwner:'team/repo'}}})
    }
    let journal:unknown
    const activity=await readRepositoryActivity('team/repo',fetch,{repositoryId:'R',viewerId:'V',branches:[],records:[],
      save:async()=>{},journal:{records:[],save:async rows=>{journal=rows}}})
    assert.deepEqual(activity.pulls.map(pr=>pr.number),[12,13])
    assert.deepEqual(activity.issues.map(issue=>issue.number),[7])
    const steps=activity.pulls[0].goalSteps!
    assert.equal(steps.ci,gates==='ci' ? 'passed' : undefined)
    assert.equal(steps.review,gates==='review' ? 'passed' : undefined)
    assert.deepEqual(activity,JSON.parse(JSON.stringify(activity)))
    assert.ok(Array.isArray(journal) && journal.length===1)
    assert.deepEqual(journal,JSON.parse(JSON.stringify(journal)))
  }
})

test('carries an earlier estimate, caches verified older timelines and scores closure after the PR leaves the feed',async t=>{
  const {now,at,sample,current,history}=linkedPullFixture()
  let observedAt=now
  t.mock.method(Date,'now',()=>observedAt)
  const archive:NonNullable<import('./pre-pr-estimate').PrePrRead['archive']>={}
  const journal:import('./pr-forecast-journal').IssuedForecast[]=[]
  const initial={branch:'feature',issue:112,startedAt:now-40*60_000,eta:now+40*60_000,basis:'issues' as const,samples:3}
  const tracking={branches:[],records:[initial],repositoryId:'repo',viewerId:'viewer',archive,save:async()=>{},
    journal:{records:journal,save:async(rows:typeof journal)=>{journal.splice(0,journal.length,...rows)}}}
  let archiveCalls=0
  const tracked=async (secondPage:boolean,completion?:ReturnType<typeof sample>)=>{
    observedAt+=1000
    const item={...current,createdAt:at(25)}
    return readRepositoryActivity('team/repo',async args=>{
      const older=args[5].includes('query OlderGoalHistory')
      if (older) { archiveCalls++; observedAt+=1000 }
      const goalHistory=older ? (archiveCalls===1 ? {nodes:history,pageInfo:{hasNextPage:true,endCursor:'last'}} :
        {nodes:[sample(25,true)],pageInfo:{hasNextPage:false}}) : {nodes:[],pageInfo:{hasNextPage:secondPage,endCursor:'next'}}
      return JSON.stringify({data:{viewer:{id:'viewer'},repository:{...repo,id:'repo',open:page(completion ? [] : [item]),
        goalHistory,...(completion && {forecastPull12:completion})}}})
    },tracking)
  }
  const carried=await tracked(false)
  assert.equal(carried.prePrPredictions?.[0].eta,initial.eta)
  assert.equal(carried.checkpointAccuracy?.issued,1)
  assert.equal(journal[0].source,'earlier')
  const extended=await tracked(true)
  assert.equal(extended.observedAt,now+2000)
  assert.equal(archive.at,extended.observedAt)
  assert.equal(extended.pulls[0].goalForecastRange?.cohort,'checkpoint')
  assert.equal(extended.pulls[0].goalForecastRange?.samples,4)
  assert.equal(journal[0].checkpointModel,3)
  assert.equal(extended.prePrPredictions,undefined)
  await tracked(true)
  assert.equal(archiveCalls,2)
  const completed=sample(12,true)
  completed.createdAt=at(25)
  completed.mergedAt=new Date(observedAt).toISOString()
  Object.assign(completed.goalIssue.nodes[0] as object,{closedAt:completed.mergedAt})
  const scored=await tracked(false,completed)
  assert.equal(scored.checkpointAccuracy?.scored,1)
})

test('clean successful checks with skips can use history beyond the rendered PR window',async()=>{
  const {run,at,one,current,sample,history,skipped}=linkedPullFixture()
  const result=await run({})
  assert.equal(result.pulls.length,1)
  assert.equal(result.pulls[0].goalForecast?.samples,3)
  assert.equal(result.pulls[0].checks,'SOME_SKIPPED')
  const green=(minutesAgo:number)=>commit(head,[{...successful,completedAt:at(minutesAgo)}])
  const olderCurrent={createdAt:at(120),goalIssue:one({...current.goalIssue.nodes[0] as object,createdAt:at(210)}),commits:green(3)}
  const afterChecks=[10,15,20,25,30].map((delay,i)=>({...sample(i+20,true),headRefOid:head,commits:green(940+delay)}))
  const after=(await run(olderCurrent,afterChecks)).pulls[0]
  assert.equal(after.goalHistoryEvidence?.stillOpenAtAge,0)
  assert.equal(after.goalForecast,undefined)
  assert.deepEqual(after.goalForecastRange,{cohort:'green-head',issueStartedAt:Date.parse(at(210)),samples:5,
    censored:0,eta:Date.parse(at(-17)),etaLow:Date.parse(at(-7)),etaHigh:Date.parse(at(-27))})
  const blocked=(await run({...olderCurrent,mergeStateStatus:'BLOCKED'},afterChecks)).pulls[0]
  assert.equal(blocked.goalForecastRange,undefined)
  assert.equal(blocked.goalHistoryEvidence,undefined)
  assert.equal((await run({},history.slice(0,20))).pulls[0].goalForecast,undefined)
  assert.equal((await run({},[...history,...Array(38).fill(null)])).pulls[0].goalForecast,undefined)
  for (const hold of [{mergeable:'UNKNOWN'},{baseRefName:'stacked'},{mergeStateStatus:'BLOCKED'},
    {commits:commit(head,[skipped])},{commits:commit(head,[successful,skipped],true)},
    {commits:commit(head,[successful,skipped,{...successful,conclusion:'NEUTRAL'}])},
    {commits:commit(head,[successful,skipped,{...successful,conclusion:'FAILURE'}])},
    {commits:commit('b'.repeat(40),[successful,skipped])}]) {
    assert.equal((await run(hold)).pulls[0].goalForecast,undefined)
  }
})

test('only an unambiguous same-repository open head can identify a branch issue',async()=>{
  const current={...pull,number:212,headRefName:'feat/a',headRepository:{nameWithOwner:'TEAM/Repo'},
    closingIssuesReferences:page([{number:138,repository:{nameWithOwner:'team/repo'}}])}
  const source=await read({open:page([current,{...current,number:215,headRepository:{nameWithOwner:'fork/repo'}}])})
  const match=source.pulls[0]
  assert.deepEqual([match.branchIssue,match.headRefName,match.headRepository],[138,'feat/a','team/repo'])
  assert.equal(source.pulls[1].branchIssue,undefined)
  for (const open of [page([current],true),page([current,{...current,number:213,baseRefName:'release/2'}]),
    page([{...current,closingIssuesReferences:page([{number:138,repository:{nameWithOwner:'fork/repo'}}])}]),
    page([{...current,closingIssuesReferences:page(current.closingIssuesReferences.nodes,true)}]),
    page([{...current,closingIssuesReferences:page([...current.closingIssuesReferences.nodes,{number:5,repository:{nameWithOwner:'fork/repo'}}])}])]) {
    assert.ok((await read({open})).pulls.every(pr=>pr.branchIssue===undefined))
  }
})

test('the repository scan keeps conditional merge timing separate from issue closure and exposes PR-specific rejection reasons',async()=>{
  const now=Date.now(), minute=60_000, at=(minutesAgo:number)=>new Date(now-minutesAgo*minute).toISOString()
  const ref={nameWithOwner:'team/repo'}, noIssue={nodes:[],totalCount:0}
  const current={...pull,repository:ref,baseRefName:'main',headRefName:'topic',headRepository:ref,state:'OPEN',
    isCrossRepository:false,goalIssue:noIssue,closingIssuesReferences:page([]),createdAt:at(10),updatedAt:at(0),
    isDraft:false,mergeable:'MERGEABLE',mergeStateStatus:'UNSTABLE',reviewDecision:null,
    commits:commit(head,[{__typename:'CheckRun',status:'IN_PROGRESS',conclusion:null}],false,'PENDING')}
  const history=[30,60,90,120].map((duration,index)=>({number:100+index,repository:ref,baseRefName:'main',state:'MERGED',
    isCrossRepository:false,goalIssue:noIssue,createdAt:at(1440),mergedAt:at(1440-duration)}))
  const observed=await read({goalHistory:{nodes:history},open:page([current])})
  assert.equal(observed.pulls[0].goalLinkMissing,true)
  assert.equal(observed.pulls[0].prMergeForecast?.samples,4)
  assert.equal(observed.pulls[0].goalForecast,undefined)
  const linked=await read({goalHistory:{nodes:history},open:page([{...current,closingIssuesReferences:page([{number:7,repository:ref}])}])})
  assert.equal(linked.pulls[0].prMergeForecast,undefined)
  assert.equal(linked.pulls[0].prMergeForecastReason,'unverified')
  const closingIssue={number:7,repository:ref}
  const linkedIntake={nodes:[closingIssue],totalCount:1}
  const noCI={...current,commits:{nodes:[{commit:{oid:head,statusCheckRollup:null}}]}}
  const fallback=await read({goalHistory:{nodes:history.map(pr=>({...pr,goalIssue:linkedIntake}))},
    open:page([{...noCI,goalIssue:linkedIntake,closingIssuesReferences:page([closingIssue])}])})
  const pr=fallback.pulls[0]
  assert.equal(pr.branchIssue,7)
  assert.equal(pr.prMergeCi,'unknown')
  assert.equal(pr.prMergeForecast?.samples,4)
  assert.equal(pr.goalForecast,undefined)
  assert.equal(pr.goalForecastRange,undefined)
  assert.ok(pr.prMergeForecast!.etaLow!<pr.prMergeForecast!.etaHigh!)
})

test('a sole closing parent outside the issue page supplies its verified checklist',async()=>{
  const source={nameWithOwner:'team/repo'}
  const parent={state:'OPEN',number:83,repository:source,subIssuesSummary:{completed:3,total:5}}
  const current={...pull,headRefName:'topic',headRepository:source,closingIssuesReferences:page([{number:83,repository:source}])}
  const observe=async (changes:Record<string,unknown>)=>(await read({issues:page([],true),
    open:page([{...current,goalIssue:{totalCount:1,nodes:[{...parent,...changes}]}}])})).pulls[0]
  assert.deepEqual((await observe({})).goalChecklist,{completed:3,total:5})
  for (const changes of [{repository:{nameWithOwner:'elsewhere/repo'}},{number:84},{state:'CLOSED'},{subIssuesSummary:{completed:7,total:5}}])
    assert.equal((await observe(changes)).goalChecklist,undefined)
})

test('invalid inputs never execute gh and a different returned repository cannot supply rows', async () => {
  let calls = 0
  for (const id of ['https://github.com/team/repo', 'team/..', 'team/repo/issues', 'team/repo?x', 'team/repo\n', 'team/☃'])
    await assert.rejects(readRepositoryActivity(id, async () => { calls++; return '{}' }), /Invalid GitHub repository/)
  assert.equal(calls, 0)
  await assert.rejects(read({nameWithOwner: 'other/repo'}), /identity/)
  await assert.rejects(readRepositoryActivity('team/repo', async () => '🦦'.repeat(530000)), /read limit/)
})

test('validated sub-issue counts survive partial sibling reads in open and recent closed feeds', async () => {
  const completed = {...issue, updatedAt: new Date().toISOString(), subIssuesSummary:{completed:3,total:3}}
  const activity = await readRepositoryActivity('team/repo', async () => JSON.stringify({
    data:{repository:{...repo, issues:page([
      {...issue, subIssuesSummary:{completed:0,total:4}},
      {...issue, number:8, subIssuesSummary:null}
    ]), closedIssues:page([completed])}},
    errors:[{path:['repository','issues','nodes',1,'subIssuesSummary']}]
  }))
  assert.equal(activity.partial,true)
  assert.deepEqual(activity.issues.map(i=>i.subIssues),[{completed:0,total:4},undefined])
  assert.deepEqual(activity.closedIssues?.[0].subIssues,{completed:3,total:3})
})

test('an empty checklist has no progress and a malformed checklist has no measurable signal', async () => {
  assert.equal((await read({})).issues[0].subIssues, undefined)
  for (const summary of [null, {}, {completed:1,total:0}, {completed:-1,total:1}, {completed:2.5,total:3},
    {completed:2,total:1.5}, {completed:1,total:'4'}, {completed:0,total:2**53}]) {
    const activity = await read({issues:page([{...issue,subIssuesSummary:summary}])})
    assert.equal(activity.partial, true)
    assert.equal(activity.issues[0].subIssues, undefined)
  }
})

function checklist(anchor: number, minutes = [32, 23, 11, 1], remaining = 2) {
  const closed = minutes.map((ago, i) => ({id:'c'+i,state:'CLOSED',stateReason:'COMPLETED',
    closedAt:new Date(anchor - ago * 60_000).toISOString()}))
  const open = Array.from({length:remaining},(_,i) => ({id:'o'+i,state:'OPEN',stateReason:null,closedAt:null,issueDependenciesSummary:{blockedBy:0}}))
  return {...issue, issueDependenciesSummary:{blockedBy:0}, closedByPullRequestsReferences:{totalCount:0}, labels:page([{name:'accessibility'}]), stateReason:null, subIssuesSummary:{completed:closed.length,total:closed.length+remaining},
    subIssues:{nodes:[...open,...closed.reverse()],pageInfo:{hasNextPage:false}}}
}

test('forecasts parent closure from completed same-scope parents at the same checklist milestone', async () => {
  const now=Date.now(), minute=60_000
  const sample=checklist(now,[21,11,1],1)
  const history=[1,2,3].map((number,i)=>{
    const end=now-(i+1)*86400_000
    return {...checklist(end,[40,30,20,10],0),number,stateReason:'COMPLETED',closedAt:new Date(end).toISOString(),
      updatedAt:new Date(end).toISOString()}
  })
  const run=(parents:unknown[],openPrs:unknown[]=[])=>read({issues:page([sample]),closedIssues:page(parents),open:page(openPrs)})
  const activity=await run(history)
  assert.equal(activity.issues[0].goalEta,now+19*minute)
  assert.deepEqual(activity.issues[0].subIssues,{completed:3,total:4})
  assert.ok(activity.closedIssues?.every(parent=>parent.completedGoal && parent.goalEta===undefined))
  for (const different of [
    {number:1}, {number:7}, {stateReason:'NOT_PLANNED'}, {labels:page([{name:'another area'}])},
    {subIssuesSummary:{completed:3,total:3}}, {subIssues:page([],true)},
    {closedAt:new Date(now).toISOString()}, {closedAt:history[0].subIssues.nodes[0].closedAt}
  ]) assert.equal((await run([history[0],history[1],{...history[2],...different}])).issues[0].goalEta,undefined)
  for (const blockers of [null,{blockedBy:1},{}]) {
    const blocked={...sample,issueDependenciesSummary:blockers}
    const waitingChild={...sample,subIssues:page(sample.subIssues.nodes.map(child=>child.state==='OPEN' ?
      {...child,issueDependenciesSummary:blockers} : child))}
    for (const current of [blocked,waitingChild]) {
      const observation=await read({issues:page([current]),closedIssues:page(history),open:page([])})
      assert.equal(observation.issues[0].goalEta,undefined)
    }
  }
  for (const links of [null,{totalCount:1}]) {
    const observed=await read({issues:page([{...sample,closedByPullRequestsReferences:links}]),closedIssues:page(history),open:page([])})
    assert.equal(observed.issues[0].goalEta,undefined)
  }
  const draft={...pull,headRefName:'feature',baseRefName:'main',headRepository:{nameWithOwner:'team/repo'},mergeable:'MERGEABLE',
    mergeStateStatus:'DRAFT',reviewDecision:null,closingIssuesReferences:page([{number:7,repository:{nameWithOwner:'team/repo'}}])}
  const tracked={...sample,closedByPullRequestsReferences:{totalCount:1}}
  const healthy=await read({issues:page([tracked]),open:page([draft]),closedIssues:page(history)})
  assert.equal(healthy.issues[0].goalEta,now+19*minute)
  for (const hold of [{mergeStateStatus:'BLOCKED'},{reviewDecision:'REVIEW_REQUIRED'},
    {commits:commit(head,[{...successful,conclusion:'FAILURE'}])}]) {
    const blocked=await read({issues:page([tracked]),open:page([{...draft,...hold}]),closedIssues:page(history)})
    assert.equal(blocked.issues[0].goalEta,undefined)
  }
  assert.equal((await run(history,[pull])).issues[0].goalEta,undefined)
  for (const current of [
    {...sample,labels:page([{name:'needs approval'}])},
    {...sample,subIssues:page(sample.subIssues.nodes,true)},
    checklist(now,[44,34,24],1), checklist(now,[30,20,10],0),
    {...sample,stateReason:'REOPENED'}
  ]) {
    const observed=await read({issues:page([current]),closedIssues:page(history),open:page([])})
    assert.equal(observed.issues[0].goalEta,undefined)
    assert.deepEqual(observed.issues[0].subIssues,current.subIssuesSummary)
  }
  assert.equal((await run(history.slice(0,2))).issues[0].goalEta,undefined)
  assert.equal((await run([])).issues[0].goalEta,undefined)
})

test('partial or contradictory evidence withholds the task ETA and preserves the reported bar', async () => {
  const now = Date.now(), sample = checklist(now)
  const nodes = sample.subIssues.nodes
  const first = nodes[0]
  for (const candidate of [ {...sample,stateReason:'REOPENED'}, {...sample,subIssues:null},
    {...sample,subIssues:page(nodes,true)}, {...sample,subIssues:page(nodes.slice(1))},
    {...sample,subIssues:page([nodes[1],...nodes.slice(1)])},
    {...sample,subIssues:page([{...first,stateReason:'REOPENED'},...nodes.slice(1)])},
    {...sample,subIssues:page([{...first,closedAt:new Date(now).toISOString()},...nodes.slice(1)])},
    {...sample,subIssues:page([...nodes.slice(0,-1),{...nodes.at(-1),closedAt:'yesterday'}])},
    {...sample,subIssues:page([...nodes.slice(0,-1),{id:'other',state:'CLOSED',stateReason:'NOT_PLANNED',closedAt:new Date(now).toISOString()}])},
    {...sample,subIssuesSummary:{completed:3,total:6}},
    {...sample,subIssuesSummary:{completed:4,total:13},subIssues:page([...nodes,...Array(7).fill(first)])}
  ]) {
    assert.deepEqual((await read({issues:page([candidate])})).issues[0].subIssues,candidate.subIssuesSummary)
  }
  const partial = await readRepositoryActivity('team/repo',async () => JSON.stringify({
    data:{repository:{...repo,issues:page([sample])}},errors:[{path:['repository','issues','nodes',0,'subIssues']}]
  }))
  assert.deepEqual(partial.issues[0].subIssues,sample.subIssuesSummary)
})

test('sparse, inconsistent, batch, future, overdue, stalled and finished checklists have no ETA', async () => {
  const now = Date.now()
  for (const candidate of [checklist(now,[12,1]), checklist(now,[30,29,1]), checklist(now,[3,3,1]),
    checklist(now,[0.6,0.4,0.1]), checklist(now,[19,9,-1]), checklist(now,[41,31,21]),
    checklist(now,[31,21,11],1), checklist(now,[31,21,11],0), checklist(now,[8*1440,7*1440+1,1]),
    checklist(now,[5*1440,3*1440,1440+1]), checklist(now,[3*1440,1.5*1440,1],6)]) {
    assert.deepEqual((await read({issues:page([candidate])})).issues[0].subIssues,candidate.subIssuesSummary)
  }
})

test('missing checks and other commits never report successful head checks', async () => {
  const activity = await read({open: page([
    {...pull, commits: commit('b'.repeat(40))}, {...pull, number: 13, commits: commit(head, [])},
    {...pull, number: 14, commits: {nodes: [{commit: {oid: head, statusCheckRollup: null}}]}, reviewDecision: null}
  ])})
  assert.deepEqual(activity.pulls.map(row => row.checks), ['UNKNOWN', 'UNKNOWN', 'UNKNOWN'])
  assert.equal(activity.pulls[2].review, 'NONE')
  assert.equal(activity.partial, true)
})

function reviewRow(login: string, state = 'APPROVED', oid = head, __typename = 'User') {
  return {author: {login, __typename}, state, commit: {oid}}
}

test('a conflict with the current base survives successful head checks and independent approval', async () => {
  const approved = {...pull, reviewDecision: 'APPROVED', latestReviews: page([reviewRow('alice')])}
  const activity = await read({open: page([
    {...approved, number: 1, mergeable: 'CONFLICTING', mergeStateStatus: 'UNKNOWN'},
    {...approved, number: 2, mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY'},
    {...approved, number: 3, mergeable: 'MERGEABLE', mergeStateStatus: 'BEHIND'},
    {...approved, number: 4, mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN'},
  ])})
  assert.deepEqual(activity.pulls.map(row=>row.baseStatus), ['conflict', 'conflict', 'behind', undefined])
  assert.equal(activity.pulls[0].review, 'APPROVED')
  assert.equal(activity.pulls[0].checks, 'SUCCESS')
})
const withReviews = (latest: unknown[], opinions: unknown[] = latest, decision: string | null = null, more = false) =>
  ({...pull, latestReviews: page(latest), latestOpinionatedReviews: page(opinions, more), reviewDecision: decision})

test('only distinct human current-head reviews support an approval when branch rules have no decision', async () => {
  const rows = [
    withReviews([reviewRow('ann')]),
    withReviews([reviewRow('bob', 'COMMENTED'), reviewRow('BOT[bot]', 'APPROVED', head, 'Bot')]),
    withReviews([reviewRow('BOB')]),
    withReviews([reviewRow('ann', 'APPROVED', 'b'.repeat(40))], [], 'APPROVED'),
    withReviews([reviewRow('ann', 'COMMENTED')], []),
    withReviews([reviewRow('ann', 'DISMISSED')], [reviewRow('ann')]),
    withReviews([reviewRow('ann')], [reviewRow('ann')], 'REVIEW_REQUIRED')
  ]
  const activity = await read({open: page(rows.map((row, i) => ({...row, number: i + 1})))})
  assert.deepEqual(activity.pulls.map(row => row.review),
    ['APPROVED','NO_CURRENT_HEAD_APPROVAL','NO_CURRENT_HEAD_APPROVAL','NO_CURRENT_HEAD_APPROVAL','COMMENTED','NO_CURRENT_HEAD_APPROVAL','REVIEW_REQUIRED'])
  assert.deepEqual(activity.pulls[0].reviewers, ['ann'])
  assert.equal(activity.partial, false)
})

test('unresolved requests and incomplete review evidence take precedence over approval', async () => {
  const yes = reviewRow('ann'), no = reviewRow('lee','CHANGES_REQUESTED'), comment = reviewRow('lee','COMMENTED')
  const rows = [
    withReviews([yes, comment], [yes, no], 'APPROVED'),
    withReviews([yes], [yes], 'CHANGES_REQUESTED'),
    withReviews([yes], [yes], 'APPROVED', true),
    withReviews([yes], [yes, reviewRow('lee','CHANGES_REQUESTED', 'b'.repeat(40))]),
    {...withReviews([yes]), latestReviews: page([yes], true)},
    {...withReviews([yes]), author: null},
    withReviews([yes], [yes, {...no, commit: null}]),
    withReviews([yes, reviewRow('ci[bot]', 'CHANGES_REQUESTED', head, 'Bot')])
  ]
  const activity = await read({open: page(rows.map((row, i) => ({...row, number: i + 1})))})
  assert.deepEqual(activity.pulls.map(row => row.review), ['CHANGES_REQUESTED','CHANGES_REQUESTED','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN','UNKNOWN'])
  assert.deepEqual(activity.pulls[0].reviewers, ['lee'])
  assert.equal(activity.partial, true)
})

test('individual head checks disclose skipped, failed and pending jobs even under a successful rollup', async () => {
  const skipped = {...successful, conclusion: 'SKIPPED'}
  const pending = {__typename: 'StatusContext', state: 'PENDING'}
  const failed = {...successful, conclusion: 'TIMED_OUT'}
  const rows = [
    commit(head, [successful, skipped]), commit(head, [skipped, pending, failed]), commit(head, [pending]),
    commit(head, [successful], true), commit(head, [failed], true), commit(head, [{__typename: 'Other'}]),
    commit(head, [successful], false, 'FAILURE'), commit('b'.repeat(40), [skipped])
  ]
  const activity = await read({open: page(rows.map((commits, i) => ({...pull, number: i + 1, commits})))})
  assert.deepEqual(activity.pulls.map(row => row.checks), ['SOME_SKIPPED','FAILURE','PENDING','UNKNOWN','FAILURE','UNKNOWN','FAILURE','UNKNOWN'])
  assert.deepEqual(activity.pulls.map(row => row.checkNote), ['1 skipped','1 failed, 1 pending, 1 skipped','1 pending',
    'Incomplete check details','1 failed, Incomplete check details','Incomplete check details',undefined,undefined])
  assert.equal(activity.partial, true)
})

test('reports only exact case-insensitive paths on the same target and discloses incomplete comparisons', async () => {
  const withFiles = (number: number, baseRefName: string, names: string[], more = false) =>
    ({...pull, number, baseRefName, files: page(names.map(path => ({path})), more)})
  const open = [withFiles(12, 'main', ['Docs/Café', 'src/app.ts']), withFiles(13, 'main', ['docs/cafe\u0301']),
    withFiles(14, 'main', ['src/app.tsx'], true), withFiles(15, 'release', ['src/app.ts'])]
  const activity = await read({open: page(open)})
  assert.deepEqual(activity.pulls.map(row => [row.overlaps, row.pathsPartial]), [[[13], true], [[12], true], [[], true], [[], false]])
  assert.equal(activity.partial, true)
  const truncated = await read({open: page(open, true)})
  assert.ok(truncated.pulls.every(row => row.pathsPartial))
  assert.ok(!JSON.stringify(activity).includes('src/app.ts'))
})

test('each nested and top-level activity cap is visible as partial and malformed identity rows are discarded', async () => {
  for (const fields of [{issues: page([], true)}, {open: page([], true)}, {merged: page([], true)},
    {issues: page([{...issue, labels: page([], true)}])}, {issues: page([{...issue, assignees: page([], true)}])},
    {open: page([{...pull, closingIssuesReferences: page([], true)}])}, {open: null}])
    assert.equal((await read(fields)).partial, true)
  const bad = await read({issues: page([{...issue, number: -3}]), open: page([{...pull, headRefOid: 'short'}])})
  assert.deepEqual([bad.issues, bad.pulls, bad.partial], [[], [], true])
})

test('UTF-8 projection budget leaves room for open and merged PRs when issue data is large', async () => {
  const text = '界'.repeat(256)
  const issues = Array.from({length: 41}, (_, n) => ({...issue, number: n + 1, title: text,
    labels: page(Array(10).fill({name: text})), assignees: page(Array(10).fill({login: text}))}))
  const activity = await read({issues: page(issues), merged: page([{...pull, number: 15, mergedAt: new Date().toISOString()}])})
  assert.ok(activity.partial && activity.issues.length > 0 && activity.issues.length < 40)
  assert.ok(Buffer.byteLength(JSON.stringify(activity)) < 96 * 1024)
  assert.equal(activity.pulls.length, 2)
})

test('recent closed activity keeps source timestamps and is separate from open work',async()=>{
  const recent=new Date(Date.now()-10000).toISOString()
  const activity=await read({closedIssues:page([{...issue,number:15,updatedAt:recent},{...issue,number:16,updatedAt:'2002-01-01T00:00:00Z'}]),
    closedPulls:page([{...pull,number:21,updatedAt:recent}]),issues:page([{...issue,updatedAt:'not an instant'}])})
  assert.deepEqual(activity.closedIssues?.map(i=>[i.number,i.updatedAt]),[[15,Date.parse(recent)]])
  assert.deepEqual(activity.closedPulls?.map(p=>[p.number,p.updatedAt,p.merged]),[[21,Date.parse(recent),false]])
  assert.equal(activity.issues.length,1)
  assert.equal(activity.issues[0].updatedAt,undefined)
  assert.equal(Object.hasOwn(activity.issues[0],'updatedAt'),false)
  assert.deepEqual(activity.pulls.map(p=>p.number),[12])
})

test('open issue browsing reports the repository total and traverses all 94 issues with bounded reads',async()=>{
  const requests:string[]=[]
  function server(args:string[]) {
    const after=args.find(arg=>arg.startsWith('after='))?.slice(6)
    const start=Number(after?.replace('row-','') ?? 0)
    requests.push(after ?? 'first')
    const nodes=Array.from({length:Math.min(40,94-start)},(_,i)=>({...issue,number:start+i+1}))
    return Promise.resolve(JSON.stringify({data:{viewer:{id:'V1'},repository:{...repo,id:'R1',
      issues:{...page(nodes,start+nodes.length<94),edges:nodes.map(row=>({cursor:'row-'+row.number})),totalCount:94}}}}))
  }
  const first=await readRepositoryActivity('team/repo',server)
  let info=first.issuePage!
  const all=first.issues.map(row=>row.number)
  assert.equal(first.openIssueTotal,94)
  assert.equal(info.total,94)
  while (info.after && requests.length<5) {
    const next=await readRepositoryIssuePage({projectId:'p',repository:'team/repo',...info,after:info.after},server)
    all.push(...next.issues.map(row=>row.number))
    info=next.issuePage
  }
  assert.deepEqual(requests,['first','row-40','row-80'])
  assert.deepEqual(all,Array.from({length:94},(_,i)=>i+1))
  assert.equal(info.after,null)
})

test('issue cursors resume after the last projected row and never cross an unverifiable page or identity',async()=>{
  const text='界'.repeat(256)
  const nodes=Array.from({length:40},(_,i)=>({...issue,number:i+1,title:text,
    labels:page(Array(10).fill({name:text})),assignees:page(Array(10).fill({login:text}))}))
  const connection={...page(nodes,true),totalCount:94,edges:nodes.map(row=>({cursor:'c'+row.number}))}
  const source=(fields:unknown,viewer='V1')=>async()=>JSON.stringify({data:{viewer:{id:viewer},
    repository:{...repo,id:'R1',issues:fields}}})
  const first=await readRepositoryActivity('team/repo',source(connection))
  assert.ok(first.issues.length>0 && first.issues.length<40)
  assert.equal(first.issuePage?.after,'c'+first.issues.at(-1)!.number)
  for (const fields of [{edges:[]},{nodes:[null,...nodes.slice(1)]},{nodes:[nodes[1],...nodes.slice(1)]},
      {pageInfo:{hasNextPage:false}}]) {
    const invalid=await readRepositoryActivity('team/repo',source({...connection,...fields}))
    assert.equal(invalid.issuePageUnavailable,true)
    assert.equal(invalid.issuePage,undefined)
    assert.equal(invalid.openIssueTotal,94)
  }
  const request={projectId:'p',repository:'team/repo',repositoryId:'R1',viewerId:'V1',after:'c40'}
  for (const amend of [{viewerId:'V2'},{repositoryId:'R2'},{after:'bad\n'}])
    await assert.rejects(readRepositoryIssuePage({...request,...amend},source(connection)))
  await assert.rejects(readRepositoryIssuePage({...request,after:first.issuePage!.after!},source(connection)),/verify the next issue page/)
})

test('default-branch merge queue depth is independent of capped history and optional queue permissions',async()=>{
  const history=page([],true)
  const readQueue=(fields:Record<string,unknown>,errors?:{path?:string[]}[])=>{
    let called=false
    return readRepositoryActivity('team/repo',async args=>{
      assert.equal(called,false)
      called=true
      assert.ok(args[5].includes('mergeQueue { entries(first:30) { totalCount nodes { position pullRequest { number title } } } }'))
      return JSON.stringify({data:{repository:{...repo,closedIssues:history,...fields}},errors})
    })
  }
  for (const [queue,expected] of [[null,0],[{entries:{totalCount:4}},4],[{entries:{totalCount:-1}},undefined]] as const) {
    const result=await readQueue({mergeQueue:queue})
    assert.equal(result.mergeQueueDepth,expected)
    assert.equal(result.partial,true)
    assert.equal(result.pulls.length,1)
  }
  assert.equal((await readQueue({})).mergeQueueDepth,undefined)
  assert.equal((await readQueue({mergeQueue:null},[{path:['repository','issues']}])).mergeQueueDepth,0)
  for (const error of [{path:['repository','mergeQueue','entries']},{}]) {
    const result=await readQueue({mergeQueue:null},[error])
    assert.equal(result.mergeQueueDepth,undefined)
    assert.equal(result.pulls.length,1)
  }
  const denied=await readQueue({mergeQueue:null,closedIssues:page([])},[{path:['repository','mergeQueue']}])
  assert.equal(denied.partial,false)
})

test('merged PR totals are independent of incomplete sibling feeds and historical rows load on demand',async()=>{
  const requests:string[]=[]
  const rows=Array.from({length:47},(_,i)=>({...pull,number:200-i,mergedAt:'2001-01-01T00:00:00Z'}))
  const server=async(args:string[])=>{
    const after=args.find(arg=>arg.startsWith('after='))?.slice(6)
    const start=after ? Number(after.slice(2)) : 0
    requests.push(after ?? 'first')
    if (after) assert.ok(!args[5].includes('subIssuesSummary'))
    const chunk=rows.slice(start,start+20)
    const merged={...page(chunk,start+chunk.length<rows.length),totalCount:47,edges:chunk.map((_,i)=>({cursor:'at'+(start+i+1)}))}
    return JSON.stringify({data:{viewer:{id:'V1'},repository:{...repo,id:'R1',merged,open:{...page([pull],true),totalCount:81},closedIssues:null}},
      errors:after ? [] : [{path:['repository','closedIssues']}]})
  }
  const activity=await readRepositoryActivity('team/repo',server)
  assert.deepEqual(requests,['first'])
  assert.equal(activity.openPullTotal,81)
  assert.equal(activity.mergedPullTotal,47)
  assert.equal(activity.partial,true)
  let info=activity.mergedPage!
  const observed=activity.pulls.filter(pr=>pr.merged).map(pr=>pr.number)
  while (info.after && requests.length<4) {
    const result=await readRepositoryMergedPage({projectId:'p',repository:'team/repo',...info,after:info.after},server)
    observed.push(...result.pulls.map(pr=>pr.number))
    info=result.mergedPage
  }
  assert.deepEqual(requests,['first','at20','at40'])
  assert.equal(info.after,null)
  assert.deepEqual(observed,rows.map(pr=>pr.number))
})

test('unverifiable native totals and merged cursors stay unknown while valid zero survives unrelated errors',async()=>{
  const request={projectId:'p',repository:'team/repo',repositoryId:'R1',viewerId:'V1',after:'old'}
  const list={...page([]),totalCount:0,edges:[]}
  const server=(merged:unknown,errors:unknown[]=[],viewer='V1')=>async()=>JSON.stringify({
    data:{viewer:{id:viewer},repository:{...repo,id:'R1',open:list,merged}},errors})
  const zero=await readRepositoryActivity('team/repo',server(list,[{path:['repository','mergeQueue']}]))
  assert.equal(zero.openPullTotal,0)
  assert.equal(zero.mergedPullTotal,0)
  assert.equal(zero.mergedPage?.after,null)
  for (const candidate of [{...list,totalCount:-1},{...list,totalCount:null},{...list,pageInfo:{hasNextPage:true}}]) {
    assert.equal((await readRepositoryActivity('team/repo',server(candidate))).mergedPullTotal,undefined)
  }
  for (const errors of [[{path:['repository','merged','totalCount']}],[{}]]) {
    const invalid=await readRepositoryActivity('team/repo',server(list,errors))
    assert.equal(invalid.mergedPullTotal,undefined)
    assert.equal(invalid.mergedPage,undefined)
  }
  await assert.rejects(readRepositoryMergedPage(request,server(list,[],'new-viewer')),/changed/)
  await assert.rejects(readRepositoryMergedPage({...request,repositoryId:'new-repo'},server(list)),/changed/)
  for (const bad of [{...list,edges:null}, {...page([{...pull,mergedAt:updatedAt}],true),totalCount:8,edges:[{cursor:'old'}]}]) {
    await assert.rejects(readRepositoryMergedPage(request,server(bad)),/verify the next/)
  }
})

test('ordinary repository reads seed an isolated PR merge pool without extra queries',async t=>{
  const start=Date.UTC(2026,11,9,12), minute=60_000, at=(offset:number)=>new Date(start+offset*minute).toISOString()
  let clock=start
  t.mock.method(Date,'now',()=>clock)
  const pool=createPullMergePool()
  let calls=0
  const observe=async(name:string,repositoryId:string,viewerId:string,durations:number[])=>{
    const repository={nameWithOwner:name}
    const goalIssue={totalCount:0,nodes:[]}
    const active={...pull,number:12,repository,goalIssue,baseRefName:'main',headRefName:'topic',headRepository:repository,
      state:'OPEN',isCrossRepository:false,createdAt:at(-10),updatedAt:at(-1),isDraft:false,mergeable:'MERGEABLE',
      mergeStateStatus:'CLEAN',reviewDecision:null,commits:{nodes:[{commit:{oid:head,statusCheckRollup:null}}]},
      closingIssuesReferences:page([])}
    const history=durations.map((duration,i)=>({number:100+i,repository,baseRefName:'main',state:'MERGED',
      isCrossRepository:false,goalIssue,createdAt:at(-1440),mergedAt:at(-1440+duration)}))
    return readRepositoryActivity(name,async()=>{
      calls++
      return JSON.stringify({data:{viewer:{id:viewerId},repository:{...repo,id:repositoryId,nameWithOwner:name,
        open:{...page([active]),totalCount:1},goalHistory:{nodes:history}}}})
    },{repositoryId,viewerId,branches:[],records:[],save:async()=>{},prMergePool:pool})
  }
  await observe('team/donor-a','DA','Viewer',[30,40])
  await observe('team/foreign','DF','OtherViewer',[20,25])
  clock+=minute
  const one=await observe('team/recipient','R','Viewer',[])
  assert.equal(one.pulls[0].prMergeForecastShadow,undefined)
  await observe('team/donor-b','DB','Viewer',[55,60])
  const tiedCutoff=await observe('team/recipient','R','Viewer',[])
  assert.equal(tiedCutoff.pulls[0].prMergeForecastShadow,undefined)
  clock+=minute
  const result=(await observe('team/recipient','R','Viewer',[])).pulls[0]
  assert.equal(result.prMergeForecast,undefined)
  assert.equal(result.prMergeForecastReason,'history')
  assert.equal(result.prMergeForecastShadow?.donorSamples,4)
  assert.equal(result.prMergeForecastShadow?.donorRepositories,2)
  assert.equal(calls,6)
})

test('Home evidence uses terminal timestamps, excludes other closures and requires full period coverage',async()=>{
  const now=Date.now()
  const at=(days:number)=>new Date(now-days*86400000).toISOString()
  const history=[1,3,5,17,20,29].map((days,i)=>({number:100+i,updatedAt:at(0),closedAt:at(days),
    stateReason:i===1?'NOT_PLANNED':'COMPLETED'}))
  const issues={...page([{...issue,issueDependenciesSummary:{blockedBy:0}}]),totalCount:1}
  const fields={issues,closedIssues:page(history.map(row=>({...issue,...row}))),
    merged:page([{...pull,number:33,mergedAt:at(2)}]),closedPulls:page([{...pull,number:34,updatedAt:at(0),closedAt:at(4)}])}
  const result=await read({...fields,delivery:page(history)})
  assert.deepEqual(result.completionHistory,{periodDays:28,previous:2,recent:2})
  for (const conflict of [{stateReason:'NOT_PLANNED'},{number:issue.number},{closedAt:at(3)}]) {
    const activity=await read({...fields,delivery:page(history),
      closedIssues:page([{...issue,...history[0],...conflict},...fields.closedIssues.nodes.slice(1)])})
    assert.equal(activity.completionHistory,undefined)
    assert.equal(activity.partial,true)
  }
  assert.equal(result.closedIssues?.[0].closedAt,Date.parse(history[0].closedAt))
  assert.equal(result.closedIssues?.[1].completedGoal,undefined)
  assert.equal(result.pulls.find(p=>p.merged)?.mergedAt,Date.parse((fields.merged.nodes[0] as {mergedAt:string}).mergedAt))
  assert.equal(result.closedPulls?.[0].closedAt,Date.parse((fields.closedPulls.nodes[0] as {closedAt:string}).closedAt))
  for (const delivery of [page(history,true),page([...history,history[0]]),page([{...history[0],closedAt:null}]),
    page([{...history[0],number:7}])])
    assert.equal((await read({...fields,delivery})).completionHistory,undefined)
  const covered=page([...history,{...history[5],number:200,updatedAt:at(28.5)}],true)
  const closedIssues=page(fields.closedIssues.nodes,true)
  assert.deepEqual((await read({issues,closedIssues,delivery:covered})).completionHistory,result.completionHistory)
})

test('delivery must agree with the exhaustive or strictly newer portion of the display feed',async()=>{
  const now=Date.now()
  const rows=[2,3,16,17].map((days,i)=>{
    const closedAt=new Date(now-days*86400000).toISOString()
    return {...issue,number:100+i,closedAt,updatedAt:closedAt,stateReason:'COMPLETED'}
  })
  const fields={issues:{...page([{...issue,issueDependenciesSummary:{blockedBy:0}}]),totalCount:1},
    delivery:page(rows)}
  for (const closedIssues of [page(rows.slice(1)),page(rows.slice(1),true),page([],true),{nodes:rows}]) {
    const activity=await read({...fields,closedIssues})
    assert.equal(activity.completionHistory,undefined)
    assert.equal(activity.partial,true)
  }
  const expected={periodDays:28,previous:2,recent:2}
  assert.deepEqual((await read({...fields,closedIssues:page(rows.slice(0,2),true)})).completionHistory,expected)
  const tied={...rows[1],updatedAt:rows[0].updatedAt}
  const delivery=page([rows[0],tied,...rows.slice(2)])
  assert.deepEqual((await read({...fields,delivery,closedIssues:page([tied],true)})).completionHistory,expected)
})
