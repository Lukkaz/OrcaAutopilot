import { assert, test } from 'orca/testing'
import { verifyRetirement } from './owned-retirement'

const instance='11111111-2222-4333-8444-555555555555'
const id='project::/fixture'
const identity='identity:wt2:local:'+instance
const target={id, projectId:'project', path:'/fixture', branch:'story/29', head:'1'.repeat(40), completedPanes:[{paneKey:'pane',state:'done'}]}
const row={id, path:target.path, instanceId:instance, identity:{key:identity.slice(9),instanceId:instance,executionHostId:'local'},
  hostId:'local', repoId:'project', isMainWorktree:false, isBare:false, isPinned:false, isArchived:false,
  childWorktreeIds:[], workspaceStatus:'completed', branch:'refs/heads/story/29', head:target.head}
const agent={hostId:'local', worktreeId:id, kind:'terminal', state:'done', paneKey:'pane'}
const inventory={truncated:false, hostScope:{hostIds:['local']}, agents:[agent]}
const emptySchedules={automations:[],orphanCount:0}

function inspect(replies:Record<string,unknown>={}, focused:string|undefined='project::/another') {
  const responses:Record<string,unknown>={'worktree':{worktree:row},'agent':inventory,
    'automations':emptySchedules,'tab':{tabs:[]},...replies}
  return verifyRetirement(target,async()=>focused,async args=>({ok:true,result:responses[args[0]]}))
}

test('removes by stable native instance only after checking workspace, schedules, sessions and tabs',async()=>{
  assert.equal(await inspect(),identity)
  for (const focused of [id,'id:'+id,identity,'','unknown']) await assert.rejects(inspect({},focused))
  for (const delta of [{head:'2'.repeat(40)}, {workspaceStatus:'paused'}, {isMainWorktree:true},
    {childWorktreeIds:['child']}, {isPinned:true}, {branch:'refs/heads/other'}])
    await assert.rejects(inspect({worktree:{worktree:{...row,...delta}}}))
  for (const workspaceId of [id,identity]) for (const enabled of [true,false])
    await assert.rejects(inspect({automations:{...emptySchedules,automations:[{workspaceId,workspaceMode:'existing',enabled}]}}))
  for (const replies of [{automations:{}},{automations:{...emptySchedules,orphanCount:1}},
    {tab:{tabs:[{id:'user-tab'}]}},{agent:{...inventory,truncated:true}}]) await assert.rejects(inspect(replies))
  for (const delta of [{kind:'chat'}, {state:'working'}, {state:'waiting'}, {state:'blocked'}, {paneKey:'user-session'}])
    await assert.rejects(inspect({agent:{...inventory,agents:[{...agent,...delta}]}}))
})
