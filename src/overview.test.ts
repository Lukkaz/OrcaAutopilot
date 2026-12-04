import { assert, test } from 'orca/testing'
import { observedTasks, readOverview } from './overview'
import type { DashboardTask } from './protocol'

test('overview observes consented repositories once, retains partial sources and resolves duplicate issues',async()=>{
  const tracked:DashboardTask={id:'1',issue:'#1',title:'Local task',stage:'queue',state:'Ready',dependencies:[],validation:'',activity:[],actions:['pause'],retries:0}
  const merged:DashboardTask={...tracked,title:'Merged task',stage:'complete',state:'Merged',pr:'https://github.com/team/a/pull/12'}
  const owner={issue:2,installation:'other',execution:'exec',developer:'teammate',heartbeatAt:Date.now(),expiresAt:Date.now()+10000}
  const profiles=['a','clone','b','changed','new'].map(project=>({project,consent:project==='new'?'':project==='clone'?'team/a':'team/'+project,mode:'assisted' as const}))
  const directory={truncated:false,projects:profiles.map(p=>({id:p.project,kind:'git',hostId:'local',path:p.project}))}
  const scanned:string[]=[]
  const activityScans:string[]=[]
  const overview=await readOverview(profiles,directory,{
    activity:async repo=>{
      activityScans.push(repo)
      if (repo==='team/b') throw new Error('Unavailable')
      return {repository:repo,base:'main',observedAt:2,partial:false,pulls:[],
        issues:Array.from({length:16},(_,i)=>({number:i+1,title:'Work',url:'https://github.com/team/a/issues/'+(i+1),assignees:[],labels:[]}))}
    },
    origin:async path=>path==='changed'?'different/origin':path==='clone'?'team/a':'team/'+path,
    installation:async()=>'self',
    tracked:async()=>[tracked],
    ready:async repo=>{ scanned.push(repo); return {tasks:[tracked],base:'main',branchProtection:'disabled'} },
    progress:async()=>({tasks:[merged],partial:false}),
    claims:async()=>({claims:[owner,{...owner,issue:3,expiresAt:1}],partial:false}),
    stations:async repo=>{ if(repo==='team/b')throw new Error('offline'); return [{id:'self',assigned:1,at:Date.now()}] }
  })
  assert.deepEqual(scanned,['team/a','team/b'])
  assert.deepEqual(activityScans,scanned)
  assert.equal(overview.projects[0].repositoryActivity?.issues.length,12)
  assert.equal(overview.projects[0].repositoryActivityStatus,'partial')
  assert.equal(overview.projects[2].repositoryActivityStatus,'unavailable')
  assert.equal(overview.projects[3].repositoryActivity,undefined)
  assert.equal(overview.partial,true)
  assert.deepEqual(overview.projects.map(p=>p.projectId),['a','clone','b','changed'])
  assert.deepEqual(overview.projects[0].tasks.map(t=>[t.issue,t.state,t.actions]),[['#1','Merged',[]],['#2','Claimed',[]]])
  assert.equal(overview.projects[0].tasks[0].pr,merged.pr)
  assert.equal(overview.projects[2].tasks[0].pr,undefined)
  assert.equal(overview.projects[0].localInstallation,'self')
  assert.equal(overview.projects[0].policy?.branchProtection,'disabled')
  assert.deepEqual(overview.projects[2].sources,{tasks:'current',claims:'current',stations:'unavailable'})
  assert.deepEqual(overview.projects[3].sources,{tasks:'unavailable',claims:'unavailable',stations:'unavailable'})
})

