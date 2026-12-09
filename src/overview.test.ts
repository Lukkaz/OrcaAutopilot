import { Buffer } from 'node:buffer'
import { assert, test } from 'orca/testing'
import { observedTasks, readOverview } from './overview'
import type { DashboardTask, Station } from './protocol'

const observedStations=(rows:Station[],observedAt=Date.now())=>({rows,observedAt})

test('overview observes consented repositories once, retains partial sources and resolves duplicate issues',async()=>{
  const tracked:DashboardTask={id:'1',issue:'#1',title:'Local task',stage:'queue',state:'Ready',dependencies:[],validation:'',activity:[],actions:['pause'],retries:0}
  const merged:DashboardTask={...tracked,title:'Merged task',stage:'complete',state:'Merged',pr:'https://github.com/team/a/pull/12'}
  const owner={issue:2,installation:'other',execution:'exec',developer:'teammate',heartbeatAt:Date.now(),expiresAt:Date.now()+10000}
  const profiles=['a','clone','b','changed','new'].map(project=>({project,consent:project==='new'?'':project==='clone'?'team/a':'team/'+project,mode:'assisted' as const}))
  const directory={truncated:false,projects:profiles.map(p=>({id:p.project,kind:'git',hostId:'local',path:p.project}))}
  const scanned:string[]=[]
  const activityScans:string[]=[]
  const stationScans:string[]=[]
  const overview=await readOverview(profiles,directory,{
    activity:async repo=>{
      activityScans.push(repo)
      if (repo==='team/b') throw new Error('Unavailable')
      return {repository:repo,base:'main',observedAt:2,partial:false,pulls:[],
        issues:Array.from({length:30},(_,i)=>({number:i+1,title:'Work',url:'https://github.com/team/a/issues/'+(i+1),assignees:[],labels:[]}))}
    },
    origin:async path=>path==='changed'?'different/origin':path==='clone'?'team/a':'team/'+path,
    installation:async()=>'self',
    sharesLocalName:async(project,repo,id)=>project==='a' && repo==='team/a' && id==='self',
    tracked:async()=>[tracked],
    ready:async repo=>{ scanned.push(repo); return {tasks:[tracked],base:'main',branchProtection:'disabled'} },
    progress:async()=>({tasks:[merged],partial:false}),
    claims:async()=>({claims:[owner,{...owner,issue:3,expiresAt:1}],partial:false}),
    stations:async repo=>{
      stationScans.push(repo)
      if(repo==='team/b') throw new Error('offline')
      return observedStations([{id:'self',assigned:1,at:Date.now(),name:'Studio 2'},{id:'old',assigned:0,at:1,name:'Old studio'}],17)
    }
  })
  assert.deepEqual(scanned,['team/a','team/b'])
  assert.deepEqual(stationScans.sort(),[...scanned,'team/new','different/origin'].sort())
  assert.deepEqual(overview.projects[0].stations.map(s=>s.name),['Studio 2',undefined])
  assert.deepEqual(overview.projects[1].stations,overview.projects[0].stations)
  assert.deepEqual(overview.projects[0].stationMembership,{observedAt:17,complete:true})
  assert.deepEqual(overview.projects[1].stationMembership,overview.projects[0].stationMembership)
  assert.equal(overview.projects[2].stationMembership,undefined)
  assert.equal(overview.projects[0].localNameShared,true)
  assert.equal(overview.projects[1].localNameShared,undefined)
  assert.deepEqual([...activityScans].sort(),[...scanned,'team/new','different/origin'].sort())
  assert.equal(overview.projects[0].repositoryActivity?.issues.length,24)
  assert.equal(overview.projects[0].repositoryActivityStatus,'partial')
  assert.equal(overview.projects[2].repositoryActivityStatus,'unavailable')
  assert.equal(overview.projects[3].repositoryActivity?.repository,'different/origin')
  assert.equal(overview.projects[3].observationOnly,true)
  assert.deepEqual(overview.projects[3].tasks,[])
  assert.deepEqual(overview.projects[3].claims,[])
  assert.equal(Object.hasOwn(overview.projects[0].tasks[1],'activityAt'),false)
  assert.equal(overview.partial,true)
  assert.deepEqual(overview.projects.map(p=>p.projectId),['a','clone','b','changed','new'])
  assert.equal(overview.projects[4].observationOnly,true)
  assert.deepEqual(overview.projects[4].claims,[])
  assert.deepEqual(overview.projects[0].tasks.map(t=>[t.issue,t.state,t.actions]),[['#1','Merged',[]],['#2','Claimed',[]]])
  assert.equal(overview.projects[0].tasks[0].pr,merged.pr)
  assert.equal(overview.projects[2].tasks[0].pr,undefined)
  assert.equal(overview.projects[0].localInstallation,'self')
  assert.equal(overview.projects[0].policy?.branchProtection,'disabled')
  assert.deepEqual(overview.projects[2].sources,{tasks:'current',claims:'current',stations:'unavailable'})
  assert.deepEqual(overview.projects[3].sources,{tasks:'unavailable',claims:'unavailable',stations:'current'})
})

