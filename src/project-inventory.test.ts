import { assert, test } from 'orca/testing'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { JsonValue } from 'orca/worker'
import { projectPresenceInventory, readProjectInventory, readWorkspaceProject } from './project-inventory'

function mock(call: (method: string, input?: {workspaceId: string}) => Promise<unknown>) {
  return {host: {call}} as unknown as OrcaWorkerApi
}
const projects = Array.from({length: 75}, (_, i) => ({
  id: 'p' + i, name: 'Studio', kind: i % 2 ? 'folder' : 'git', hostId: i % 3 ? 'ssh:private' : 'local',
  hidden: i === 74, path: '/private/project'
}))
const workspaces = Array.from({length: 76}, (_, i) => ({
  id: 'w' + i, projectId: 'p' + Math.min(i,74), project: 'Studio', path: '/private/worktree'
}))

test('failed agent lookups preserve bounded workspace labels without paths or conflicting owners',async()=>{
  const rows=['fix/sidebar','fix/sidebar','next','three','four','five'].map((branch,i)=>({
    id:'w'+i,projectId:'p0',kind:'worktree',branch:'refs/heads/'+branch,hostId:'local',path:'/private/path'}))
  const inventory=await readProjectInventory(mock(async method=>{
    if (method==='project.list') return {projects:projects.slice(0,2),truncated:false}
    if (method==='workspace.list') return {truncated:false,workspaces:[
      {...rows[0],id:'collision',branch:'private'}, {...rows[0],id:'collision',projectId:'p1'},
      {...rows[0],id:'other',hostId:'ssh:elsewhere',branch:'wrong-host'}, ...rows]}
    throw new Error('selector_not_found')
  }))
  assert.deepEqual(inventory.projects[0].workspaceLabels,['fix/sidebar','next','three','four'])
  assert.equal(inventory.projects[0].working,null)
  assert.equal(inventory.projects[1].workspaceLabels,undefined)
  assert.ok(!JSON.stringify(inventory).includes('/private/path'))
})

test('local working agents are counted before the session cap and exclude a paired workspace and duplicate terminal',async()=>{
  const inventory=await readProjectInventory(mock(async(method,input)=>{
    if (method==='project.list') return {projects:[projects[0]],truncated:false}
    if (method==='workspace.list') return {truncated:false,workspaces:['a','b','paired'].map(id=>({
      id,projectId:'p0',kind:'worktree',branch:'feature',hostId:id==='paired'?'ssh:remote':'local'}))}
    const sessions=input?.workspaceId==='a' ? Array.from({length:170},(_,i)=>'terminal-'+i) : ['terminal-10','additional']
    return {agents:[...sessions.map(terminalId=>({terminalId,state:'working',agent:'codex'})),{state:'waiting'}]}
  }))
  assert.equal(inventory.projects[0].localWorking,171)
  assert.equal(inventory.nativeSessions?.length,160)
  assert.equal(inventory.nativeSessionsPartial,true)
})

test('focused workspace resolves its native project ID independently of labels and host',async()=>{
  let focus:string|null='legacy focused id'
  const calls:string[]=[]
  const host=mock(async method=>{
    calls.push(method)
    if (method==='workspace.readContext') return focus && {workspaceId:focus}
    if (method==='project.list') return {projects:[{id:'remote'},{id:'local'}],truncated:false}
    return {workspaces:[{id:focus,projectId:'remote',project:'Studio'},{id:'other',projectId:'local',project:'Studio'},
      {id:'standalone',projectId:null},{id:'duplicate',projectId:'x'},{id:'duplicate',projectId:'y'}]}
  })
  assert.equal(await readWorkspaceProject(host,'other'),'local')
  assert.deepEqual(calls,['workspace.list','project.list'])
  assert.equal(await readWorkspaceProject(host),'remote')
  for (const id of ['standalone','duplicate','removed']) assert.equal(await readWorkspaceProject(host,id),null)
  focus=null
  assert.equal(await readWorkspaceProject(host),null)
})

