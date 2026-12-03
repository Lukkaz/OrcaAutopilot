import { assert, test } from 'orca/testing'
import { GitHub, type ClaimOwner } from './github'

function fixture() {
  let generation = 1
  let now = Date.UTC(2026, 11, 3)
  let lostResponse = false
  const versions = new Map<string,string | null>()
  const oid = () => generation.toString(16).padStart(40,'0')
  versions.set(oid(),null)
  async function gh(args: string[]) {
    const fields = Object.fromEntries(args.filter((_,i) => args[i-1] === '-f').map(f => {
      const eq = f.indexOf('=')
      return [f.slice(0,eq),f.slice(eq+1)]
    }))
    if (fields.query.startsWith('mutation')) {
      if (fields.oid !== oid()) throw new Error('expectedHeadOid conflict')
      generation++
      versions.set(oid(),atob(fields.content))
      if (lostResponse) throw new Error('connection lost after send')
      return JSON.stringify({data:{createCommitOnBranch:{commit:{oid:oid()}}}})
    }
    if (fields.expr) {
      const record = versions.get(fields.expr.split(':')[0])
      if (record === undefined) throw new Error('Unknown commit')
      return 'HTTP/2 200 OK\r\nDate: ' + new Date(now).toUTCString() + '\r\n\r\n' +
        JSON.stringify({data:{repository:{object:record && {text:record,isTruncated:false}}}})
    }
    return JSON.stringify({data:{repository:{ref:{target:{oid:oid()}}}}})
  }
  return {client:()=>new GitHub('team/repo',gh), advance:()=>{now+=120_000}, lose:()=>{lostResponse=true}}
}
function owner(id: string): ClaimOwner {
  return {execution:id,installation:id,developer:'dev',branch:'autopilot-'+id}
}
test('two clients reading one head cannot both acquire an issue',async () => {
  const f = fixture()
  const race = await Promise.allSettled(['a','b'].map(id => f.client().acquire(7,owner(id),60_000)))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  const rejected = race.find(r=>r.status==='rejected')
  assert.match(String(rejected?.reason),/expectedHeadOid conflict/)
})
test('expiry requires explicit recovery and old generations cannot renew or release',async () => {
  const f = fixture(), client = f.client()
  const original = await client.acquire(7,owner('a'),60_000)
  const renewed = await client.renew(original,90_000,12)
  assert.equal(renewed.pr,12)
  f.advance()
  await assert.rejects(client.renew(original,60_000))
  await assert.rejects(client.acquire(7,owner('b'),60_000))
  await assert.rejects(client.acquire(7,owner('b'),60_000,original))
  const current = await client.acquire(7,owner('b'),60_000,renewed)
  assert.equal(current.generation,2)
  await assert.rejects(client.release(original))
  await assert.rejects(client.verify(original))
  await client.release(current)
  assert.equal((await client.readClaim(7))?.state,'released')
})
test('ambiguous mutation never grants ownership or overwrites an applied claim',async () => {
  const f = fixture(), client = f.client()
  f.lose()
  await assert.rejects(client.acquire(7,owner('a'),60_000),/connection lost/)
  assert.equal((await client.readClaim(7))?.execution,'a')
  await assert.rejects(client.acquire(7,owner('b'),60_000),/Claim held/)
})
