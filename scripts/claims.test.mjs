import test from 'node:test'
import assert from 'node:assert/strict'
import { claims } from './claims.mjs'

function fixture() {
  const now=Date.UTC(2026,0,1)
  const state={head:'a'.repeat(40),now,writes:0,mode:'ok',claim:{issue:7,repository:'org/repo',installation:'host',developer:'owner',
    execution:'run-3',branch:'ai-3',generation:3,claimedAt:now-60000,heartbeatAt:now-10000,expiresAt:now+10000,state:'active'}}
  const run=args=>{
    const fields=Object.fromEntries(args.flatMap((v,i)=>args[i-1]==='-f'?[[v.slice(0,v.indexOf('=')),v.slice(v.indexOf('=')+1)]]:[]))
    if(fields.query.includes('viewerPermission'))return JSON.stringify({data:{repository:{nameWithOwner:'Org/Repo',defaultBranchRef:{name:state.defaultBranch ?? 'main'},viewerPermission:'WRITE',ref:{target:{oid:state.head}}}}})
    if(fields.query.startsWith('mutation')) {
      assert.match(fields.query,/expectedHeadOid:\$oid/)
      assert.equal(fields.branch,'autopilot/coordination')
      assert.equal(fields.path,'claims/7.json')
      state.writes++
      if(state.mode==='renew') {
        state.head='b'.repeat(40)
        state.claim.heartbeatAt+=1000
      }
      if(fields.oid!==state.head) throw new Error('CAS conflict')
      state.head='c'.repeat(40)
      state.claim=JSON.parse(Buffer.from(fields.content,'base64'))
      if(state.mode==='lost') throw new Error('timeout')
      return JSON.stringify({data:{createCommitOnBranch:{commit:{oid:state.head}}}})
    }
    assert.equal(fields.path,state.head+':claims/7.json')
    const text=JSON.stringify(state.claim)
    return 'HTTP/2 200 OK\r\nDate: '+new Date(state.now).toUTCString()+'\r\n\r\n'+
      JSON.stringify({data:{repository:{object:state.claim && {text,byteSize:Buffer.byteLength(text),isTruncated:false}}}})
  }
  const inspect=()=>claims(['inspect','org/repo','7'],run)
  const snapshot=inspect(), c=snapshot.claim
  const args=['release-idle','org/repo','7','--head',snapshot.head,'--generation',String(c.generation),'--execution',c.execution,
    '--heartbeat',String(c.heartbeatAt),'--expires',String(c.expiresAt),'--confirm-fenced',c.execution]
  return {state,args,inspect,release:()=>claims(args,run)}
}
test('idle handoff releases exactly the explicitly fenced snapshot',()=>{
  const f=fixture(), prior=f.inspect().claim
  assert.equal(f.state.writes,0)
  assert.deepEqual(f.release().claim,{...prior,state:'released'})
  assert.equal(f.state.writes,1)
})
test('changing the default branch to the coordination ref stops operator release',()=>{
  const f=fixture()
  f.state.defaultBranch='autopilot/coordination'
  assert.equal(f.inspect().claim.state,'active')
  assert.throws(f.release,/non-default/)
  assert.equal(f.state.writes,0)
})
test('inspection reads old claim policy and release drops it while retaining ownership identity',()=>{
  const f=fixture()
  f.state.claim.maxConcurrency=1
  assert.equal(f.inspect().claim.maxConcurrency,1)
  assert.ok(!('maxConcurrency' in f.release().claim))
  assert.equal(f.inspect().claim.execution,'run-3')
})
test('expiry never substitutes for fencing confirmation or matching ownership',()=>{
  for(const flag of ['--confirm-fenced','--execution','--generation','--expires','--head','--heartbeat']){
    const f=fixture()
    f.state.now+=20000
    f.args[0]='release-expired'
    f.args[f.args.indexOf(flag)+1]='different'
    assert.throws(f.release)
    assert.equal(f.state.writes,0)
  }
  const f=fixture()
  f.args[0]='release-expired'
  assert.throws(f.release,/not expired/)
  f.state.now+=20000
  assert.equal(f.release().claim.state,'released')
})
test('fenced operator release preserves path reservations in the released record',()=>{
  const f=fixture()
  f.state.claim.allowedPaths=['../lib']
  assert.throws(f.release,/invalid claim/)
  assert.equal(f.state.writes,0)
  f.state.claim.allowedPaths=['Src/lib','tests/lib']
  assert.deepEqual(f.release().claim.allowedPaths,['Src/lib','tests/lib'])
})
test('concurrent renewal is preserved and ambiguous commit delivery is reconciled once',()=>{
  const f=fixture()
  f.state.mode='renew'
  assert.throws(f.release,/unconfirmed/)
  assert.equal(f.inspect().claim.state,'active')
  assert.equal(f.state.writes,1)
  const lost=fixture()
  lost.state.mode='lost'
  assert.equal(lost.release().claim.state,'released')
  assert.equal(lost.state.writes,1)
})
