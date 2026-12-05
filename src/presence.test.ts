import { assert, test } from 'orca/testing'
import { Buffer } from 'node:buffer'
import { currentNames, maxPresenceBranches, presenceInterval, syncPresence } from './presence'
import { localWorkstationName } from './worker-observability'

const id = '11111111-1111-4111-8111-111111111111'
const head = 'a'.repeat(40)
const repo = {id:'repo-id',nameWithOwner:'team/a',visibility:'PRIVATE',isArchived:false,viewerPermission:'WRITE',defaultBranchRef:{name:'main',target:{oid:head}},ref:{id:'presence-ref',target:{oid:head}}}
const reply = (data: unknown) => JSON.stringify({data})
test('reading a missing presence branch never creates it', async () => {
  let calls = 0
  assert.deepEqual(await syncPresence(async args=>{
    calls++
    assert.ok(args.includes('repo=private-repository-id'))
    return reply({node:{...repo,id:'private-repository-id',ref:null}})
  },'private-repository-id'),[])
  assert.equal(calls,1)
})

test('only the explicit machineName of the unique native local host supplies its name',async()=>{
  const local={kind:'local',id:'local',machineName:'Studio 2',name:'this machine'}
  const paired={kind:'environment',id:'peer',machineName:'Other'}
  const from=(hosts:unknown[])=>localWorkstationName(async()=>JSON.stringify({ok:true,result:{hosts}}))
  assert.equal(await from([paired,local]),'Studio 2')
  for (const rows of [[paired],[local,local],[{...local,machineName:undefined}],...[
    '',' too long ','x'.repeat(65),'C:/Users/private','ghp_private','x\u202ey','x\ny',id
  ].map(machineName=>[{...local,machineName}])]) assert.equal(await from(rows),undefined)
  assert.equal(await localWorkstationName(async()=>{throw new Error('Access denied')}),undefined)
  assert.equal(await localWorkstationName(async()=>'{"ok":false}'),undefined)
})

test('name sharing writes a separately scoped report atomically with its anonymous heartbeat',async()=>{
  const own={id,at:Date.now()-1,assigned:1,name:'Studio 2'}
  const calls:string[][]=[]
  const rows=await syncPresence(async args=>{
    calls.push(args)
    if (calls.length===1) return reply({node:repo})
    if (calls.length===2) return reply({node:{legacy:null,object:null,names:null}})
    return reply({createCommitOnBranch:{commit:{oid:head}}})
  },repo.id,own)
  assert.deepEqual(rows,[own])
  const content=(field:string)=>JSON.parse(Buffer.from(calls[2].find(s=>s.startsWith(field+'='))!.slice(field.length+1),'base64').toString())
  assert.deepEqual(content('content'),[{id,at:own.at,assigned:1}])
  assert.deepEqual(content('names'),{repositoryId:repo.id,reports:[{id,at:own.at,name:own.name}]})
  assert.ok(calls[2].includes('oid='+head))
})

test('only a recent exact installation, repository and sample time can identify a station',async()=>{
  const now=Date.now()
  const row={id,at:now,assigned:0}
  const report={id,at:now,name:'Studio 2'}
  const blob=(value:unknown)=>({__typename:'Blob',byteSize:256,isTruncated:false,text:JSON.stringify(value)})
  async function read(repositoryId:string,reports:unknown[],sample=row) {
    let calls=0
    return syncPresence(async()=>++calls===1 ? reply({node:repo}) :
      reply({node:{legacy:null,object:blob([sample]),names:blob({repositoryId,reports})}}),repo.id)
  }
  assert.deepEqual(await read(repo.id,[report]),[{...row,name:report.name}])
  assert.deepEqual(await read('other',[report]),[row])
  for (const reports of [[report,report],[{...report,id:head}],[{...report,at:now-1}],[{...report,name:'../private'}]])
    assert.deepEqual(await read(repo.id,reports),[row])
  assert.deepEqual(currentNames([{...row,name:'Studio 2'}],now+3*presenceInterval),[row])
  assert.deepEqual(currentNames([{...row,name:'Studio 2'}],now-1),[row])
})