test('a repeated workspace ID only resolves focus and activity for an unambiguous project',async()=>{
  const first={...projects[0],id:'first'}, second={...first,id:'second'}, other={...first,id:'other'}
  const workspace={...workspaces[0],id:'same',projectId:first.id,kind:'worktree',hostId:'local'}
  let owner=first.id
  const reads:string[]=[]
  const host=mock(async (method,input)=>{
    if (method==='project.list') return {projects:[first,second,other],truncated:false}
    if (method==='workspace.list') return {workspaces:[workspace,{...workspace,projectId:owner},{...workspace,id:'unique',projectId:other.id}],truncated:false}
    reads.push(input!.workspaceId)
    return {agents:[{state:'working',agent:'codex',sessionId:'agent'}]}
  })
  assert.equal(await readWorkspaceProject(host,'same'),first.id)
  owner=second.id
  assert.equal(await readWorkspaceProject(host,'same'),null)
  const inventory=await readProjectInventory(host)
  assert.deepEqual(reads,['unique'])
  assert.deepEqual(inventory.projects.map(p=>[p.workspaces,p.working,p.partial]),[[null,null,true],[null,null,true],[1,1,false]])
  assert.equal(inventory.directoryPartial,false)
  assert.equal(inventory.nativeSessionsPartial,true)
  assert.deepEqual(inventory.nativeSessions?.map(s=>s.projectId),[other.id])
  assert.equal(projectPresenceInventory(inventory,first.id).complete,false)
  assert.equal(projectPresenceInventory(inventory,second.id).complete,false)
  assert.equal(projectPresenceInventory(inventory,other.id).complete,true)
})

test('a focused workspace missing from a truncated list is retried',async()=>{
  let truncated=true
  const host=mock(async method=>method==='project.list' ? {projects:[{id:'studio'}],truncated:false} :
    {truncated,workspaces:truncated ? [] : [{id:'active',projectId:'studio'}]})
  await assert.rejects(()=>readWorkspaceProject(host,'active'),/incomplete/)
  truncated=false
  assert.equal(await readWorkspaceProject(host,'active'),'studio')
  assert.equal(await readWorkspaceProject(host,'removed'),null)
})

test('native checkout labels use the registered host name and keep private IDs out of the picker',async()=>{
  const rows=['local','ssh:office','runtime:office','runtime:unresolved-owner'].map((hostId,i)=>({...projects[0],id:'project-'+i,hostId}))
  const host=mock(async method=>method==='project.list' ? {projects:rows,truncated:false} : {workspaces:[],truncated:false})
  const names=new Map([['local','Laptop'],['ssh:office','Design server'],['runtime:office','Build server'],['runtime:unresolved-owner','Ambiguous']])
  const view=await readProjectInventory(host,async()=>names)
  assert.equal(view.localStation?.name,'Laptop')
  assert.deepEqual(view.projects.map(p=>p.pickerServer),[undefined,'Design server','Build server',undefined])
})

test('identical paths on unresolved native hosts preserve separate registrations',async()=>{
  const row={...projects[0],hostId:'runtime:unresolved-owner'}
  const host=mock(async method=>method==='project.list' ?
    {projects:[row,row,{...row,id:'next'}],truncated:false} : {workspaces:[],truncated:false})
  const view=await readProjectInventory(host)
  assert.equal(new Set(view.projects.map(p=>p.id)).size,3)
  assert.equal(view.projects.filter(p=>p.readOnly).length,2)
  assert.ok(view.projects.every(p=>!p.pickerAliasOf))
})

test('counts all native agents by exact project across folders, hosts and hidden projects', async () => {
  let active = 0
  let peak = 0
  const ids: string[] = []
  const host = mock(async (method, input) => {
    if (method === 'project.list') return {projects, truncated: false}
    if (method === 'workspace.list') return {workspaces, truncated: false}
    assert.equal(method, 'agents.list')
    ids.push(input!.workspaceId)
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    const states = [...Array(40).fill('working'), 'blocked', 'waiting', 'done']
    return {agents: states.map(state => ({state, title: 'C:/private/terminal', task: null}))}
  })
  const inventory = await readProjectInventory(host)
  assert.equal(inventory.partial, false)
  assert.equal(inventory.nativeSessions?.length, 160)
  assert.equal(inventory.nativeSessionsPartial, true)
  assert.equal(inventory.projects.length, 75)
  assert.equal(new Set(ids).size, 76)
  assert.ok(peak > 1 && peak <= 8)
  assert.deepEqual(inventory.projects[74], {id:'p74', name:'Studio', kind:'git', local:false, hidden:true, pickerAliasOf:'p10',
    workspaces:2, working:80, waiting:4, partial:false})
  assert.equal(inventory.projects[1].kind, 'folder')
  assert.equal(inventory.projects[0].local, true)
  assert.ok(!JSON.stringify(inventory).includes('private'))
})