test('a busy recent timeline preserves older branch evidence without duplicating full rows or making another read',async()=>{
  const issues=Array.from({length:26},(_,i)=>({number:i+1,title:'Issue '+i,updatedAt:100-i,
    url:'https://github.com/team/a/issues/'+(i+1),labels:[],assignees:[],subIssues:{completed:1,total:3}}))
  const pr={number:97,title:'Older active PR',url:'https://github.com/team/a/pull/97',author:'Pat',updatedAt:1,
    base:'main',head:'a'.repeat(40),headRefName:'feature',headRepository:'team/a',merged:false,draft:false,
    checks:'SUCCESS',review:'NONE',issues:[40],branchIssue:40,goalChecklist:{completed:2,total:3},
    prMergeForecastReason:'overdue' as const,prMergeCi:'unknown' as const,prMergeBasePull:96}
  let reads=0
  const observed=await readOverview([],{truncated:false,projects:[{id:'a',path:'a',hostId:'local',kind:'git'}]},{
    origin:async()=>'team/a',activity:async()=>{reads++;return {repository:'team/a',base:'main',observedAt:101,partial:false,issues,pulls:[pr]}},
    installation:async()=>undefined,tracked:async()=>[],ready:async()=>({tasks:[],base:'main',branchProtection:'unknown'}),
    claims:async()=>({claims:[],partial:false}),stations:async()=>observedStations([])})
  const result=observed.projects[0].repositoryActivity!
  assert.equal(reads,1)
  assert.equal(result.issues.length,24)
  assert.equal(result.pulls.length,0)
  assert.deepEqual(result.branchEvidence?.pulls.map(p=>[p.headRefName,p.branchIssue,p.goalChecklist?.completed]),[['feature',40,2]])
  assert.deepEqual(result.branchEvidence?.issues.map(i=>i.number),[25,26])
  const compact=result.branchEvidence!.pulls[0]
  assert.deepEqual([compact.prMergeForecastReason,compact.prMergeCi,compact.prMergeBasePull],['overdue','unknown',96])
  assert.equal(Object.hasOwn(compact,'title'),false)
  assert.deepEqual(observed,JSON.parse(JSON.stringify(observed)))
})

