import { test } from 'node:test'
import { assert } from 'orca/testing'
import { buildHomeData } from './home-data'
import type { RepositoryActivity } from './repository-activity'

const now=Date.UTC(2026,11,19), day=86_400_000
const issue={number:1,title:'Scope',url:'issue',assignees:[],labels:[],blockedBy:[],updatedAt:now}
const pr={number:2,title:'Fix',url:'pr',author:'dev',head:'a',base:'main',draft:false,merged:false,
  review:'NONE',checks:'SUCCESS',issues:[1],updatedAt:now}
const snapshot:RepositoryActivity={repository:'org/repo',observedAt:now,base:'main',partial:false,issues:[issue],
  openIssueTotal:1,pulls:[pr],completionHistory:{periodDays:28,previous:2,recent:4}}

test('Home keeps one latest observation per number and separates outcome clocks from edits',()=>{
  const data=buildHomeData({...snapshot,pulls:[pr,pr,{...pr,number:4,merged:true,mergedAt:now-2}],
    closedPulls:[{...pr,number:5,closedAt:now-3}],
    closedIssues:[{...issue,number:6,closedAt:now-4},{...issue,number:7,completedGoal:true,closedAt:now-5},
      {...issue,closedAt:now-6}]},now)
  assert.deepEqual(data.events.map(e=>[e.kind,e.at]),[['pr-open',now],['issue-open',now],
    ['pr-merged',now-2],['pr-closed',now-3],['issue-closed',now-4],['issue-completed',now-5]])
  assert.equal(data.incomplete,true)
  assert.equal(buildHomeData(undefined,now).events.length,0)
})

test('Home prefers a verified merge on ties and abstains on a tied issue closure',()=>{
  const merged={...pr,merged:true,mergedAt:now}
  for (const pulls of [[pr,merged],[merged,pr]]) {
    const data=buildHomeData({...snapshot,pulls,closedIssues:[{...issue,closedAt:now}]},now)
    assert.equal(data.events.find(e=>e.number===pr.number)?.kind,'pr-merged')
    assert.equal(data.forecast.state,'incomplete')
    assert.equal(data.forecast.earliestMs,undefined)
  }
})

test('Home projects fixed issue scope using observed periods and explicit deadlines only',()=>{
  const forecast=(days?:number)=>buildHomeData(snapshot,now,days===undefined ? undefined : now+days*day).forecast
  const f=forecast()
  assert.deepEqual([f.state,f.samples,f.periodDays,f.remaining,f.earliestMs,f.latestMs],
    ['estimated',6,28,1,now+3.5*day,now+7*day])
  assert.deepEqual([undefined,-1,2,4,7].map(d=>forecast(d).risk),['unknown','overdue','high','possible','low'])
})

test('Home never dates stale, incomplete, blocked, empty or thin scope',()=>{
  for (const [state,change] of Object.entries({
    stale:{observedAt:now-7*60_000},incomplete:{openIssueTotal:2},blocked:{issues:[{...issue,blockedBy:[5]}]},
    empty:{issues:[],openIssueTotal:0},insufficient:{completionHistory:{periodDays:28,previous:1,recent:8}}
  })) {
    const f=buildHomeData({...snapshot,...change},now,now+day).forecast
    assert.deepEqual([f.state,f.earliestMs,f.latestMs,f.risk],[state,undefined,undefined,'unknown'])
  }
  assert.equal(buildHomeData(null,now).forecast.state,'unavailable')
  assert.equal(buildHomeData({...snapshot,completionHistory:undefined},now).forecast.state,'incomplete')
})