test('read-only, replaced and inaccessible repositories cannot receive samples',async()=>{
  const own={id,at:Date.now(),assigned:0,name:'Studio 2'}
  for (const response of [reply({node:{...repo,viewerPermission:'READ'}}),reply({node:{...repo,id:'other'}}),
    JSON.stringify({errors:[{message:'forbidden'}]})]) {
    let calls=0
    await assert.rejects(syncPresence(async()=>{calls++; return response},repo.id,own))
    assert.equal(calls,1)
  }
})

test('presence writes only a bounded sample and pins the exact head and ref', async () => {
  const own = {id,at:Date.now(),assigned:153}
  const calls: string[][] = []
  const result = await syncPresence(async args=>{
    calls.push(args)
    if (calls.length === 1) return reply({node:repo})
    if (calls.length === 2) return reply({node:{object:null,legacy:null}})
    return reply({createCommitOnBranch:{commit:{oid:head}}})
  },'repo-id',own)
  assert.deepEqual(result,[own])
  assert.ok(calls[1].some(v=>v.startsWith('expr='+head+':')))
  assert.ok(calls[2].includes('oid='+head) && calls[2].includes('ref=presence-ref'))
  const content = calls[2].find(arg=>arg.startsWith('content='))!.slice(8)
  assert.deepEqual(JSON.parse(Buffer.from(content,'base64').toString()),[own])
})

test('reload and concurrent refresh respect the last published time and reject unsafe records', async () => {
  const own = {id,at:Date.now(),assigned:0}
  for (const invalid of [false,true]) {
    let calls = 0
    const run = syncPresence(async ()=>{
      if (++calls===1) return reply({node:repo})
      const row = invalid ? {...own,hostname:'private'} : {...own,at:own.at-presenceInterval+1000}
      return reply({node:{legacy:null,object:{__typename:'Blob',byteSize:130,isTruncated:false,text:JSON.stringify([row])}}})
    },'repo-id',own)
    if (invalid) await assert.rejects(run)
    else assert.equal((await run)[0].at,own.at-presenceInterval+1000)
    assert.equal(calls,2)
  }
})

test('legacy workstation counts remain visible after a team member upgrades',async()=>{
  const at = Date.now()
  const older = {id,at:at-1000,assigned:2,capacity:3}
  const newer = {id,at,assigned:48}
  const blob = (row:unknown) => ({__typename:'Blob',byteSize:128,isTruncated:false,text:JSON.stringify([row])})
  for (const latest of [null,newer]) {
    let calls = 0
    const rows = await syncPresence(async()=> ++calls === 1 ? reply({node:repo}) :
      reply({node:{legacy:blob(older),object:latest && blob(latest)}}),'repo-id')
    assert.deepEqual(rows,[latest ?? {id,at:older.at,assigned:2}])
  }
})

const peerId='22222222-2222-4222-8222-222222222222'
const branches=[{branch:'feature/exact.case',provider:'Codex'}]
const asBlob=(value:unknown)=>({__typename:'Blob',byteSize:Buffer.byteLength(JSON.stringify(value)),isTruncated:false,text:JSON.stringify(value)})

