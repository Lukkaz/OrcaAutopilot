import { assert, test } from 'orca/testing'
import { Buffer } from 'node:buffer'
import { presenceInterval, syncPresence } from './presence'

const id = '11111111-1111-4111-8111-111111111111'
const head = 'a'.repeat(40)
const repo = {defaultBranchRef:{name:'main',target:{oid:head}},ref:{id:'presence-ref',target:{oid:head}}}
const reply = (data: unknown) => JSON.stringify({data})
test('reading a missing presence branch never creates it', async () => {
  let calls = 0
  assert.deepEqual(await syncPresence(async args=>{
    calls++
    assert.ok(args.includes('repo=private-repository-id'))
    return reply({node:{...repo,ref:null}})
  },'private-repository-id'),[])
  assert.equal(calls,1)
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
