import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { execFileSync } from 'node:child_process'
import { link, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { completion, createdBranch, createExecution, nativeLaunchReceipt, pushCommit, verifySetupPane } from './execution'
import { stopTargets } from './engine'
import type { PipelineTask } from './pipeline'

const oid = 'a'.repeat(40)
const assignment = {id:'id', role:'reviewer' as const, startHead:oid, deadline:10, workspace:'r'}
const good = {assignment:'id', role:'reviewer', completed:true, head:oid, detail:'Validated tests', approved:true, findings:[]}
const finding = {severity:'minor', path:'src/file.ts', line:1, message:'Handle empty input'}
const invalid: [string, unknown][] = [
  ['null',null], ['array',[]], ['stale nonce',{...good,assignment:'old'}],
  ['wrong role',{...good,role:'author'}], ['unfinished',{...good,completed:false}],
  ['missing flag',{...good,completed:undefined}], ['incorrect head',{...good,head:'b'.repeat(40)}],
  ['partial SHA',{...good,head:oid.slice(0,12)}], ['missing detail',{...good,detail:null}],
  ['empty detail',{...good,detail:' '}], ['oversized detail',{...good,detail:'x'.repeat(4001)}],
  ['untyped verdict',{...good,approved:'yes'}], ['missing findings',{...good,findings:null}],
  ['excessive findings',{...good,findings:Array(51).fill(finding)}],
  ['unsupported severity',{...good,findings:[{...finding,severity:'unknown'}]}],
  ['missing file',{...good,findings:[{...finding,path:''}]}],
  ['absolute file',{...good,findings:[{...finding,path:'/usr/file'}]}],
  ['path traversal',{...good,findings:[{...finding,path:'src/../secrets'}]}],
  ['Windows drive',{...good,findings:[{...finding,path:'C:/Users'}]}],
  ['unknown line',{...good,findings:[{...finding,line:0}]}],
  ['fractional line',{...good,findings:[{...finding,line:1.5}]}],
  ['missing message',{...good,findings:[{...finding,message:''}]}],
  ['approved blocker',{...good,findings:[{...finding,severity:'blocker'}]}],
  ['approved major',{...good,findings:[{...finding,severity:'major'}]}],
  ['rejected without evidence',{...good,approved:false}]
]
for (const [name,value] of invalid) {
  test('rejects review receipt with ' + name, () => assert.throws(() => completion(value,assignment,oid)))
}
test('retains structured findings and actionable remediation feedback', () => {
  const result = completion({...good,approved:false,findings:[finding]},assignment,oid)
  assert.deepEqual(result.findings,[finding])
  assert.match(result.detail,/src\/file.ts:1/)
})
test('requires an author receipt for a new committed head', () => {
  const author = {...assignment,role:'author' as const}
  assert.throws(() => completion({...good,role:'author'},author,oid),/no new commit/)
  const next = 'b'.repeat(40)
  assert.equal(completion({...good,role:'author',head:next},author,next).head,next)
})
test('Orca branch prefixes are normalized without accepting similar branch names', () => {
  const name = 'autopilot-1-run'
  assert.equal(createdBranch('refs/heads/Lukkaz/' + name,name),'Lukkaz/' + name)
  assert.equal(createdBranch(name,name),name)
  assert.throws(() => createdBranch('other/x' + name,name))
})

type AgentState = 'working' | 'waiting' | 'done' | 'blocked'
type Workspace = {id:string; kind:string; projectId:string; hostId:string; branch:string; path:string}
function git(cwd: string, ...args: string[]) {
  return execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
}
async function localReview(runTest: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const temp = await mkdtemp(join(tmpdir(),'autopilot-review-'))
  try { await runTest(await setup(temp)) }
  finally { await rm(temp,{force:true,recursive:true}) }
}
async function setup(temp: string) {
  const root = join(temp,'root')
  const path = join(temp,'writer')
  git(temp,'init','-q','-b','main',root)
  git(root,'-c','user.email=test@example.test','-c','user.name=Test','-c','commit.gpgSign=false','commit','-q','--allow-empty','-m','Initial')
  git(root,'remote','add','origin','https://github.com/owner/repo.git')
  const branch = 'autopilot-1-local'
  const localBranch = 'user/' + branch
  git(root,'worktree','add','-q','-b',localBranch,path,'HEAD')
  const head = git(path,'rev-parse','HEAD')
  const author: Workspace = {id:'w',kind:'worktree',projectId:'p',hostId:'local',branch:'refs/heads/' + localBranch,path}
  const workspaces = [author]
  const state = {agent:'waiting' as AgentState, reviewerStartedAt:5, foreign:false, sameWorkspace:false, replaced:false}
  const removed: string[] = []
  const prompts: string[] = []
  const host = {async call(method: string, input: Record<string,string>) {
    if (method === 'workspace.list') return {workspaces}
    if (method === 'workspace.create') {
      if (state.sameWorkspace) return {workspaceId:'w'}
      assert.equal(input.baseBranch,head)
      const reviewPath = join(temp,'reader'), reviewBranch = 'user/' + input.name
      git(root,'worktree','add','-q','-b',reviewBranch,reviewPath,input.baseBranch)
      workspaces.push({...author,id:'r',path:reviewPath,branch:reviewBranch})
      return {workspaceId:'r'}
    }
    if (input.workspaceId === 'r' && !prompts.length && (method === 'agents.list' || method === 'terminal.list'))
      return method === 'agents.list' ? {agents:[]} : {terminals:state.foreign ? [{id:'unrelated'}] : [],truncated:false}
    if (method === 'agents.list') return {agents:input.workspaceId === 'r' ?
      [{terminalId:'reader',state:state.agent,stateStartedAt:state.reviewerStartedAt}] : [{terminalId:'writer',state:state.agent,stateStartedAt:1}]}
    if (method === 'terminal.list') return {truncated:false,terminals:input.workspaceId === 'r' ?
      [{id:state.foreign ? 'unrelated' : 'reader'}] : [{id:'writer'}]}
    throw new Error('Unexpected host call ' + method)
  }}
  const config = {id:'local',repository:'owner/repo',base:'main',projectId:'p',agent:'codex',maxRemediations:1}
  const task: PipelineTask = {number:1,title:'Example',dependsOn:[],phase:'review',attempts:0,activity:[],workspace:'w',
    branch,localBranch,head,approvedHead:head,author:'writer',terminals:['writer'],pr:2}
  const orca = {host,grantedCapabilities:['agent:launch','terminal:send']} as unknown as OrcaWorkerApi
  const execution = createExecution(orca, async id => {
    const i = workspaces.findIndex(w => w.id === id)
    if (i < 0) throw new Error('Fixture workspace missing')
    git(root,'worktree','remove',workspaces[i].path)
    workspaces.splice(i,1)
    removed.push(id)
  },undefined,undefined,async (workspace,_agent,prompt) => {
    prompts.push(prompt)
    return {terminal:workspace.id === 'r' ? 'reader' : 'writer',paneKey:'pane',operation:'operation'}
  },async target=>state.replaced ? 'replacement' : target.id)
  async function launch() {
    task.reviewer = await execution.launch(config,task,'review')
    task.terminals.push(task.reviewer)
  }
  async function writeReceipt() {
    const file = join(git(workspaces[1].path,'rev-parse','--absolute-git-dir'),'autopilot-' + task.assignment!.id + '.json')
    await writeFile(file,JSON.stringify({...good,head,assignment:task.assignment!.id}))
  }
  return {task,config,state,execution,launch,writeReceipt,removed,workspaces,orca,host,prompts}
}
test('accepts only a submitted native terminal launch receipt bound to this project and path', () => {
  const workspace = {id:'w',projectId:'project',path:'/a/b'}
  const outcome = {kind:'terminal',handle:'term_7ca6e929-f3ed-48c9-9220-8ed841004ccc',paneKey:'tab:leaf'}
  const receipt = {worktreeId:'project::/a/b',outcome,operationId:'launch-1',prompt:{delivery:'submit',outcome:'handed-to-terminal'}}
  const parse = (delta:Record<string,unknown>) => nativeLaunchReceipt(JSON.stringify({ok:true,result:{...receipt,...delta}}),workspace)
  assert.deepEqual(parse({}),{terminal:outcome.handle,paneKey:'tab:leaf',operation:'launch-1'})
  for (const delta of [{worktreeId:'another::/a/b'},{worktreeId:'project::/another'},{outcome:{...outcome,kind:'chat'}},
    {outcome:{...outcome,handle:'bogus'}},{prompt:{delivery:'draft',outcome:'handed-to-terminal'}},{operationId:''}])
    assert.throws(() => parse(delta),/Unexpected native launch receipt/)
})
test('requires an agent launch grant and refuses to stop a native terminal in another workspace', () => localReview(async f => {
  await f.launch()
  assert.equal(f.task.nativeLaunches?.[0].assignment,f.task.assignment?.id)
  await assert.rejects(() => f.execution.stopTerminal!(f.task,'w','reader'),/Cannot verify owned/)
  Object.assign(f.orca,{grantedCapabilities:[]})
  await assert.rejects(() => f.execution.launch(f.config,f.task,'implement'),/permission required/)
  assert.equal(f.prompts.length,1)
}))
test('isolates review and accepts a waiting reviewer only with matching receipt and clean Git state', () => localReview(async f => {
  await f.launch()
  assert.notEqual(f.task.assignment!.workspace,f.task.workspace)
  assert.equal((await f.execution.poll(f.task,'reviewer')).state,'waiting')
  await f.writeReceipt()
  f.state.agent = 'working'
  assert.equal((await f.execution.poll(f.task,'reviewer')).state,'waiting')
  f.state.agent = 'waiting'
  assert.equal((await f.execution.poll(f.task,'reviewer')).state,'done')
  await writeFile(join(f.workspaces[1].path,'untracked'),'local changes')
  await assert.rejects(() => f.execution.poll(f.task,'reviewer'),/uncommitted/)
}))
test('refuses reuse of the writer workspace for independent review', () => localReview(async f => {
  f.state.sameWorkspace = true
  await assert.rejects(f.launch,/reused/)
}))
test('checkpoints the nonce before provisioning and recovers exactly one verified review worktree before launch', () => localReview(async f => {
  Object.assign(f.config,{branchPrefix:'story/'})
  f.task.branch='story/1-example-local'
  let intent:PipelineTask['reviewIntent']
  await assert.rejects(() => f.execution.launch(f.config,f.task,'review',async () => {
    intent = structuredClone(f.task.reviewIntent)
    if (intent?.workspace) throw new Error('restart after create')
    assert.equal(f.workspaces.length,1)
    assert.equal(intent?.head,f.task.head)
  }),/restart after create/)
  assert.equal(intent?.workspace,'r')
  assert.equal(f.workspaces[1].branch,'user/autopilot-1-local-review-'+intent?.id)
  assert.equal(f.prompts.length,0)
  f.task.reviewIntent = intent
  f.state.foreign = true
  await assert.rejects(() => f.execution.recoverReview!(f.config,f.task),/unrecognized/)
  f.state.foreign = false
  const original = f.task.head
  f.task.head = 'f'.repeat(40)
  await assert.rejects(() => f.execution.recoverReview!(f.config,f.task),/uncertain/)
  f.task.head = original
  await f.execution.recoverReview!(f.config,f.task)
  await f.launch()
  assert.equal(f.workspaces.length,2)
  assert.equal(f.prompts.length,1)
  assert.equal(f.task.reviewIntent?.launching,true)
  await assert.rejects(() => f.execution.recoverReview!(f.config,f.task),/uncertain/)
}))
test('launch passes a short pointer to the full assignment in worktree metadata', () => localReview(async f => {
  f.task.title = 'Example\r\nsecond'
  f.task.body = 'example\ncontrol\u001b\u2028end'
  f.task.reason = 'review\r\nfindings'
  await f.execution.launch(f.config,f.task,'implement')
  await f.execution.launch(f.config,f.task,'remediate')
  await f.launch()
  assert.equal(f.prompts.length,3)
  for (const prompt of f.prompts) {
    assert.ok(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(prompt))
    const name = /autopilot-[a-f0-9-]{36}\.txt/.exec(prompt)![0]
    assert.ok(prompt.length < 160)
    const workspace = f.workspaces[prompt === f.prompts[2] ? 1 : 0]
    const instructions = await readFile(join(git(workspace.path,'rev-parse','--absolute-git-dir'),name),'utf8')
    assert.match(instructions,/completion receipt/)
    assert.match(instructions,/completed=true/)
    assert.match(instructions,/\.effort\.json/)
    assert.match(instructions,/remainingUnits/)
  }
}))
test('samples the live author estimate privately and leaves completion gated by a separate receipt', () => localReview(async f => {
  const read = () => f.execution.readEffort!(f.config,f.task)
  await f.execution.launch(f.config,f.task,'implement')
  const a = f.task.assignment!
  const dir = git(f.workspaces[0].path,'rev-parse','--absolute-git-dir')
  const file = join(dir,'autopilot-' + a.id + '.effort.json')
  const report = {version:1, assignment:a.id, completedUnits:3, remainingUnits:2}
  assert.equal(await read(),undefined)
  await writeFile(file,JSON.stringify(report))
  const estimate = await read()
  assert.equal(estimate?.percentRemaining,40)
  assert.ok(estimate!.observedAt >= a.startedAt! - 1000)
  assert.equal(await f.execution.readEffort!({...f.config,projectId:'other'},f.task),undefined)
  await writeFile(file,'\uFEFF' + JSON.stringify({...report,remainingUnits:0}))
  assert.equal((await read())?.percentRemaining,0)
  assert.equal((await f.execution.poll(f.task,'author')).state,'waiting')
  await writeFile(file,'{')
  assert.equal(await read(),undefined)
  await writeFile(file,' '.repeat(1024) + JSON.stringify(report))
  assert.equal(await read(),undefined)
  await writeFile(file,JSON.stringify(report))
  await utimes(file,new Date(),new Date(a.startedAt! - 5000))
  assert.equal(await read(),undefined)
  await utimes(file,new Date(),new Date(Date.now()+60000))
  assert.equal(await read(),undefined)
  await writeFile(file,JSON.stringify(report))
  await link(file,join(dir,'other-file'))
  assert.equal(await read(),undefined)
  await f.execution.launch(f.config,f.task,'remediate')
  assert.notEqual(f.task.assignment!.id,a.id)
  assert.equal(await read(),undefined)
}))
test('reads reviewer estimates only from its independently bound exact-head worktree', () => localReview(async f => {
  await f.launch()
  const a = f.task.assignment!
  const write = async (index:number) => writeFile(join(git(f.workspaces[index].path,'rev-parse','--absolute-git-dir'),
    'autopilot-' + a.id + '.effort.json'),JSON.stringify({version:1, assignment:a.id, completedUnits:1, remainingUnits:3}))
  const read = () => f.execution.readEffort!(f.config,f.task)
  await write(0)
  assert.equal(await read(),undefined)
  await write(1)
  assert.equal((await read())?.percentRemaining,75)
  f.task.head = 'b'.repeat(40)
  assert.equal(await read(),undefined)
}))
test('waiting author requires a completed matching receipt and committed descendant before publication', () => localReview(async f => {
  await f.execution.launch(f.config,f.task,'implement')
  assert.equal((await f.execution.poll(f.task,'author')).state,'waiting')
  const path = f.workspaces[0].path
  git(path,'-c','user.email=test@example.test','-c','user.name=Test','-c','commit.gpgSign=false','commit','-q','--allow-empty','-m','Implement')
  const head = git(path,'rev-parse','HEAD')
  const file = join(git(path,'rev-parse','--absolute-git-dir'),'autopilot-' + f.task.assignment!.id + '.json')
  await writeFile(file,JSON.stringify({role:'author',assignment:f.task.assignment!.id,completed:true,head,detail:'Tests passed'}))
  assert.equal((await f.execution.poll(f.task,'author')).head,head)
  f.task.authoredHead = f.task.baseSha
  await assert.rejects(() => f.execution.publish!(f.config,f.task),/differs from the completed implementation/)
}))
test('provisions a flat author worktree for a story ref and records the branch Orca actually created',()=>localReview(async f=>{
  const project=f.workspaces[0].path
  git(project,'remote','set-url','origin','git@github.com:owner/repo.git')
  // Serve ls-remote and fetch from this disposable local repository.
  git(project,'config','ssh.variant','ssh')
  git(project,'config','core.sshCommand','git upload-pack . #')
  const host={call(method:string,args:Record<string,string>) {
    if (method==='project.list') return {projects:[{id:'p',hostId:'local',kind:'git',path:project}]}
    if (method==='workspace.create') assert.equal(args.name,'autopilot-2-local')
    return f.host.call(method,args)
  }}
  const config={...f.config,branchPrefix:'story/' as const}
  const task={...f.task,number:2,branch:'story/2-example-local'}
  const execution=createExecution({...f.orca,host} as unknown as OrcaWorkerApi)
  const created=await execution.create(config,task)
  assert.deepEqual(created,{workspace:'r',branch:task.branch,localBranch:'user/autopilot-2-local',baseSha:f.task.head})
}))
for (const prefix of [undefined,'story/'] as const) test('publishes the exact claimed ref in a local bare repository with '+(prefix ?? 'default naming'), () => localReview(async f => {
  const config={...f.config,branchPrefix:prefix}
  if (prefix) f.task.branch='story/1-example-local'
  const path = f.workspaces[0].path
  const target = join(path,'..','remote.git')
  git(path,'init','-q','--bare',target)
  git(path,'config','protocol.https.allow','never')
  git(path,'config','protocol.file.allow','always')
  f.task.baseSha = git(path,'rev-parse','HEAD')
  await writeFile(join(path,'feature.txt'),'feature')
  git(path,'add','feature.txt')
  git(path,'-c','user.email=test@example.test','-c','user.name=Test','-c','commit.gpgSign=false','commit','-q','-m','Implement')
  f.task.authoredHead = git(path,'rev-parse','HEAD')
  const hooks = join(target,'fixture-hooks')
  await mkdir(hooks)
  await writeFile(join(hooks,'pre-push'),'#!/bin/sh\nexit 17\n',{mode:0o755})
  git(path,'config','core.hooksPath',hooks)
  const isolated = createExecution(f.orca,undefined,async (cwd,destination,spec) => {
    assert.equal(destination,'origin')
    return pushCommit(cwd,target,spec)
  })
  await assert.rejects(() => isolated.publish!(config,f.task,async () => {throw new Error('Claim expired')}),/Claim expired/)
  assert.equal(git(target,'for-each-ref','--format=%(refname)','refs/heads'),'')
  assert.equal(await isolated.publish!(config,f.task),f.task.authoredHead)
  assert.equal(git(target,'for-each-ref','--format=%(refname)','refs/heads'),'refs/heads/' + f.task.branch)
  assert.equal(git(target,'rev-parse','refs/heads/'+f.task.branch),f.task.authoredHead)
  if (prefix) await assert.rejects(isolated.publish!(config,{...f.task,localBranch:undefined}),/Missing recorded local worktree branch/)
  git(path,'config','url.https://example.test/unrelated.git.pushInsteadOf','https://github.com/owner/repo.git')
  await assert.rejects(() => isolated.publish!(config,f.task),/rewrites the push destination/)
}))
test('a working author outlives startup grace while an idle author without a receipt blocks', () => localReview(async f => {
  await f.execution.launch(f.config,f.task,'implement')
  f.task.assignment!.startedAt = Date.now() - 91_000
  f.state.agent = 'working'
  assert.equal((await f.execution.poll(f.task,'author')).state,'waiting')
  f.state.agent = 'waiting'
  await assert.rejects(() => f.execution.poll(f.task,'author'),/Inspect existing session writer/)
  assert.equal(f.prompts.length,1)
  assert.deepEqual(f.removed,[])
}))
test('stop covers a journaled launch before the host reports an agent', () => localReview(async f => {
  await f.launch()
  const foreign = {terminalId:'unrelated',state:'working'}
  assert.deepEqual(stopTargets(f.task,'r',[foreign]),['reader'])
  assert.deepEqual(stopTargets(f.task,'w',[foreign]),[])
  assert.deepEqual(stopTargets(f.task,'r',[foreign,{terminalId:'reader',state:'done'}]),[])
  assert.deepEqual(stopTargets(f.task,'r',[foreign,{terminalId:'reader',state:'working'}]),['reader'])
  f.task.nativeLaunches![0].closed = true
  assert.deepEqual(stopTargets(f.task,'r',[foreign]),[])
  delete f.task.nativeLaunches![0].closed
  f.task.completedTerminals = [{id:'reader',stateStartedAt:42}]
  assert.deepEqual(stopTargets(f.task,'r',[foreign]),[])
}))
test('stop filters legacy terminal IDs by their recorded author or review workspace', () => {
  const t:PipelineTask={number:1,title:'Task',dependsOn:[],phase:'reviewing',attempts:0,activity:[],
    workspace:'w',terminals:['writer','reader'],reviewWorkspaces:[{workspace:'r',terminal:'reader',branch:'review',head:oid}]}
  const agents=t.terminals.map(terminalId=>({terminalId,state:'working'}))
  assert.deepEqual(stopTargets(t,'w',agents),['writer'])
  assert.deepEqual(stopTargets(t,'r',agents),['reader'])
})
test('idle reviewer without a receipt requires inspection and resumes polling the same session', () => localReview(async f => {
  await f.launch()
  f.task.assignment!.startedAt = Date.now() - 91_000
  await assert.rejects(() => f.execution.poll(f.task,'reviewer'),/Inspect existing session reader/)
  await f.writeReceipt()
  assert.equal((await f.execution.poll(f.task,'reviewer')).state,'done')
  assert.equal(f.prompts.length,1)
}))
test('expires a persisted assignment without rerunning or terminating its agent', () => localReview(async f => {
  await f.launch()
  f.task.assignment!.deadline = 1
  assert.equal((await f.execution.poll(f.task,'reviewer')).state,'failed')
  assert.deepEqual(f.removed,[])
}))

for (const scenario of ['removed secret','removed outside scope','final outside scope','merge','submodule'] as const) {
  test('blocks publication of history containing ' + scenario, () => localReview(async f => {
    const path = f.workspaces[0].path
    const commit = (subject: string) => git(path,'-c','user.email=test@example.test','-c','user.name=Test',
      '-c','commit.gpgSign=false','commit','-q','--allow-empty','-m',subject)
    f.task.baseSha = git(path,'rev-parse','HEAD')
    if (scenario === 'removed secret') {
      await writeFile(join(path,'.env'),'private fixture')
      git(path,'add','.env')
      commit('Intermediate commit')
      git(path,'rm','-q','.env')
    } else if (scenario === 'removed outside scope' || scenario === 'final outside scope') {
      f.task.body = 'Allowed paths: ' + (scenario === 'removed outside scope' ? 'feature.txt' : 'other.txt')
      await writeFile(join(path,'other.txt'),'ordinary intermediate file')
      git(path,'add','other.txt')
      commit('Intermediate change')
      git(path,'rm','-q','other.txt')
    } else if (scenario === 'submodule') {
      git(path,'update-index','--add','--cacheinfo','160000,' + f.task.baseSha + ',vendor')
      commit('Add gitlink')
      git(path,'update-index','--force-remove','vendor')
    } else {
      git(path,'switch','-q','-c','side')
      commit('Side branch')
      git(path,'switch','-q',f.task.localBranch!)
      git(path,'-c','user.email=test@example.test','-c','user.name=Test','-c','commit.gpgSign=false','merge','--no-ff','side','-m','Merge')
    }
    await writeFile(join(path,'feature.txt'),'ordinary final diff')
    git(path,'add','feature.txt')
    commit('Final implementation')
    f.task.authoredHead = git(path,'rev-parse','HEAD')
    const execution = createExecution(f.orca,undefined,async () => {throw new Error('Unexpected push')})
    await assert.rejects(() => execution.publish!(f.config,f.task),/scope and security|linear commit history|submodule|outside the issue allowed paths/)
  }))
}
test('setup pane refusals identify the failed guard and omit terminal content', () => {
  const pane = {handle:'term_7ca6e929-f3ed-48c9-9220-8ed841004ccc', title:'Terminal 1', orphaned:false,
    incarnationId:'one',lastOutputAt:12}
  const baseline = [{id:pane.handle,incarnation:'one',outputAt:12}]
  verifySetupPane(pane,baseline)
  assert.throws(() => verifySetupPane(pane), /absent from the recorded setup panes/)
  assert.throws(() => verifySetupPane({...pane,incarnationId:'two'},baseline), /incarnation changed/)
  assert.throws(() => verifySetupPane({...pane,lastOutputAt:13},baseline), /last output timestamp changed/)
  assert.throws(() => verifySetupPane({...pane,orphaned:true},baseline), /pane as orphaned/)
  assert.throws(() => verifySetupPane({...pane,handle:'private-handle',title:'private-title'},baseline),
    new Error('Preserve or close unverified pane before retrying cleanup (the pane does not have the default setup title)'))
  assert.throws(() => verifySetupPane({...pane,agentIdentity:'private-agent'},baseline),
    new Error('Preserve or close unverified pane ' + pane.handle + ' before retrying cleanup (an agent is attached)'))
})
test('cleanup verifies both worktrees before removal and preserves unrelated panes and later waiting turns', () => localReview(async f => {
  await f.launch()
  await f.writeReceipt()
  await f.execution.poll(f.task,'reviewer')
  f.task.completedTerminals!.push({id:'writer',stateStartedAt:1})
  f.state.foreign = true
  await assert.rejects(() => f.execution.cleanup(f.config,f.task),/unrelated terminals/)
  f.state.foreign = false
  f.state.reviewerStartedAt++
  await assert.rejects(() => f.execution.cleanup(f.config,f.task),/active or unrelated agent/)
  assert.deepEqual(f.removed,[])
  f.state.reviewerStartedAt--
  await f.execution.cleanup(f.config,f.task)
  assert.deepEqual(f.removed,['r','w'])
  assert.ok(f.task.cleanupJournal?.r.confirmed)
  assert.ok(f.task.cleanupJournal?.w.confirmed)
  await f.execution.cleanup(f.config,f.task)
  assert.deepEqual(f.removed,['r','w'])
}))

test('owned cleanup keeps a paused Git operation even with a clean working directory', () => localReview(async f => {
  await f.launch()
  f.state.agent='done'
  const gitDir=git(f.workspaces[0].path,'rev-parse','--absolute-git-dir')
  await writeFile(join(gitDir,'BISECT_START'),'main\n')
  await assert.rejects(f.execution.cleanup(f.config,f.task),/unfinished Git operation/)
  assert.deepEqual(f.removed,[])
}))

test('a replacement native instance between preflight and removal preserves both checkouts', () => localReview(async f => {
  await f.launch()
  f.state.agent='done'
  await assert.rejects(f.execution.cleanup(f.config,f.task,undefined,async()=>{ f.state.replaced=true }),/instance changed/)
  assert.deepEqual(f.removed,[])
  assert.equal(f.task.cleanupJournal?.r.instance,'r')
}))

test('recovers a removed reviewer from a durable intent after an interrupted checkpoint', () => localReview(async f => {
  await f.launch()
  await f.writeReceipt()
  await f.execution.poll(f.task,'reviewer')
  f.task.completedTerminals!.push({id:'writer',stateStartedAt:1})
  let durable: PipelineTask['cleanupJournal']
  await assert.rejects(() => f.execution.cleanup(f.config,f.task,async () => {
    if (f.removed.length) throw new Error('lost checkpoint')
    durable = structuredClone(f.task.cleanupJournal)
  }),/lost checkpoint/)
  assert.deepEqual(f.removed,['r'])
  f.task.cleanupJournal = durable
  await f.execution.cleanup(f.config,f.task)
  assert.deepEqual(f.removed,['r','w'])
}))
test('loss of ownership between removals preserves the remaining checkout', () => localReview(async f => {
  await f.launch()
  f.state.agent='done'
  await assert.rejects(() => f.execution.cleanup(f.config,f.task,undefined,async () => {
    if (f.removed.length) throw new Error('Claim generation changed')
  }),/Claim generation changed/)
  assert.deepEqual(f.removed,['r'])
  assert.equal(f.task.cleanupJournal?.r.confirmed,true)
  assert.equal(f.task.cleanupJournal?.w.confirmed,false)
}))