function presenceRepo() {
  const files=new Map<string,unknown>()
  let oid=head
  let commits=0
  let exists=false
  async function gh(args:string[]) {
    const field=(name:string)=>args.find(a=>a.startsWith(name+'='))?.slice(name.length+1)
    const source=field('query')!
    const file=(path:string)=>files.has(path) ? asBlob(files.get(path)) : null
    if (source.includes('viewerPermission')) return reply({viewer:{id:'account'},node:{...repo,ref:exists ? {...repo.ref,target:{oid}} : null}})
    if (source.includes('createRef')) {
      assert.equal(exists,false)
      exists=true
      return reply({createRef:{ref:repo.ref}})
    }
    if (source.includes('createCommitOnBranch')) {
      if (field('oid')!==oid) throw new Error('Expected head mismatch')
      assert.equal(field('ref'),repo.ref.id)
      assert.ok(source.includes('expectedHeadOid:$oid'))
      for (const [path,content] of [['path','content'],['namesPath','names'],['branchesPath','branches']]) {
        if (field(path)) files.set(field(path)!,JSON.parse(Buffer.from(field(content)!,'base64').toString()))
      }
      oid=(++commits).toString(16).padStart(40,'0')
      return reply({createCommitOnBranch:{commit:{oid}}})
    }
    if (field('expr')) {
      const atHead=(key:string)=>{
        assert.ok(field(key)!.startsWith(oid+':'))
        return file(field(key)!.slice(41))
      }
      return reply({node:{object:atHead('expr'),legacy:atHead('legacy'),names:atHead('names')}})
    }
    const results:Record<string,unknown>={}
    for (const match of source.matchAll(/(b\d+):object\(expression:"([a-f\d]{40}):([^"]+)"\)/g)) {
      assert.equal(match[2],oid)
      results[match[1]]=file(match[3])
    }
    return reply({node:results})
  }
  return {gh,files,get commits(){return commits}}
}

test('an active agent count can change on a shared branch without changing its legacy heartbeat format',async()=>{
  const remote=presenceRepo(), now=Date.now()
  const own={id,at:now-125_000,assigned:0,name:'Studio',branches,workingAgents:3}
  await syncPresence(remote.gh,repo.id,own)
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[own])
  assert.deepEqual(remote.files.get('.orca-autopilot-presence-v2.json'),[{id,at:own.at,assigned:0}])
  const next={...own,at:now-62_000,workingAgents:2}
  await syncPresence(remote.gh,repo.id,next)
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[next])
  await assert.rejects(syncPresence(remote.gh,repo.id,{...next,workingAgents:0}),/Invalid workstation sample/)
  const idle={...next,at:now,branches:[],workingAgents:0}
  await syncPresence(remote.gh,repo.id,idle)
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[idle])
  assert.equal(currentNames([idle],now+3*presenceInterval)[0].workingAgents,undefined)
  const path='.orca-autopilot-branches-v1/'+id+'.json'
  remote.files.set(path,{...remote.files.get(path) as object,id:peerId})
  assert.equal((await syncPresence(remote.gh,repo.id))[0].workingAgents,undefined)
})

test('two readers see scoped estimates and a paused issue while old readers see working branches only',async()=>{
  const remote=presenceRepo(), now=Date.now()
  const at=now-62_000
  const forecast={observedAt:at,finishAt:now+90_000,percentRemaining:36,samples:7}
  const own={id,at,assigned:1,name:'Studio',branches:[{...branches[0],issue:8,forecast,dispatchedTask:true as const}]}
  await syncPresence(remote.gh,repo.id,own)
  assert.deepEqual((await syncPresence(remote.gh,repo.id))[0].branches,own.branches)
  const path='.orca-autopilot-branches-v1/'+id+'.json'
  assert.deepEqual((remote.files.get(path) as {branches:unknown}).branches,branches)
  const stopped={...own,at:now,branches:[{...branches[0],issue:8,state:'waiting' as const}]}
  await syncPresence(remote.gh,repo.id,stopped)
  assert.deepEqual((remote.files.get(path) as {branches:unknown}).branches,[])
  assert.deepEqual((await syncPresence(remote.gh,repo.id))[0].branches,stopped.branches)
  const blob=remote.files.get(path) as {activity:unknown}
  remote.files.set(path,{...blob,activity:[{...own.branches[0],forecast:{...forecast,privateNote:'untrusted'}}]})
  assert.deepEqual((await syncPresence(remote.gh,repo.id))[0].branches,[])
})

