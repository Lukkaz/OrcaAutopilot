import {assert, test} from 'orca/testing'
import {readLinkedIssueBinder} from './linked-issue-progress'

const path = 'C:/work/checkout'
const workspace = {id:'identity:wt2:local:instance-a', kind:'worktree', hostId:'local', projectId:'registration', path:'C:\\work\\checkout'}
const issue = {provider:'github', type:'issue', number:23}
const row = {repoId:'registration', projectId:'github:Owner/Repo', hostId:'local', isArchived:false, path,
  id:'registration::'+path, identity:{executionHostId:'local', instanceId:'instance-a', key:'wt2:local:instance-a'},
  linkedIssue:23, linkedItems:[issue]}
const page = (worktrees: unknown[]) => ({ok:true,result:{worktrees,totalCount:worktrees.length,truncated:false}})
const bind = (worktrees: unknown[]) => readLinkedIssueBinder(async () => page(worktrees))

test('one bounded listing binds the exact local project, checkout and modern or legacy workspace ID', async () => {
  let calls = 0
  const lookup = await readLinkedIssueBinder(async args => {
    assert.deepEqual(args,['worktree','list','--limit','256'])
    calls++
    return page([row])
  })
  const target = {repository:'owner/repo',number:23}
  assert.deepEqual(lookup(workspace),target)
  assert.deepEqual(lookup({...workspace,id:row.id}),target)
  for (const change of [{id:'wrong'}, {path:path+'-other'}, {projectId:row.projectId}, {projectId:'other'}, {kind:'folder'}, {hostId:'ssh:x'}])
    assert.equal(lookup({...workspace,...change}),undefined)
  assert.equal(calls,1)
})

test('same-number GitHub issues retain the repository named by their link or explicit source context', async () => {
  const elsewhere = {provider:'github',projectId:'github:Else/Repo',providerIdentity:{provider:'github',owner:'Else',repo:'Repo'}}
  for (const item of [{...issue,url:'https://github.com/Else/Repo/issues/23'}, {...issue,taskSourceContext:elsewhere}]) {
    const lookup = await bind([row, {...row, repoId:'second', id:'second::'+path, identity:null, linkedItems:[item]}])
    assert.deepEqual(lookup(workspace),{repository:'owner/repo',number:23})
    assert.deepEqual(lookup({...workspace,id:'second::'+path,projectId:'second'}),{repository:'else/repo',number:23})
  }
})

test('multiple links, conflicting identities, archived worktrees and text-only hints stay unlinked', async () => {
  for (const change of [{linkedItems:[issue,{...issue,url:'https://github.com/other/repo/issues/23'}]},
    {linkedItems:[{...issue,url:'https://github.com/org/repo/pull/23'}]}, {linkedItems:[{...issue,url:'https://github.com/org/repo/issues/22'}]},
    {linkedItems:[{...issue,url:'https://github.com/evil/repo/issues/23',taskSourceContext:{provider:'github',projectId:'github:owner/repo'}}]},
    {linkedIssue:null,linkedItems:[{...issue,url:'https://github.com/org/repo/issues/23',origins:[{kind:'observed'}]}]},
    {linkedItems:[{...issue,repoId:'different'}]}, {linkedItems:[{...issue,provider:'gitlab'}]}, {linkedIssue:7},
    {isArchived:true}, {id:'other::'+path}, {projectId:'Owner #23',branch:'gh-23',displayName:'Owner/Repo#23'}])
    assert.equal((await bind([{...row,...change}]))(workspace),undefined)
})

test('colliding checkout or workspace identity cannot attach evidence', async () => {
  assert.equal((await bind([row,{...row,linkedItems:[]}]))(workspace),undefined)
  const otherPath = path+'-other'
  assert.equal((await bind([row,{...row,id:'registration::'+otherPath,path:otherPath}]))(workspace),undefined)
})

test('failed, malformed, truncated and over-limit local responses leave inventory usable', async () => {
  for (const reply of [null, {ok:false}, {ok:true,result:{worktrees:[row],totalCount:2,truncated:false}},
    {ok:true,result:{worktrees:[row],totalCount:1,truncated:true}}, page(Array(257).fill(row))]) {
    assert.equal((await readLinkedIssueBinder(async () => reply))(workspace),undefined)
  }
  assert.equal((await readLinkedIssueBinder(async () => {throw new Error('timeout')}))(workspace),undefined)
})
