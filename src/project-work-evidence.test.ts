import {assert,test} from 'orca/testing'
import {projectWorkEvidence} from './project-work-evidence'
import type {NativeSession,OverviewProject,ProjectInventory,Station} from './protocol'

const now=2_000_000
const local={id:'p',name:'Project',local:true,hidden:false,kind:'git' as const,workspaces:2,working:2,waiting:1,partial:false,localWorking:2}
const session:NativeSession={projectId:'p',workspaceId:'tree',workspaceName:'Tree',terminalId:'term',provider:'codex',
  branch:'topic',local:true,state:'working',title:null}
const project:OverviewProject={projectId:'p',repository:'acme/tools',localInstallation:'own',claims:[],tasks:[],stations:[],
  sources:{tasks:'current',stations:'current',claims:'current'}}
const peer:Station={id:'other',name:'Other',at:now,assigned:9,branches:[{branch:'topic',provider:'codex'}],workingAgents:2}
const inventory:ProjectInventory={projects:[local],nativeSessions:[session],partial:false}
const evidence=(inv:ProjectInventory|null,p:OverviewProject)=>projectWorkEvidence('p','acme/tools','main',inv,p,now)

test('Active counts distinct working agents per installation, including two on one branch',()=>{
  const inv={...inventory,nativeSessions:[session,{...session,terminalId:'second'},{...session,state:'waiting' as const,branch:'idle'},
    {...session,projectId:'other',branch:'wrong'},{...session,local:false,branch:'paired'}]}
  const result=evidence(inv,{...project,stations:[peer,{...peer,id:'own',workingAgents:9},
    {...peer,at:now-1000,workingAgents:12},{...peer,id:'expired',at:0,workingAgents:7}]})
  assert.deepEqual([result.active,result.activeComplete,result.activeObserved],[4,true,true])
  assert.deepEqual([...new Set(result.branches.map(b=>b.branch))],['topic'])
  const legacy=evidence(inv,{...project,stations:[{...peer,workingAgents:undefined,branches:[...peer.branches!,...peer.branches!]}]})
  assert.deepEqual([legacy.active,legacy.activeComplete],[3,false])
  const anonymous=evidence(inv,{...project,localInstallation:undefined,stations:[peer]})
  assert.deepEqual([anonymous.active,anonymous.activeComplete],[2,false])
  const stale=evidence(inv,{...project,stations:[{...peer,at:now-15*60_000}]})
  assert.deepEqual([stale.active,stale.activeComplete],[2,false])
  const revoked=evidence(inv,{...project,repository:'another/repo',stations:[peer]})
  assert.deepEqual([revoked.active,revoked.activeComplete],[2,false])
})

test('verified local links and fresh repository claims bind a working branch; idle default branches contribute no work',()=>{
  const claim={installation:'own',issue:7,execution:'x',developer:'me',heartbeatAt:now,expiresAt:now+1000,branch:'claimed'}
  const task={id:'12',issue:'#12',stage:'active' as const,state:'IMPLEMENTING',title:'Implement',retries:0,validation:'',
    dependencies:[],actions:[],activity:[],journal:true as const,agent:'codex',nativeSession:{workspace:'tree',terminal:'term'}}
  const inv={...inventory,nativeSessions:[session,{...session,terminalId:'b',branch:'main'},
    {...session,terminalId:'c',branch:'linked',linkedIssue:{repository:'ACME/tools',number:9}},
    {...session,terminalId:'idle',branch:'ignore',state:'waiting' as const}]}
  const result=evidence(inv,{...project,tasks:[task],claims:[claim,{...claim,issue:8,expiresAt:now}]})
  assert.deepEqual(result.branchIssues.sort((a,b)=>a-b),[7,9,12])
  assert.deepEqual(result.branches,[{branch:'topic',issue:12},{branch:'linked',issue:9},{branch:'claimed',issue:7}])
  const wrong=evidence(inv,{...project,tasks:[{...task,agent:'other'}]})
  assert.deepEqual(wrong.branchIssues,[9])
  const missing=evidence(null,{...project,sources:{...project.sources,stations:'unavailable'}})
  assert.deepEqual([missing.active,missing.activeObserved,missing.activeComplete],[0,false,false])
  const idle=evidence({...inventory,projects:[{...local,working:0,localWorking:0}],nativeSessions:[]},project)
  assert.deepEqual([idle.active,idle.activeObserved,idle.activeComplete],[0,true,true])
})
