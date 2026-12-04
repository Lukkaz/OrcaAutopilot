import assert from 'node:assert/strict'
import {test} from 'node:test'
import type { DashboardTask } from './protocol'
import {projectQueue} from './project-queue.ts'
import {comparePullAge} from './queue-order.ts'

type Input=Parameters<typeof projectQueue>[0]
type Activity=NonNullable<Input['activity']>
const repository='studio/app'
function issue(number:number,extra:Partial<Activity['issues'][number]>={}) {
  return {number,title:'Issue '+number,url:'',labels:[],assignees:[],blockedBy:[],...extra}
}
function pull(number:number,extra:Partial<Activity['pulls'][number]>={}) {
  return {number,title:'Pull '+number,url:'https://github.com/'+repository+'/pull/'+number,createdAt:number,
    author:'dev',head:'a'.repeat(40),headRepository:repository,headRefName:'feature/'+number,base:'main',
    merged:false,draft:false,checks:'SUCCESS',review:'APPROVED',mergeStateStatus:'CLEAN',pathsPartial:false,
    overlaps:[],issues:[],...extra}
}
function task(n:number,extra:Partial<DashboardTask>={}):DashboardTask {
  return {id:'task-'+n,issue:'#'+n,title:'Work '+n,state:'IMPLEMENTING',stage:'active',
    actions:[],activity:[],dependencies:[],retries:0,validation:'',...extra}
}
function input(extra:Partial<Activity>={},work:Partial<Input>={}):Input {
  return {activity:{repository,base:'main',partial:false,observedAt:1,issues:[],pulls:[],...extra},tasks:[],branchIssues:[],...work}
}

test('one project joins positive issue, PR, claim and branch evidence while distinct PRs stay distinct',()=>{
  const data=input({issues:[issue(1),issue(2),issue(3),issue(4)],pulls:[
    pull(10,{issues:[1]}),pull(11,{issues:[1]}),pull(12,{issues:[2,3]}),pull(13,{headRepository:'fork/app',headRefName:'separate'})]},
  {branchIssues:[1,2,3,5],tasks:[task(1),task(2),task(3),task(4)],
    branches:[{branch:'feature/10',issue:1},{branch:'separate'},{branch:'separate'},{branch:'before-pr',issue:4},
      {branch:'early'},{branch:'early'},{branch:'main'}]})
  const rows=projectQueue(data)
  assert.deepEqual(rows.map(r=>r.key).sort(),['branch:early','branch:separate','issue:4','issue:5','pr:10','pr:11','pr:12','pr:13'])
  assert.equal(rows.find(r=>r.pr===12)?.issue,undefined)
  assert.equal(rows.find(r=>r.branch==='early')?.state,'Working branch')
})

test('unstarted backlog, closed work and numeric queue depth do not create projected admissions',()=>{
  const data=input({mergeQueueDepth:6,issues:[issue(1,{labels:['ready'],assignees:['lee']}),issue(2,{labels:['working']}),
    issue(3,{assignees:['lee']}),issue(4,{labels:['in-progress'],assignees:['lee']})],
    closedIssues:[issue(7)],pulls:[pull(10,{merged:true})]},
  {tasks:[task(1,{stage:'queue',state:'Ready'}),task(2,{stage:'queue',state:'QUEUED'}),task(5,{stage:'active',state:'CLEANUP_PENDING'}),
    task(6,{stage:'blocked',state:'CANCELLED'}),task(7)],branchIssues:[7]})
  assert.deepEqual(projectQueue(data).map(r=>r.key),['issue:4'])
  assert.deepEqual(projectQueue({tasks:[],branchIssues:[]}),[])
})

test('observed GitHub membership and position precede projected readiness and survive a bounded PR window',()=>{
  const data=input({mergeQueueDepth:4,mergeQueueEntries:[{number:80,title:'Out of window',position:1},{number:12,position:2},{number:9}],
    pulls:[pull(1),pull(12),pull(4,{draft:true})]})
  const rows=projectQueue(data)
  assert.deepEqual(rows.map(r=>r.pr),[80,12,9,1,4])
  assert.deepEqual(rows.map(r=>r.state),['GitHub merge queue','GitHub merge queue','GitHub merge queue','Ready candidate','Draft'])
  assert.equal(rows[0].title,'Out of window')
  assert.match(rows[1].detail!,/queue position 2/)
  assert.equal(rows.length,5)
})