test('folder hints distinguish checkouts and collapse only registrations for the same known host, kind and directory',async()=>{
  const base={name:'Atlas',kind:'git',hostId:'ssh:studio'}
  const entries=[
    {...base,id:'a',path:'/private/team/work/atlas'},
    {...base,id:'b',name:'atlas',path:'/private//team/work/./atlas/'},
    {...base,id:'c',path:'/private/customer/work/atlas'},
    {...base,id:'d',path:'/private/team/work/Atlas'},
    {...base,id:'e',path:'/private/team/work/atlas',hostId:null},
    {...base,id:'f',path:'/private/team/work/atlas',kind:'folder'},
    {...base,id:'g',path:''},
  ]
  const host=mock(async method=>method==='project.list' ? {projects:entries} : {workspaces:[]})
  const {projects:rows}=await readProjectInventory(host)
  assert.deepEqual(rows.map(p=>p.pickerAliasOf),[undefined,'a',undefined,undefined,undefined,undefined,undefined])
  assert.equal(rows[0].folderLabel,'team/work/atlas')
  assert.equal(rows[2].folderLabel,'customer/work/atlas')
  assert.ok(!JSON.stringify(rows).includes('/private'))
})

test('two local registrations of the same directory through a link retain both native identities',async()=>{
  const root=await mkdtemp(join(tmpdir(),'orca-picker-'))
  try {
    const atlas=join(root,'Atlas'),link=join(root,'shortcut')
    await mkdir(atlas)
    await symlink(atlas,link,process.platform==='win32' ? 'junction' : 'dir')
    const rows=[{id:'one',name:'Atlas',path:atlas,kind:'git',hostId:'local'},
      {id:'two',name:'atlas',path:link,kind:'git',hostId:'local'}]
    const inventory=await readProjectInventory(mock(async method=>method==='project.list' ? {projects:rows} : {workspaces:[]}))
    assert.deepEqual(inventory.projects.map(p=>[p.id,p.pickerAliasOf]),[['one',undefined],['two','one']])
    assert.ok(!JSON.stringify(inventory).includes(root))
  } finally {await rm(root,{recursive:true,force:true})}
})

test('one failed workspace makes only its project agent counts unknown', async () => {
  const result = await readProjectInventory(mock(async (method, input) => {
    if (method === 'project.list') return {projects, truncated:true}
    if (method === 'workspace.list') return {workspaces:workspaces.slice(73), truncated:false}
    if (input!.workspaceId === 'w74') throw new Error('Workspace disappeared')
    return {agents:[{state:'working'}]}
  }))
  assert.equal(result.partial, true)
  assert.equal(result.directoryPartial,true)
  assert.equal(result.projects.length,75)
  assert.deepEqual(result.projects.slice(73).map(p=>[p.workspaces,p.working,p.waiting,p.partial]),
    [[1,1,0,false],[2,null,null,true]])
  assert.equal(result.projects[0].workspaces,0)
})

test('workspace failure or truncation preserves projects and reports unknown totals', async () => {
  for (const fails of [false,true]) {
    const result = await readProjectInventory(mock(async method => {
      if (method === 'project.list') return {projects, truncated:false}
      if (method === 'agents.list') return {agents:[{state:'working',agent:'codex'}]}
      assert.equal(method,'workspace.list')
      if (fails) throw new Error('Unavailable')
      return {workspaces, truncated:true}
    }))
    assert.equal(result.partial,true)
    assert.equal(result.directoryPartial,false)
    assert.equal(result.nativeSessions?.length, fails ? 0 : 76)
    assert.equal(result.nativeSessionsPartial,true)
    assert.equal(result.projects.length,75)
    assert.ok(result.projects.every(p=>p.partial && p.workspaces === null && p.working === null && p.waiting === null))
  }
})