test('a first-time reader sees a named peer and its claim-bound remaining work without scheduler setup',async()=>{
  const now=Date.now()
  const station={id:'other-install',name:'Peer',assigned:0,at:now-10_000}
  const owner={issue:8,installation:station.id,execution:'exec',developer:'bob',heartbeatAt:now,expiresAt:now+60000,branch:'task/8'}
  const task:DashboardTask={id:'report',issue:'#8',title:'Develop',stage:'active',state:'IMPLEMENTING',role:'author',agent:'codex',
    execution:'exec',dependencies:[],validation:'',activity:[],actions:[],retries:0,eta:now+60_000,
    effort:{completedUnits:6,remainingUnits:4,observedAt:now,percentRemaining:40}}
  const project={id:'checkout',path:'checkout',hostId:'local',kind:'git'}
  const forbidden=async()=>{throw new Error('unexpected workflow access')}
  const [row]=(await readOverview([],{projects:[project],truncated:false},{
    origin:async()=>'team/repo',activity:async()=>({repository:'team/repo',base:'main',observedAt:now,partial:false,pulls:[],issues:[]}),
    installation:async()=>'this-install',ready:forbidden,tracked:forbidden,claims:forbidden,
    progress:async()=>({tasks:[task],partial:false,ledger:{claims:[owner],partial:false}}),stations:async()=>observedStations([station])
  })).projects
  assert.equal(row.observationOnly,true)
  assert.equal(row.localInstallation,'this-install')
  assert.deepEqual(row.stations,[station])
  assert.equal(row.claims[0].branch,'task/8')
  assert.equal(row.tasks[0].effort?.percentRemaining,40)
  assert.equal(row.tasks[0].eta,task.eta)
  assert.deepEqual(row.tasks[0].actions,[])
})

test('budgeted workstation reads keep both names and share branch space across peers',async()=>{
  const projects=Array.from({length:12},(_,i)=>({id:'p'+i,path:'p'+i,kind:'git',hostId:'local'}))
  const forbidden=async()=>{throw new Error('Unexpected workflow read')}
  const branches=Array.from({length:16},(_,i)=>({branch:'a'.repeat(148)+i,provider:'codex'}))
  const result=await readOverview([],{projects,truncated:false},{
    origin:async p=>'team/'+p,ready:forbidden,tracked:forbidden,claims:forbidden,installation:async()=>undefined,
    stations:async()=>observedStations([{id:'one',name:'First',assigned:0,at:Date.now(),branches},
      {id:'two',name:'Second',assigned:0,at:Date.now(),branches:[{branch:'main',provider:'claude'}]}],12)
  })
  assert.equal(result.partial,true)
  for (const row of result.projects) {
    assert.deepEqual(row.stations.map(s=>s.name),['First','Second'])
    assert.equal(row.stations[1].branches?.[0].branch,'main')
    assert.equal(row.sources.stations,'partial')
    assert.deepEqual(row.stationMembership,{observedAt:12,complete:true})
  }
  assert.ok(Buffer.byteLength(JSON.stringify(result))<=175*1024)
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
    claims:async()=>{otherLedgerReads++; return {claims:[],partial:false}},stations:async()=>observedStations([])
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
      stations:async()=>observedStations([{id:'private-station',at:Date.now(),assigned:1,name:'private studio'}])
    })
    assert.equal(result.partial,true)
    assert.equal(JSON.stringify(result).includes('private'),false)
    assert.deepEqual(result.projects[0].sources,{tasks:'unavailable',claims:'unavailable',stations:'unavailable'})
  }
})

