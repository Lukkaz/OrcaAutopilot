import { assert, test } from 'orca/testing'
import { readOverview } from './overview'
import type { DashboardTask } from './protocol'

test('overview observes consented repositories once, retains partial sources and resolves duplicate issues',async()=>{
  const tracked:DashboardTask={id:'1',issue:'#1',title:'Local task',stage:'queue',state:'Ready',dependencies:[],validation:'',activity:[],actions:['pause'],retries:0}
  const merged:DashboardTask={...tracked,title:'Merged task',stage:'complete',state:'Merged',pr:'https://github.com/team/a/pull/12'}
  const owner={issue:2,installation:'other',execution:'exec',developer:'teammate',heartbeatAt:Date.now(),expiresAt:Date.now()+10000}
  const profiles=['a','clone','b','changed','new'].map(project=>({project,consent:project==='new'?'':project==='clone'?'team/a':'team/'+project,mode:'assisted' as const}))
  const directory={truncated:false,projects:profiles.map(p=>({id:p.project,kind:'git',hostId:'local',path:p.project}))}
  const scanned:string[]=[]
  const overview=await readOverview(profiles,directory,{
    origin:async path=>path==='changed'?'different/origin':path==='clone'?'team/a':'team/'+path,
    installation:async()=>'self',
    tracked:async()=>[tracked],
    ready:async repo=>{ scanned.push(repo); return {tasks:[tracked],base:'main',branchProtection:'disabled'} },
    progress:async()=>({tasks:[merged],partial:false}),
    claims:async()=>({claims:[owner,{...owner,issue:3,expiresAt:1}],partial:false}),
    stations:async repo=>{ if(repo==='team/b')throw new Error('offline'); return [{id:'self',assigned:1,at:Date.now()}] }
  })
  assert.deepEqual(scanned,['team/a','team/b'])
  assert.equal(overview.partial,true)
  assert.deepEqual(overview.projects.map(p=>p.projectId),['a','clone','b','changed'])
  assert.deepEqual(overview.projects[0].tasks.map(t=>[t.issue,t.state,t.actions]),[['#1','Merged',[]],['#2','Claimed',[]]])
  assert.equal(overview.projects[0].tasks[0].pr,merged.pr)
  assert.equal(overview.projects[0].localInstallation,'self')
  assert.equal(overview.projects[0].policy?.branchProtection,'disabled')
  assert.deepEqual(overview.projects[2].sources,{tasks:'current',claims:'current',stations:'unavailable'})
  assert.deepEqual(overview.projects[3].sources,{tasks:'unavailable',claims:'unavailable',stations:'unavailable'})
})