test('incomplete agent and project inventories are distinguishable from empty ones', async () => {
  const missing = await readProjectInventory(mock(async () => {throw new Error('Unavailable')}))
  assert.deepEqual(missing,{projects:[], partial:true, directoryPartial:true, nativeSessions:[], nativeSessionsPartial:true})
  const truncated = await readProjectInventory(mock(async method => {
    if (method === 'project.list') return {projects, truncated:false}
    if (method === 'workspace.list') return {workspaces:[workspaces[0]], truncated:false}
    return {agents:[], truncated:true}
  }))
  assert.equal(truncated.projects[0].working,null)
  assert.equal(truncated.projects[0].workspaces,1)
  assert.equal(truncated.partial,true)
  assert.equal(truncated.directoryPartial,false)
})

test('standalone folder workspaces do not make an otherwise complete inventory partial', async () => {
  const standalone = {id:'folder:group',kind:'folder',projectId:null,project:null,hostId:'ssh:remote'}
  const mapped = {id:'worktree:folder-project',kind:'folder',projectId:'p1',project:'Studio'}
  const lookup = async (extra: object[]) => readProjectInventory(mock(async (method,input) => {
    if (method === 'project.list') return {projects, truncated:false}
    if (method === 'workspace.list') return {workspaces:[standalone,mapped,...extra],truncated:false}
    assert.equal(input?.workspaceId,mapped.id)
    return {agents:[{state:'working'}]}
  }))
  const result = await lookup([])
  assert.equal(result.partial,false)
  assert.equal(result.projects[1].workspaces,1)
  assert.equal(result.projects[1].working,1)
  const ambiguous = [
    {...standalone,kind:'worktree'},
    {...standalone,id:'worktree:orphaned-folder-project'},
    {...standalone,project:'Studio'},
    {...standalone,projectId:'unknown'},
    {...standalone,projectId:undefined}
  ]
  for (const row of ambiguous) {
    const inventory = await lookup([row])
    assert.equal(inventory.partial,true)
    assert.equal(inventory.directoryPartial,row.projectId === 'unknown')
  }
})


test('native session rows expose only display metadata and deduplicate workspace listings and terminal IDs', async () => {
  const workspace = {...workspaces[0], name:'Feature', kind:'worktree', branch:'refs/heads/team/issue-16',hostId:'local'}
  const agent = {terminalId:'t', agent:'codex', state:'working', sessionId:'private', title:'private', task:{title:'Build\u0001v2 token=private'}}
  const inventory = await readProjectInventory(mock(async method => {
    if (method === 'project.list') return {projects, truncated:false}
    if (method === 'workspace.list') return {workspaces:[workspace, workspace], truncated:false}
    return {agents:[agent, agent]}
  }))
  const [{agentKey,...session}]=inventory.nativeSessions!
  assert.match(agentKey!,/^[a-f0-9]{32}$/)
  assert.deepEqual(session, {workspaceId:'w0', workspaceName:'Feature', projectId:'p0',
    branch:'team/issue-16', title:'Build v2 [redacted]', dispatchedTask:true, local:true, provider:'codex', state:'working', terminalId:'t'})
  assert.equal(inventory.nativeSessionsPartial,false)
  assert.equal(inventory.projects[0].working,1)
  assert.equal(inventory.projects[0].workspaces,1)
})

test('agent keys follow a native session across terminal moves and distinguish same-workspace agents', async () => {
  const workspace = {...workspaces[0],kind:'worktree',branch:'feature',hostId:'local'}
  const agent=(sessionId:string|null,terminalId:string|null,title:string)=>({agent:'codex',state:'working',sessionId,terminalId,title})
  let agents=[agent('native-a','first','A'),agent('native-b','first','B'),agent(null,'fallback','C'),
    agent(null,null,'D'),agent(null,null,'E')]
  const api=mock(async method=>{
    if (method==='project.list') return {projects:[projects[0]],truncated:false}
    if (method==='workspace.list') return {workspaces:[workspace],truncated:false}
    return {agents}
  })
  const index=async()=>new Map((await readProjectInventory(api)).nativeSessions!.map(row=>[row.title,row.agentKey]))
  const before=await index()
  assert.equal(before.size,5)
  assert.equal(new Set(before.values()).size,5)
  assert.ok([...before.values()].every(key=>!!key && /^[a-f0-9]{32}$/.test(key)))
  agents=[{...agents[1],terminalId:'second'},{...agents[0],terminalId:null},{...agents[2],title:'New title'},...agents.slice(3)]
  const after=await index()
  assert.equal(after.get('A'),before.get('A'))
  assert.equal(after.get('B'),before.get('B'))
  assert.equal(after.get('New title'),before.get('C'))
  assert.equal(after.get('D'),before.get('D'))
  assert.equal(after.get('E'),before.get('E'))
})