test('exact path contention and explicit dependencies re-rank after an admission, changed paths or completed prerequisite',()=>{
  const first=pull(10,{createdAt:8,issues:[1],overlaps:[11]}),second=pull(11,{createdAt:4,overlaps:[10]})
  const stacked=pull(12,{base:first.headRefName!}),dependent=pull(9,{issues:[2]})
  const data=input({issues:[issue(1),issue(2,{blockedBy:[1]})],pulls:[first,second,stacked,dependent,pull(25)]})
  let rows=projectQueue(data)
  assert.deepEqual(rows.slice(0,2).map(r=>r.pr),[25,11])
  assert.match(rows.find(r=>r.pr===10)!.detail!,/paths overlap PR #11/)
  assert.ok(rows.findIndex(r=>r.pr===10)<rows.findIndex(r=>r.pr===12))
  assert.match(rows.find(r=>r.pr===12)!.detail!,/Stacked on PR #10/)
  assert.ok(rows.findIndex(r=>r.pr===10)<rows.findIndex(r=>r.pr===9))
  data.activity!.mergeQueueEntries=[{number:10,position:1}]
  rows=projectQueue(data)
  assert.equal(rows[0].pr,10)
  assert.equal(rows.find(r=>r.pr===11)?.state,'Waiting on shared paths')
  data.activity!.pulls=[pull(11),pull(12),dependent,pull(25)]
  data.activity!.issues=[issue(2,{blockedBy:[1]})]
  data.activity!.closedIssues=[issue(1,{completedGoal:true})]
  data.activity!.mergeQueueEntries=[]
  assert.deepEqual(projectQueue(data).map(r=>[r.pr,r.state]),[9,11,12,25].map(n=>[n,'Ready candidate']))
})

test('unknown, pending and negative evidence remain visible without implying a clean merge',()=>{
  const data=input({pulls:[pull(1,{checks:'FAILURE',review:'CHANGES_REQUESTED',baseStatus:'conflict'}),pull(2,{checks:'PENDING'}),
    pull(3,{review:'UNKNOWN'}),pull(4,{mergeStateStatus:undefined}),pull(5,{pathsPartial:true}),pull(6,{issues:[200]}),
    pull(7,{issues:[201]}),pull(8,{base:'maintenance'}),pull(9,{base:'feature/22'}),pull(22,{headRepository:'fork/app'})],
    issues:[issue(201,{blockersPartial:true})]})
  const rows=projectQueue(data)
  const evidence=(n:number)=>rows.find(r=>r.pr===n)!.detail!
  assert.match(evidence(1),/Checks failed/)
  assert.match(evidence(1),/Changes requested/)
  assert.match(evidence(1),/Merge conflict/)
  assert.match(evidence(2),/Checks pending/)
  assert.match(evidence(3),/Approval unknown/)
  assert.match(evidence(4),/Clean merge unverified/)
  assert.match(evidence(5),/Changed-path coverage incomplete/)
  assert.match(evidence(6),/dependency coverage incomplete/)
  assert.match(evidence(7),/dependency coverage incomplete/)
  assert.equal(rows.find(r=>r.pr===8)?.state,'Non-default base')
  assert.doesNotMatch(evidence(9),/Stacked/)
})

test('dependency cycles are distinct from their downstream consumers and missing prerequisites',()=>{
  const data=input({pulls:[pull(10,{issues:[1]}),pull(11,{issues:[2]})],issues:[issue(1),issue(2)]},
    {tasks:[task(3,{dependencies:['#2']}),task(2,{dependencies:['#1']}),task(1,{dependencies:['#2']}),task(4,{dependencies:['#88']})]})
  const rows=projectQueue(data)
  assert.deepEqual(rows.filter(r=>r.state==='Dependency cycle').map(r=>r.pr),[10,11])
  assert.ok(rows.findIndex(r=>r.pr===11)<rows.findIndex(r=>r.issue===3))
  assert.match(rows.find(r=>r.issue===4)!.detail!,/Depends on issue #88/)
})

test('a bound task hold stays on its exact PR head and a draft does not reserve overlapping paths',()=>{
  const a=pull(10,{issues:[1]}),b=pull(11,{issues:[1],overlaps:[12]}),draft=pull(12,{draft:true})
  const hold=task(1,{pr:a.url,head:a.head,state:'Paused / REVIEWING',stage:'blocked',validation:'Review paused'})
  const data=input({pulls:[draft,b,a],issues:[issue(1)]},{tasks:[hold]})
  const rows=projectQueue(data)
  assert.equal(rows.find(r=>r.pr===10)?.state,'Blocked')
  assert.equal(rows.find(r=>r.pr===11)?.state,'Ready candidate')
  assert.equal(rows.find(r=>r.pr===12)?.state,'Draft')
  assert.match(rows.find(r=>r.pr===12)!.detail!,/paths overlap PR #11/)
  a.head='b'.repeat(40)
  assert.equal(projectQueue(data).find(r=>r.pr===10)?.state,'Ready candidate')
})

test('equally eligible changes sort by creation time then stable PR number, independently of transport order',()=>{
  const pulls=[pull(8,{createdAt:2}),pull(9,{createdAt:1}),pull(7,{createdAt:2}),pull(1,{createdAt:undefined})]
  const rows=projectQueue(input({pulls}))
  assert.deepEqual(rows.map(r=>r.pr),[9,7,8,1])
  assert.deepEqual(projectQueue(input({pulls:[...pulls].reverse()})),rows)
  assert.deepEqual([...pulls].sort(comparePullAge).map(p=>p.number),[9,7,8,1])
})