test('handoff uses the ledger that supplied the stage even without a local installation ID',async()=>{
  const local:DashboardTask={id:'1',issue:'#1',title:'Issue',stage:'active',state:'Implementing',dependencies:[],validation:'',activity:[],actions:['pause'],retries:0}
  const effort={completedUnits:1,remainingUnits:1,observedAt:Date.now(),percentRemaining:50}
  const review:DashboardTask={...local,stage:'review',state:'REVIEWING',role:'reviewer',agent:'claude',execution:'peer',actions:[],effort}
  const owner={issue:1,installation:'other',execution:'peer',developer:'bob',heartbeatAt:Date.now(),expiresAt:Date.now()+60000}
  let otherLedgerReads=0
  const profile={project:'p',consent:'team/a',mode:'assisted' as const}
  const result=await readOverview([profile],{truncated:false,projects:[{id:'p',kind:'git',hostId:'local',path:'p'}]},{
    origin:async()=>profile.consent,installation:async()=>undefined,tracked:async()=>[local],
    ready:async()=>({tasks:[],base:'main',branchProtection:'unknown'}),
    progress:async()=>({tasks:[review],partial:false,ledger:{claims:[owner],partial:false}}),
    claims:async()=>{otherLedgerReads++; return {claims:[],partial:false}},stations:async()=>[]
  })
  assert.equal(otherLedgerReads,0)
  assert.equal(result.projects[0].tasks[0].state,'REVIEWING')
  assert.deepEqual(result.projects[0].tasks[0].effort,effort)
  assert.deepEqual(result.projects[0].tasks[0].actions,[])
  assert.deepEqual(result.projects[0].claims,[owner])
  const [expired]=observedTasks([],[],[review],[{...owner,expiresAt:Date.now()-1}])
  assert.equal(expired.state,'Lease expired')
  assert.equal(expired.agent,undefined)
  assert.equal(expired.role,undefined)
  assert.equal(expired.effort,undefined)
})

test('ownership-only results populate partial task rows',async()=>{
  const profile={project:'p',consent:'team/a',mode:'observe' as const}
  const unavailable=async()=>{throw new Error('offline')}
  const result=await readOverview([profile],{truncated:false,projects:[{id:'p',kind:'git',hostId:'local',path:'p'}]},{
    origin:async()=>profile.consent,installation:unavailable,tracked:unavailable,ready:unavailable,progress:unavailable,
    claims:async()=>({claims:[{issue:42,installation:'peer',developer:'bob',execution:'run',heartbeatAt:Date.now(),expiresAt:Date.now()+60000}],partial:false}),
    stations:unavailable
  })
  assert.equal(result.projects[0].sources.tasks,'partial')
  assert.equal(result.projects[0].tasks[0].issue,'#42')
})

test('the same installation can acquire a new execution without inheriting the old journal or its controls',()=>{
  const local:DashboardTask={id:'1',issue:'#1',journal:true,execution:'old-1',title:'Task',stage:'active',state:'IMPLEMENTING',
    validation:'Local',retries:0,activity:[],actions:['pause'],dependencies:[]}
  const shared:DashboardTask={...local,journal:undefined,execution:'new-1',stage:'review',state:'REVIEWING',actions:[]}
  const owner={issue:1,installation:'host',execution:'new-1',developer:'Pat',heartbeatAt:Date.now(),expiresAt:Date.now()+60000}
  for (const execution of [local.execution,undefined]) {
    const [result]=observedTasks([{...local,execution}],[],[shared],[owner],'host')
    assert.equal(result.execution,'new-1')
    assert.equal(result.state,'REVIEWING')
    assert.deepEqual(result.actions,[])
  }
  const [uncertain]=observedTasks([local],[],[{...shared,execution:'superseded'}],[owner],'host')
  assert.equal(uncertain.state,'Claimed')
  assert.equal(uncertain.role,undefined)
})

test('an origin or visibility change during a scan removes every private projection',async()=>{
  const project={id:'studio',kind:'git',hostId:'local',path:'checkout'}
  const profile={project:project.id,consent:'team/private',mode:'observe' as const}
  for (const change of ['origin','hidden','removed']) {
    let origin=profile.consent
    const result=await readOverview([profile],{projects:[project],truncated:false},{
      origin:async()=>origin,
      currentDirectory:async()=>{
        if(change==='origin') origin='another/repo'
        return {truncated:false,projects:change==='removed'?[]:[{...project,hidden:change==='hidden'}]}
      },
      installation:async()=>'private-installation',tracked:async()=>[],
      activity:async()=>{throw new Error('unavailable')},
      ready:async()=>({tasks:[],base:'private-branch',branchProtection:'enabled'}),
      claims:async()=>({partial:false,claims:[{issue:8,execution:'private-run',installation:'private-peer',
        developer:'private-user',heartbeatAt:Date.now(),expiresAt:Date.now()+60000}]}),
      stations:async()=>[{id:'private-station',at:Date.now(),assigned:1}]
    })
    assert.equal(result.partial,true)
    assert.equal(JSON.stringify(result).includes('private'),false)
    assert.deepEqual(result.projects[0].sources,{tasks:'unavailable',claims:'unavailable',stations:'unavailable'})
  }
})
