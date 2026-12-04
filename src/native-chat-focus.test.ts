import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { focusNativeChat, readChat, type NativeChat } from './native-chat-focus'
import { resolveTimelineAgent } from './timeline-agent'

const session='fa911cbf-abb6-4a77-a84f-ba3116ba16af'
const chat:NativeChat={kind:'chat',provider:'codex',projectId:'project',repository:'org/repo',workspace:'opaque',
  worktreeId:'project::C:/checkout',session,paneKey:'structured-agent-session-'+session+':65b53939-8cdc-4a9a-a986-c7d37c64dbc5',
  title:'Resolve the exact pipeline agent'}
const place={kind:'chat',agent:'codex',hostId:'local',state:'working',worktreeId:chat.worktreeId,
  orcaSessionId:session,paneKey:chat.paneKey,title:chat.title}
const option='worktree-list-option-project%3Agithub%3Aorg%2Frepo%3Alocal%7Cproject%3A%3AC%3A%2Fcheckout'
const parent='164 option '+option+', Secondary Actions: Select'
const agents='\t\t168 tree Agents'
const leaf='\t\t\t169 tree item Working '+chat.title+' - Reviewing tests, Secondary Actions: Select'
const subtree=[parent,'\t165 group',agents,leaf].join('\n')
const after=['179 sortable Working '+chat.title+' Close tab '+chat.title,'187 button Chat settings, Secondary Actions: Expand',
  '191 region Conversation'].join('\n')
const snap=(treeText:string)=>({snapshot:{treeText,truncation:{truncated:false}}})
const results:Record<string,unknown>={
  'agent show':{kind:'chat',orcaSessionId:session,places:[place]},
  'agent list':{agents:[place],truncated:false},
  'computer list-windows':{windows:[{id:131598,app:{bundleId:'Orca'},isMinimized:false,isOffscreen:false,platform:{backend:'uia'}}]},
  directory:snap(parent),subtree:snap(subtree),'computer perform-secondary-action':snap(after),
  'worktree show':{worktree:{hostId:'local',repoId:'project',id:chat.worktreeId}}
}

function fixture(overrides:Record<string,unknown>={}) {
  const calls:string[][]=[]
  const values={...results,...overrides}
  async function query(args:string[]) {
    calls.push(args)
    const command=args.slice(0,2).join(' ')
    const key=command==='computer get-app-state' ? args.includes('--query') ? 'directory' : 'subtree' : command
    if (!(key in values)) throw new Error('Unexpected call '+command)
    return {ok:true,result:values[key]}
  }
  return {calls,query}
}

test('native chat resolution binds a canonical linked session and pane to its unique open local place',async()=>{
  const target={kind:'pr' as const,number:1,repository:chat.repository,projectId:'project'}
  const url='https://github.com/org/repo/pull/1'
  const find=async()=>({ok:true,result:{kind:'reference_matches',scope:{repo:'id:project',includeArchived:false,source:'stored-metadata'},
    query:url,truncated:false,matches:[{reference:{provider:'github',type:'pr',number:1,url},
      workspace:{kind:'worktree',hostId:'local',archived:false,id:'project::C:\\checkout'},
      agents:[{agent:'codex',linked:true,liveness:'live',sessionId:session,paneKey:chat.paneKey}]}]}})
  const orca={host:{call:async(method:string)=>{
    assert.equal(method,'workspace.list')
    return {truncated:false,workspaces:[{id:'opaque',hostId:'local',kind:'worktree',projectId:'project',path:'C:\\checkout'}]}
  }}} as unknown as OrcaWorkerApi
  const f=fixture()
  assert.deepEqual(await resolveTimelineAgent(orca,target,[],find,f.query),process.platform==='win32' ? chat : null)
  assert.ok(f.calls.every(args=>args[0]==='agent'))
})

test('chat focus selects only the sole scoped sidebar agent and verifies the resulting chat and local workspace',async()=>{
  const f=fixture()
  assert.equal(await focusNativeChat(chat,f.query),true)
  const actions=f.calls.filter(args=>args[0]==='computer' && args[1]==='perform-secondary-action')
  assert.equal(actions.length,1)
  const select=actions[0]
  assert.equal(select[select.indexOf('--element-index')+1],'169')
  assert.equal(select[select.indexOf('--action')+1],'Select')
  assert.equal(select[select.indexOf('--window-id')+1],'131598')
  assert.ok(f.calls.every(args=>!args.includes('--restore-window')))
})

test('duplicate, truncated, changed or cross-host agent places prevent all UI access',async()=>{
  for (const overrides of [
    {'agent show':{kind:'chat',orcaSessionId:session,places:[place,place]}},
    {'agent list':{truncated:true,agents:[place]}},{'agent list':{truncated:false,agents:[place,{...place,title:'Another'}]}},
    ...[{orcaSessionId:'other'},{paneKey:'other'},{hostId:'ssh:x'},{worktreeId:'other::C:/checkout'},
      {kind:'terminal'},{agent:'other'},{title:'Renamed'}].map(change=>({'agent list':{truncated:false,agents:[{...place,...change}]}}))
  ]) {
    const f=fixture(overrides)
    assert.equal(await readChat(chat,f.query),null)
    assert.equal(await focusNativeChat(chat,f.query),false)
    assert.ok(f.calls.every(args=>args[0]==='agent'))
  }
})

test('a title alone, hidden rows, duplicate or displaced leaves, and truncated snapshots never send Select',async()=>{
  for (const overrides of [
    {directory:snap(parent.replace('org%2Frepo','org%2Fother'))},{directory:snap(parent+'\n'+parent)},
    {subtree:snap(subtree.replace(parent,'165 group'))},{subtree:snap(subtree+'\n'+leaf)},
    {subtree:snap(subtree.replace(agents,'200 group\n'+agents))},{subtree:snap(subtree.replace(agents,'\t168 group'))},{subtree:snap(subtree.replace(leaf,leaf.trimStart()))},
    {subtree:snap(subtree.replace(chat.title,chat.title+'2'))},
    {subtree:{snapshot:{treeText:subtree,truncation:{truncated:true}}}}
  ]) {
    const f=fixture(overrides)
    assert.equal(await focusNativeChat(chat,f.query),false)
    assert.ok(!f.calls.some(args=>args.includes('perform-secondary-action')))
  }
})

test('an unconfirmed tab or changed workspace never reports successful chat navigation',async()=>{
  for (const overrides of [
    {'computer perform-secondary-action':snap(after.replace(chat.title,'other').replace(chat.title,'other'))},
    {'computer perform-secondary-action':snap(after.replace('region Conversation','region Timeline'))},
    {'worktree show':{worktree:{hostId:'local',repoId:'project',id:'project::C:/different'}}}
  ]) assert.equal(await focusNativeChat(chat,fixture(overrides).query),false)
})