test('passive coverage shares clone reads, retains late repositories and bounds in-flight scans and reply bytes',async()=>{
  const projects=Array.from({length:29},(_,i)=>({id:'p'+i,path:'p'+i,kind:'git',hidden:false,hostId:'local'}))
  projects.push({...projects[0],id:'clone',path:'clone'}, {...projects[0],id:'hidden',path:'private',hidden:true},
    {...projects[0],id:'paired',path:'private',hostId:'paired'}, {...projects[0],id:'folder',path:'private',kind:'folder'})
  const reads:string[]=[]
  let flight=0,maximum=0,managedReads=0
  const forbidden=async()=>{ managedReads++; throw new Error('Unexpected workflow read') }
  const overview=await readOverview([],{truncated:false,projects},{
    origin:async path=>{assert.ok(path!=='private'); return 'org/'+(path==='clone' ? 'p0' : path)},
    installation:forbidden,tracked:forbidden,ready:forbidden,progress:forbidden,claims:forbidden,stations:async()=>observedStations([]),
    activity:async repo=>{
      reads.push(repo)
      maximum=Math.max(maximum,++flight)
      await new Promise(resolve=>setTimeout(resolve,1))
      flight--
      const issues=Array.from({length:40},(_,i)=>({number:i+1,updatedAt:i+1,title:'x'.repeat(180),url:'',labels:[],assignees:[]}))
      return {repository:repo,base:'main',partial:false,observedAt:100,issues,pulls:[],closedIssues:[{...issues[0],number:90,updatedAt:99}]}
    }
  })
  assert.equal(new Set(reads).size,29)
  assert.equal(reads.length,29)
  assert.ok(maximum>1 && maximum<=3)
  assert.equal(managedReads,0)
  assert.equal(overview.projects.length,30)
  assert.equal(overview.partial,true)
  assert.ok(Buffer.byteLength(JSON.stringify(overview))<=175*1024)
  assert.equal(overview.projects.filter(row=>row.repositoryActivity).length,29)
  assert.equal(overview.projects.find(row=>row.projectId==='clone')?.repositoryActivityStatus,'partial')
  for (const row of overview.projects.filter(row=>row.repositoryActivity)) {
    assert.equal(row.repositoryActivityStatus,'partial')
    assert.equal(row.repositoryActivity?.issues[0].number,40)
    assert.equal(row.repositoryActivity?.closedIssues?.[0].number,90)
    assert.ok(row.repositoryActivity!.issues.length<40)
  }
})

test('passive data is removed when visibility changes during observation',async()=>{
  const local={id:'local',path:'checkout',hostId:'local',kind:'git'}
  const forbidden=async()=>{throw new Error('Unavailable')}
  const result=await readOverview([],{truncated:false,projects:[local]},{
    currentDirectory:async()=>({truncated:false,projects:[{...local,kind:'folder'}]}),
    origin:async()=>'org/private',activity:async repo=>({repository:repo,base:'private-branch',observedAt:100,partial:false,issues:[],pulls:[]}),
    installation:forbidden,tracked:forbidden,ready:forbidden,claims:forbidden,stations:forbidden
  })
  assert.equal(result.partial,true)
  assert.equal(result.projects[0].repositoryActivityStatus,'unavailable')
  assert.ok(!JSON.stringify(result).includes('private'))
})

test('waiting counts survive history caps, deduplicate one issue across ready and journal, and keep clone coverage independent',async()=>{
  const tracked:DashboardTask={id:'1',issue:'#1',title:'Waiting',stage:'queue',state:'Queued',dependencies:[],validation:'',activity:[],actions:[],retries:0}
  const tasks=Array.from({length:120},(_,i)=>({...tracked,id:String(i+1),issue:'#'+(i+1)}))
  const profiles=['one','clone'].map(project=>({project,consent:'team/repo',mode:'observe' as const}))
  const directory={truncated:false,projects:profiles.map(p=>({id:p.project,kind:'git',hostId:'local',path:p.project}))}
  let reads=0
  const result=await readOverview(profiles,directory,{
    origin:async()=>'team/repo',ready:async()=>({tasks,base:'main',branchProtection:'disabled'}),
    tracked:async project=>project==='one' ? [tracked] : [],installation:async()=>undefined,
    claims:async()=>({claims:[],partial:false}),progress:async()=>({tasks:[],partial:false}),stations:async()=>observedStations([]),
    activity:async()=>{reads++;return {repository:'team/repo',base:'main',observedAt:1,partial:true,mergeQueueDepth:3,issues:[],pulls:[]}}
  })
  assert.deepEqual(result.projects.map(row=>row.waitingIssues),[120,120])
  assert.ok(result.projects.every(row=>row.tasks.length<120 && row.sources.tasks==='partial'))
  assert.equal(result.projects[0].repositoryActivity?.mergeQueueDepth,3)
  assert.equal(result.projects[1].repositoryActivity,undefined)
  assert.equal(reads,1)
})
