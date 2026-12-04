import { assert, test } from 'orca/testing'
import { Buffer } from 'node:buffer'
import { currentNames, presenceInterval, syncPresence } from './presence'
import { localWorkstationName } from './worker-observability'

const id = '11111111-1111-4111-8111-111111111111'
const head = 'a'.repeat(40)
const repo = {id:'repo-id',viewerPermission:'WRITE',defaultBranchRef:{name:'main',target:{oid:head}},ref:{id:'presence-ref',target:{oid:head}}}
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