test('cleanup holds incomplete and legacy capped reports while the dashboard keeps the available rows',async()=>{
  const remote=presenceRepo(),at=Date.now()-65_000
  const strict=()=>syncPresence(remote.gh,repo.id,undefined,'account',{requireCompleteRead:true})
  const own={id,at,assigned:0,name:'Studio',branches,branchesPartial:true as const}
  await syncPresence(remote.gh,repo.id,own)
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[own])
  await assert.rejects(strict(),/incomplete/)
  const complete={id,at:Date.now(),assigned:0,name:'Studio',branches}
  await syncPresence(remote.gh,repo.id,complete)
  assert.deepEqual(await strict(),[complete])
  const path='.orca-autopilot-branches-v1/'+id+'.json'
  const bounded=Array.from({length:maxPresenceBranches},(_,i)=>({branch:'topic/'+i,provider:'codex'}))
  const legacy={repositoryId:repo.id,id,at:complete.at,branches:bounded}
  for (const rows of [branches,bounded]) {
    remote.files.set(path,{...legacy,branches:rows})
    await assert.rejects(strict(),/incomplete/)
  }
  remote.files.set(path,{...legacy,complete:true})
  assert.equal((await strict())[0].branches?.length,maxPresenceBranches)
  remote.files.set(path,{...legacy,complete:true,id:peerId})
  await assert.rejects(strict(),/identity changed/)
})

test('a future peer heartbeat blocks cleanup and survives another workstation publishing',async()=>{
  const clock=Date.now,now=clock(),remote=presenceRepo()
  const peer={id:peerId,name:'Peer',at:now+20_000,assigned:1,branches}
  const strict=()=>syncPresence(remote.gh,repo.id,undefined,'account',{requireCompleteRead:true})
  try {
    Date.now=()=>peer.at
    await syncPresence(remote.gh,repo.id,peer)
    Date.now=()=>now
    await assert.rejects(strict(),/ahead/)
    await syncPresence(remote.gh,repo.id,{id,name:'Studio',at:now,assigned:0,branches:[]})
    Date.now=()=>peer.at
    assert.deepEqual((await strict()).find(row=>row.id===peerId),peer)
  } finally {Date.now=clock}
})

test('explicit consent enriches a name-only heartbeat immediately and at most once per interval, even for an empty observation',async()=>{
  const now=Date.now()
  const own={id,assigned:0,name:'Studio',at:now-2000}
  for (const initial of [[],branches]) {
    const remote=presenceRepo()
    await syncPresence(remote.gh,repo.id,own)
    const enriched={...own,at:now-1000,branches:initial}
    assert.deepEqual(await syncPresence(remote.gh,repo.id,enriched),[enriched])
    for (let i=0;i<3;i++) assert.deepEqual(await syncPresence(remote.gh,repo.id,{...own,at:now,branches}),[enriched])
    assert.deepEqual(await syncPresence(remote.gh,repo.id),[enriched])
    assert.equal(remote.commits,2)
    assert.deepEqual(remote.files.get('.orca-autopilot-presence-v2.json'),[{id,assigned:0,at:enriched.at}])
    assert.deepEqual(remote.files.get('.orca-autopilot-workstation-names-v1.json'),{repositoryId:repo.id,reports:[{id,name:'Studio',at:enriched.at}]})
  }
})

