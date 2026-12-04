import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { DashboardTask } from './protocol'
import { focusTimelineAgent, resolveTimelineAgent } from './timeline-agent'

const target={repository:'org/repo',projectId:'project',number:18,kind:'issue' as const}
const url='https://github.com/org/repo/issues/18'
const pr='https://github.com/org/repo/pull/24'
const workspace='identity:wt2:local:tree'
const terminal='term_ebbac489-bcd9-4017-94ce-c0d8533ff005'
const session='agent-session'
const expected={workspace,terminal,session}
const worktree={id:workspace,path:'C:\\checkout',kind:'worktree',hostId:'local',projectId:'project'}
const status={terminalId:terminal,sessionId:session,agent:'codex',state:'waiting'}
const task:DashboardTask={id:'18',issue:'#18',pr,title:'Managed work',journal:true,workspace:'writer',
  nativeSession:{workspace,terminal},agent:'codex',role:'author',stage:'active',state:'IMPLEMENTING',
  dependencies:[],activity:[],validation:'',retries:0,actions:[]}

function host(overrides:Record<string,unknown>={}) {
  const results:Record<string,unknown>={
    'workspace.list':{workspaces:[worktree],truncated:false},
    'terminal.list':{terminals:[{id:terminal}],truncated:false},
    'agents.list':{agents:[status]},
    'terminal.focus':{focused:true},...overrides
  }
  const calls:{method:string;params?:unknown}[]=[]
  const orca={host:{has:(method:string)=>method in results,async call(method:string,params?:unknown) {
    calls.push({method,params})
    if (!(method in results)) throw new Error(method)
    return results[method]
  }}} as unknown as OrcaWorkerApi
  return {orca,calls}
}
const linked={agent:'codex',linked:true,liveness:'live',terminal}
const row={workspace:{id:'project::C:/checkout',kind:'worktree',hostId:'local',archived:false},
  reference:{provider:'github',type:'issue',number:18,url},agents:[linked]}
function reference(matches:unknown[],extra:Record<string,unknown>={}) {
  return {ok:true,result:{kind:'reference_matches',query:url,truncated:false,
    scope:{repo:'id:project',source:'stored-metadata',includeArchived:false},matches,...extra}}
}

test('managed issue author and PR reviewer resolve their current assignment pane',async()=>{
  const {orca,calls}=host()
  const reader={...task,role:'reviewer' as const,stage:'review' as const}
  const unexpectedLookup=async()=>{throw new Error('managed receipt should win')}
  assert.deepEqual(await resolveTimelineAgent(orca,target,[task],unexpectedLookup),expected)
  assert.deepEqual(await resolveTimelineAgent(orca,{...target,kind:'pr',number:24},[reader],unexpectedLookup),expected)
  assert.deepEqual(calls.map(c=>c.params),[undefined,{workspaceId:workspace},{workspaceId:workspace},
    undefined,{workspaceId:workspace},{workspaceId:workspace}])
})

test('reference discovery binds the exact GitHub reference, CLI checkout and live host agent',async()=>{
  const {orca}=host()
  const find=async(u:string,p:string)=>{
    assert.equal(u,url)
    assert.equal(p,'project')
    return reference([{...row,agents:[{linked:false,title:task.title},linked]}])
  }
  assert.deepEqual(await resolveTimelineAgent(orca,target,[],find),expected)
  const pull={...row.reference,type:'pr',number:24,url:pr}
  assert.deepEqual(await resolveTimelineAgent(orca,{...target,kind:'pr',number:24},[],async()=>
    reference([{...row,reference:pull}],{query:pr})),expected)
})

test('incomplete, mismatched and ambiguous references fail before querying host workspaces',async()=>{
  const {orca,calls}=host()
  for (const result of [
    reference([]),reference([row,row]),reference([row],{truncated:true}),reference([row],{query:pr}),
    reference([row],{scope:{repo:'id:other',source:'stored-metadata',includeArchived:false}}),
    reference([{...row,reference:{...row.reference,url:'https://github.com/other/repo/issues/18'}}]),
    reference([{...row,reference:{...row.reference,type:'pr'}}]),
    reference([{...row,reference:{...row.reference,number:19}}]),
    reference([{...row,workspace:{...row.workspace,id:'other::C:/checkout'}}]),
    reference([{...row,workspace:{...row.workspace,archived:true}}]),
    ...[[{...linked,linked:false,title:task.title}],[linked,linked],[{...linked,liveness:'exited'}],
      [{...linked,liveness:'unverifiable'}],[{...linked,terminal:undefined,sessionId:session}]].map(agents=>reference([{...row,agents}]))
  ]) assert.equal(await resolveTimelineAgent(orca,target,[],async()=>result),null)
  assert.deepEqual(calls,[])
})

test('stale or incomplete journal and host evidence never authorizes another pane',async()=>{
  const directory=(...workspaces:unknown[])=>({'workspace.list':{workspaces,truncated:false}})
  for (const overrides of [
    directory(),directory(worktree,worktree),directory({...worktree,hostId:null}),directory({...worktree,projectId:'other'}),
    {'workspace.list':{workspaces:[worktree],truncated:true}},
    {'terminal.list':{truncated:false,terminals:[{id:'other',title:task.title}]}},
    {'terminal.list':{truncated:true,terminals:[{id:terminal}]}},
    {'agents.list':{agents:[{...status,agent:null}]}},{'agents.list':{agents:[{...status,state:'done'}]}},
    {'agents.list':{agents:[status,status]}},{'agents.list':{agents:[status],truncated:true}}
  ]) assert.equal(await resolveTimelineAgent(host(overrides).orca,target,[task]),null)
  assert.equal(await resolveTimelineAgent(host().orca,target,[task,task]),null)
  assert.equal(await resolveTimelineAgent(host().orca,target,[{...task,nativeSession:{workspace,terminal:'shell'}}]),null)
  assert.equal(await resolveTimelineAgent(host().orca,{...target,kind:'pr',number:24},
    [{...task,pr:'https://github.com/other/repo/pull/24'}],async()=>reference([])),null)
})

test('focus forwards only the runtime terminal handle and requires host confirmation',async()=>{
  const {orca,calls}=host()
  assert.equal(await focusTimelineAgent(orca,expected),true)
  assert.deepEqual(calls,[{method:'terminal.focus',params:{terminalId:terminal}}])
  assert.equal(await focusTimelineAgent(host({'terminal.focus':{focused:false}}).orca,expected),false)
  assert.equal(await focusTimelineAgent(orca,{workspace,terminal:''}),false)
})

test('a reported reference session must still own the same terminal',async()=>{
  const lookup=async()=>reference([{...row,agents:[{...linked,sessionId:session}]}])
  assert.deepEqual(await resolveTimelineAgent(host().orca,target,[],lookup),expected)
  for (const sessionId of ['replacement',null]) {
    const changed=host({'agents.list':{agents:[{...status,sessionId}]}})
    assert.equal(await resolveTimelineAgent(changed.orca,target,[],lookup),null)
  }
})