test('repeated strong identities across workspaces occupy one reporting slot and flag conflicting branches',async()=>{
  let secondBranch='feature'
  const api=mock(async (method,input)=>{
    if (method==='project.list') return {projects:[projects[0]],truncated:false}
    if (method==='workspace.list') return {truncated:false,workspaces:['a','b'].map(id=>({
      id,projectId:'p0',kind:'worktree',hostId:'local',branch:id==='b' ? secondBranch : 'feature'
    }))}
    return {agents:[{agent:'codex',state:'working',sessionId:'shared-session',terminalId:input?.workspaceId},
      {agent:'codex',state:'working',terminalId:'shared-terminal'}]}
  })
  const duplicate=await readProjectInventory(api)
  assert.equal(duplicate.projects[0].localWorking,2)
  assert.equal(new Set(duplicate.nativeSessions?.map(row=>row.agentKey)).size,2)
  assert.equal(projectPresenceInventory(duplicate,'p0').sessions.length,2)
  assert.equal(projectPresenceInventory(duplicate,'p0').complete,true)
  secondBranch='ambiguous'
  const ambiguous=await readProjectInventory(api)
  assert.equal(projectPresenceInventory(ambiguous,'p0').sessions.length,2)
  assert.equal(projectPresenceInventory(ambiguous,'p0').complete,false)
})

test('overlapping inventory reads share one scan and restarted inventory forecasts only unambiguous working sessions', async () => {
  let listings = 0
  let saved: JsonValue = null
  const storage = {get: async () => saved, set: async (_key: string, value: JsonValue) => { saved = value }}
  const agent = (id: string, state: string, stateStartedAt: number, terminalId: string | null = 'terminal-' + id) => ({
    terminalId, sessionId: 'private-' + id, agent: 'codex', state, stateStartedAt,
    task: {title: 'Sensitive task label'}
  })
  const ids = ['1', '2', '3']
  const historical = (state: string, at: number) => ids.map(id => agent(id, state, at, null))
  let agents = historical('working', Date.now() - 30_000)
  const api = () => Object.assign(mock(async method => {
    if (method === 'project.list') return {projects: [projects[0]], truncated: false}
    if (method === 'workspace.list') return {workspaces: [{...workspaces[0], kind: 'worktree', hostId: 'local'}], truncated: false}
    listings++
    return {agents}
  }), {storage})
  const host = api()
  const [one, two] = await Promise.all([readProjectInventory(host), readProjectInventory(host)])
  assert.equal(listings, 1)
  assert.deepEqual(one, two)
  assert.ok(one.nativeSessions?.every(row => row.forecastUnavailable === 'insufficient-history'))
  agents = historical('done', Date.now())
  await readProjectInventory(host)
  assert.ok(Array.isArray(saved))
  assert.ok(!JSON.stringify(saved).includes('private') && !JSON.stringify(saved).includes('Sensitive'))
  agents = [agent('4', 'working', Date.now() - 1000), agent('5', 'waiting', Date.now()),
    agent('6', 'blocked', Date.now()), agent('7', 'working', Date.now()), agent('7', 'done', Date.now()),
    {...agent('8', 'working', Date.now()), sessionId: ''}]
  const inventory = await readProjectInventory(api())
  const estimated = inventory.nativeSessions?.filter(session => session.forecast)
  assert.deepEqual(estimated?.map(row => [row.terminalId, row.forecast?.samples]), [['terminal-4', 3]])
})

