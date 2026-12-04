import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { readAuthority, validateAuthority } from './authority'
import { commandFailure } from './policy'
import { parseConfig } from './config'

const sha = 'a'.repeat(40), moved = 'b'.repeat(40)
const live = {repositoryId:'repo-id',viewerId:'viewer-id',viewer:'owner',base:'main',sha}
const pin = {...live,policy:parseConfig({})}
const unexpected = async ():Promise<never> => {throw Error('Unexpected call')}
test('one read-only metadata query validates access, node IDs and default head',async()=>{
  const repo = {id:live.repositoryId,nameWithOwner:'Team/Repo',isArchived:false,viewerPermission:'WRITE',
    defaultBranchRef:{name:'main',target:{oid:sha}}}
  let calls=0
  const read = (patch: object) => readAuthority('team/repo',async(program,args)=>{
    calls++
    assert.equal(program,'gh')
    assert.ok(args.some(arg=>arg.startsWith('query=query(')))
    return JSON.stringify({data:{viewer:{id:live.viewerId,login:'owner'},repository:{...repo,...patch}}})
  })
  assert.deepEqual(await read({}),live)
  assert.equal(calls,1)
  await assert.rejects(read({viewerPermission:'READ'}),/writable/)
  await assert.rejects(read({isArchived:true}),/writable/)
})
test('validates node identity even for unchanged SHA and caches equivalent policy at a changed head',async()=>{
  for(const change of [{repositoryId:'replacement'},{viewerId:'other'},{viewer:'other'},{base:'other'}])
    await assert.rejects(validateAuthority('team/repo',pin,{...live,...change},unexpected,unexpected),/identity/)
  let reads=0
  const load=async()=>{reads++;return pin.policy}
  await validateAuthority('team/repo',pin,live,unexpected,load)
  const revised=await validateAuthority('team/repo',pin,{...live,sha:moved},unexpected,load)
  await validateAuthority('team/repo',revised,{...live,sha:moved},unexpected,load)
  assert.equal(reads,1)
  await assert.rejects(validateAuthority('team/repo',pin,{...live,sha:moved},unexpected,async()=>parseConfig({agent:'claude'})),/policy changed/)
})
test('retired concurrency settings migrate without masking a change to trusted policy',async()=>{
  const legacy={...pin,policy:{...pin.policy,maxConcurrency:1,providerCaps:{codex:1}}}
  const revised=await validateAuthority('team/repo',legacy,{...live,sha:moved},unexpected,async()=>pin.policy)
  assert.deepEqual(revised.policy,pin.policy)
  await assert.rejects(validateAuthority('team/repo',legacy,{...live,sha:moved},unexpected,async()=>parseConfig({requiredChecks:['new-ci']})),/policy changed/)
})
test('existing pins default to unscoped admission and detect a subsequent opt-in',async()=>{
  const {requireDisjointPaths,...oldPolicy}=pin.policy
  const legacy={...pin,policy:oldPolicy} as typeof pin
  assert.equal((await validateAuthority('team/repo',legacy,{...live,sha:moved},unexpected,async()=>pin.policy)).policy.requireDisjointPaths,false)
  await assert.rejects(validateAuthority('team/repo',legacy,{...live,sha:moved},unexpected,
    async()=>parseConfig({requireDisjointPaths:true})),/policy changed/)
})
test('legacy authority requires corroborating claim and preserves original policy SHA',async()=>{
  const legacy={viewer:pin.viewer,base:pin.base,sha,policy:pin.policy}
  await assert.rejects(validateAuthority('team/repo',legacy,live,async()=>false,unexpected),/unconfirmed/)
  const first=await validateAuthority('team/repo',legacy,live,async()=>true,unexpected)
  assert.equal(first.repositoryId,live.repositoryId)
  assert.equal(first.viewerId,live.viewerId)
  assert.equal(first.sha,sha)
})
test('CLI failures expose only a fixed redacted category',()=>{
  for(const [message,category] of [['HTTP 403 rate limit','rate limit'],['HTTP 401','authentication'],['HTTP 403','permissions'],['other','connectivity or timeout']]) {
    assert.equal(commandFailure('gh',{stderr:message+' SECRET'}).message,'gh operation failed ('+category+').')
  }
})
test('merged cleanup keeps identity checks and never certifies an unchecked policy revision',async()=>{
  const clean=await validateAuthority('team/repo',pin,{...live,sha:moved},unexpected,unexpected,true)
  assert.equal(clean.verifiedPolicySha,sha)
  await assert.rejects(validateAuthority('team/repo',pin,{...live,repositoryId:'replacement'},unexpected,unexpected,true),/identity/)
})