test('branch visibility requires current named v2 evidence and valid bounded exact branch reports',async()=>{
  const remote=presenceRepo()
  const own={id,assigned:0,name:'Build',at:Date.now(),branches}
  const nameOnly={id,assigned:0,name:'Build',at:own.at}
  await syncPresence(remote.gh,repo.id,own)
  const path='.orca-autopilot-branches-v1/'+id+'.json'
  const report={repositoryId:repo.id,id,at:own.at,branches}
  for (const invalid of [{...report,repositoryId:'other'},{...report,id:peerId},{...report,at:own.at-1},
    ...[[...branches,...branches],Array.from({length:maxPresenceBranches+1},(_,i)=>({branch:'b'+i,provider:'Codex'})),
      [{branch:'x'.repeat(181),provider:'Codex'}],[{branch:'refs/heads/main',provider:'Codex'}],[{branch:'feature/../main',provider:'Codex'}],
      [{branch:'feature/hidden\u202e',provider:'Codex'}],[{branch:'main',provider:'ghp_private'}],[{branch:'main',provider:'C:/private'}],
      [{...branches[0],terminal:'private'}]].map(branches=>({...report,branches}))]) {
    remote.files.set(path,invalid)
    assert.deepEqual(await syncPresence(remote.gh,repo.id),[nameOnly])
  }
  remote.files.set(path,report)
  const {name, ...anonymous}=nameOnly
  remote.files.delete('.orca-autopilot-presence-v2.json')
  remote.files.set('.orca-autopilot-presence-v1.json',[{...anonymous,capacity:1}])
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[nameOnly])
  remote.files.set('.orca-autopilot-presence-v2.json',[anonymous])
  remote.files.delete('.orca-autopilot-workstation-names-v1.json')
  assert.deepEqual(await syncPresence(remote.gh,repo.id),[anonymous])
  assert.deepEqual(currentNames([own],own.at+3*presenceInterval),[anonymous])
  assert.deepEqual(currentNames([{...anonymous,branches}]),[anonymous])
  await assert.rejects(syncPresence(remote.gh,repo.id,{...anonymous,branches}))
  await assert.rejects(syncPresence(remote.gh,repo.id,own,'different-account'))
  assert.equal(remote.commits,1)
})

test('a concurrent join rereads the winning head and an applied commit with a lost reply is observed once',async()=>{
  const own={id,assigned:0,name:'Build',at:Date.now(),branches}
  const peer={...own,id:peerId,name:'Desktop',branches:[]}
  for (const collision of ['createRef','createCommitOnBranch','lost commit']) {
    const remote=presenceRepo()
    let intercept=true
    const rows=await syncPresence(async args=>{
      const source=args.find(a=>a.startsWith('query='))!
      if (intercept && source.includes(collision==='lost commit' ? 'createCommitOnBranch' : collision)) {
        intercept=false
        if (collision==='lost commit') await remote.gh(args)
        else await syncPresence(remote.gh,repo.id,peer)
        throw new Error('Concurrent write or lost response')
      }
      return remote.gh(args)
    },repo.id,own,'account')
    assert.equal(intercept,false)
    assert.deepEqual(rows,collision==='lost commit' ? [own] : [peer,own])
    assert.deepEqual(await syncPresence(remote.gh,repo.id),rows)
    assert.equal(remote.commits,rows.length)
  }
})

test('a visibility, permission, name or checkout change during the file read prevents the commit',async()=>{
  const own={id,at:Date.now(),assigned:1,name:'Studio 2'}
  for (const change of ['public','read','rename','checkout']) {
    const mutations:string[]=[]
    let lookups=0, checkouts=0
    const run=syncPresence(async args=>{
      const source=args.find(v=>v.startsWith('query='))!
      if (source.includes('viewerPermission')) {
        const changed=++lookups>1
        return reply({viewer:{id:'viewer'},node:{...repo,visibility:changed && change==='public' ? 'PUBLIC' : 'PRIVATE',
          viewerPermission:changed && change==='read' ? 'READ' : 'WRITE',nameWithOwner:changed && change==='rename' ? 'other/a' : 'team/a'}})
      }
      if (source.includes('mutation')) mutations.push(source)
      return reply({node:{legacy:null,object:null,names:null}})
    },repo.id,own,'viewer',{publication:{repository:'team/a',allowPublic:false,async checkCheckout(){
      if (++checkouts>1 && change==='checkout') throw new Error('Changed checkout')
    }}})
    await assert.rejects(run)
    assert.deepEqual(mutations,[])
  }
})