test('a turn ending during agents.list trains the next forecast', async () => {
  const clock=Date.now
  let now=clock()
  let done=false
  let saved:JsonValue=null
  const start=now-60_000
  const storage={get:async()=>saved,set:async(_key:string,value:JsonValue)=>{saved=value}}
  const api=Object.assign(mock(async method=>{
    if (method==='project.list') return {projects:[projects[0]],truncated:false}
    if (method==='workspace.list') return {workspaces:[{...workspaces[0],kind:'worktree',hostId:'local'}],truncated:false}
    const stateStartedAt=done ? now+1000 : start
    if (done) now+=2000
    return {agents:[{state:done?'done':'working',agent:'codex',sessionId:'during-read',terminalId:null,stateStartedAt}]}
  }),{storage})
  try {
    Date.now=()=>now
    await readProjectInventory(api)
    done=true
    now+=5000
    await readProjectInventory(api)
    const recorded=await storage.get()
    assert.ok(Array.isArray(recorded) && recorded.length===1)
  } finally {Date.now=clock}
})

test('only a sole active session in a complete workspace inherits its verified worktree issue', async () => {
  const workspace = {...workspaces[0], kind: 'worktree', hostId: 'local'}
  const issue = {repository: 'studio/tools', number: 23}
  const links = async () => (row: {id: string}) => row === workspace ? issue : undefined
  const inspect = (states: string[], truncated = false) => readProjectInventory(mock(async method => {
    if (method === 'project.list') return {projects: [projects[0]], truncated: false}
    if (method === 'workspace.list') return {workspaces: [workspace], truncated: false}
    return {agents: states.map((state, i) => ({state, terminalId: 't' + i})), truncated}
  }), undefined, links)
  for (const state of ['working', 'waiting', 'blocked']) {
    const rows = (await inspect(['done', state])).nativeSessions!
    assert.deepEqual(rows.filter(row => row.linkedIssue).map(row => [row.state, row.linkedIssue]), [[state, issue]])
  }
  for (const rows of [await inspect(['working', 'waiting']), await inspect(['working'], true), await inspect(['done'])]) {
    assert.ok(rows.nativeSessions?.every(row => !row.linkedIssue))
  }
})

test('three completed turns in each excluded scope cannot warm an eligible local provider', async () => {
  const localProject = {...projects[0], id: 'local'}
  const localWorkspace = {...workspaces[0], id: 'local-w', projectId: 'local', kind: 'worktree', hostId: 'local'}
  const cases = [
    {project: {hostId: 'runtime:paired'}, workspace: {hostId: 'runtime:paired'}},
    {project: {hostId: 'ssh:remote'}, workspace: {}},
    {project: {}, workspace: {hostId: 'runtime:paired'}},
    {project: {}, workspace: {hostId: null}},
    {project: {hidden: true}, workspace: {}},
    {project: {kind: 'folder'}, workspace: {}},
    {project: {}, workspace: {kind: 'folder'}}
  ]
  for (const excluded of cases) {
    const excludedProject = {...localProject, id: 'excluded', ...excluded.project}
    const excludedWorkspace = {...localWorkspace, id: 'excluded-w', projectId: 'excluded', ...excluded.workspace}
    let state = 'working'
    let started = Date.now() - 60_000
    const localStarted = Date.now() - 1000
    let readKey = ''
    let writes = 0
    const host = Object.assign(mock(async (method, input) => {
      if (method === 'project.list') return {projects: [localProject, excludedProject], truncated: false}
      if (method === 'workspace.list') return {workspaces: [localWorkspace, excludedWorkspace], truncated: false}
      if (input?.workspaceId === excludedWorkspace.id) return {agents: [1, 2, 3].map(i =>
        ({agent: 'codex', state, stateStartedAt: started, sessionId: 'excluded-' + i, terminalId: null}))}
      return {agents: [{agent: 'codex', state: 'working', stateStartedAt: localStarted,
        sessionId: 'local-session', terminalId: null}]}
    }), {storage: {get: async (key: string) => { readKey = key; return null }, set: async () => { writes++ }}})
    const first = await readProjectInventory(host)
    assert.ok(first.nativeSessions?.filter(s => s.projectId === 'excluded').every(s => !s.forecastUnavailable && !s.forecast))
    state = 'done'
    started = Date.now()
    const result = await readProjectInventory(host)
    assert.equal(result.nativeSessions?.filter(s => s.projectId === 'excluded' && s.state === 'done').length, 3)
    const local = result.nativeSessions?.find(s => s.projectId === 'local')
    assert.equal(local?.forecastUnavailable, 'insufficient-history')
    assert.equal(local?.forecast, undefined)
    assert.equal(writes, 0)
    assert.ok(readKey && readKey !== 'native.turn-durations.v1')
  }
})
