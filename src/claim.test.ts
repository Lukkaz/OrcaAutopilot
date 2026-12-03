import { assert, test } from 'orca/testing'
import { GitHub, type ClaimOwner } from './github'
import { createHash } from 'node:crypto'

function fixture() {
  let generation = 1
  let now = Date.UTC(2026, 11, 3)
  let lostResponse = false
  let truncated = false
  const hash=(text:string)=>createHash('sha1').update(text).digest('hex')
  const claimTrees=new Map<string,{path:string;mode:string;type:string;sha:string;size:number}[]>()
  const blobs=new Map<string,string>()
  const versions = new Map<string,Map<string,string>>()
  const oid = () => generation.toString(16).padStart(40,'0')
  versions.set(oid(),new Map())
  async function gh(args: string[]) {
    if (args[3]?.includes('/git/trees/')) {
      const sha=args[3].split('/').pop()!
      return JSON.stringify({sha,truncated,tree:claimTrees.get(sha)})
    }
    const fields = Object.fromEntries(args.filter((_,i) => args[i-1] === '-f').map(f => {
      const eq = f.indexOf('=')
      return [f.slice(0,eq),f.slice(eq+1)]
    }))
    if (fields.query.startsWith('mutation')) {
      if (fields.oid !== oid()) throw new Error('expectedHeadOid conflict')
      const files = new Map(versions.get(oid()))
      files.set(fields.path,atob(fields.content))
      generation++
      versions.set(oid(),files)
      if (lostResponse) throw new Error('connection lost after send')
      return JSON.stringify({data:{createCommitOnBranch:{commit:{oid:oid()}}}})
    }
    if (fields.expr) {
      const [sha,path] = fields.expr.split(':')
      const files = versions.get(sha)
      if (!files) throw new Error('Unknown commit')
      if (path==='claims') {
        const tree=[...files.entries()].filter(([p])=>p.startsWith('claims/')).map(([p,text])=>{
          const id=hash(text)
          blobs.set(id,text)
          return {path:p.slice(7),mode:'100644',type:'blob',sha:id,size:Buffer.byteLength(text)}
        })
        const id=hash(JSON.stringify(tree))
        claimTrees.set(id,tree)
        return JSON.stringify({data:{repository:{object:tree.length ? {__typename:'Tree',oid:id} : null}}})
      }
      const record = files.get(path)
      const headers = args.includes('--include') ? 'HTTP/2 200 OK\r\nDate: ' + new Date(now).toUTCString() + '\r\n\r\n' : ''
      return headers+JSON.stringify({data:{repository:{object:record ? {text:record,isTruncated:false} : null}}})
    }
    if (fields.query.includes('c0:object')) {
      const rows=Object.fromEntries(Array.from(fields.query.matchAll(/(c\d+):object\(oid:"([a-f0-9]+)"\)/g),([,alias,id])=>{
        const text=blobs.get(id)!
        return [alias,{text,oid:id,isTruncated:false,byteSize:Buffer.byteLength(text)}]
      }))
      return JSON.stringify({data:{repository:rows}})
    }
    return JSON.stringify({data:{repository:{ref:{target:{oid:oid()}}}}})
  }
  return {gh,client:()=>new GitHub('team/repo',gh), advance:()=>{now+=120_000}, lose:()=>{lostResponse=true},
    truncate:()=>{truncated=true}, seed:(path:string,text:string)=>{versions.get(oid())!.set(path,text)}}
}
function owner(id: string): ClaimOwner {
  return {execution:id,installation:id,developer:'dev',branch:'autopilot-'+id}
}
test('two clients reading one head cannot both acquire an issue',async () => {
  const f = fixture()
  const race = await Promise.allSettled(['alice','bob'].map(id => f.client().acquire(7,{...owner(id),developer:id},60_000)))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  const rejected = race.find(r=>r.status==='rejected')
  assert.match(String(rejected?.reason),/expectedHeadOid conflict/)
})
test('different issues share atomic repository capacity and expired active records retain slots',async()=>{
  const f=fixture(), client=f.client()
  const acquire=(issue:number)=>client.acquire(issue,owner(String(issue)),60000,undefined,2)
  const first=await acquire(1)
  const race=await Promise.allSettled([acquire(2),acquire(3)])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  const last=race[0].status==='fulfilled'?3:2
  f.advance()
  await assert.rejects(acquire(last),/concurrency limit/)
  const recovered=await client.acquire(1,owner('new'),60000,first,2)
  await client.release(recovered)
  assert.equal((await acquire(last)).issue,last)
})
test('acquisition rejects incomplete, malformed, foreign or oversized legacy claims',async()=>{
  for (const kind of ['truncated','foreign','unknown','oversize','malformed']){
    const f=fixture(), client=f.client()
    const original=await client.acquire(1,owner('old'),60000)
    if(kind==='truncated') f.truncate()
    if(kind==='unknown') f.seed('claims/README','unknown')
    if(kind==='foreign') f.seed('claims/1.json',JSON.stringify({...original,repository:'other/repo'}))
    if(kind==='oversize') f.seed('claims/1.json','x'.repeat(16385))
    if(kind==='malformed') f.seed('claims/1.json','{')
    await assert.rejects(client.acquire(2,owner('new'),60000,undefined,30))
    assert.equal(await client.readClaim(2),null)
  }
})
test('honors a stricter active run and counts records without a stored policy',async()=>{
  const f=fixture(), client=f.client()
  const claim=await client.acquire(1,owner('old'),60000,undefined,1)
  await assert.rejects(client.acquire(2,owner('new'),60000,undefined,30),/concurrency limit/)
  f.seed('claims/1.json',JSON.stringify({...claim,maxConcurrency:undefined}))
  await assert.rejects(client.acquire(2,owner('new'),60000,undefined,1),/concurrency limit/)
  assert.equal((await client.acquire(2,owner('new'),60000,undefined,2)).issue,2)
})
test('expiry requires explicit recovery and old generations cannot renew or release',async () => {
  const f = fixture(), client = f.client()
  const original = await client.acquire(7,owner('a'),60_000)
  const renewed = await client.renew(original,90_000,12)
  assert.equal(renewed.pr,12)
  await assert.rejects(client.renew(original,90_000,13),/already bound/)
  assert.equal((await client.readClaim(7))?.pr,12)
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
test('merge reservation survives restart, a lost response and claim renewal',async()=>{
  const f = fixture(), client=f.client()
  const claim=await client.renew(await client.acquire(7,owner('a'),60000),60000,11)
  const intent={repository:'team/repo',pr:11,head:'b'.repeat(40),base:'main'}
  await assert.rejects(client.reserveMergeIntent(claim,{...intent,pr:12}),/does not match/)
  await client.renew(claim,90_000)
  f.lose()
  await assert.rejects(client.reserveMergeIntent(claim,intent),/connection lost/)
  assert.equal(await f.client().reserveMergeIntent(claim,intent),false)
  assert.equal((await client.verify(claim)).execution,'a')
})
test('competing merge reservations admit one enqueue for a PR head',async()=>{
  const f=fixture(), a=f.client(), b=f.client()
  const claim=await a.renew(await a.acquire(7,owner('a'),60000),60000,11)
  const intent={repository:'team/repo',pr:11,head:'b'.repeat(40),base:'main'}
  const results=await Promise.allSettled([a.reserveMergeIntent(claim,intent),b.reserveMergeIntent(claim,intent)])
  assert.equal(results.filter(r=>r.status==='fulfilled' && r.value===true).length,1)
  assert.equal(await b.reserveMergeIntent(claim,intent),false)
})
test('recovers draft creation and ready delivery without duplicate PR mutations',async()=>{
  const f=fixture(), head='a'.repeat(40)
  const row={number:5,url:'https://github.com/team/repo/pull/5',state:'OPEN',headRefOid:head,isDraft:true,
    isCrossRepository:false,headRefName:'autopilot-author',baseRefName:'main'}
  let creates=0, readies=0, conclusion='FAILURE'
  const gh=new GitHub('team/repo',async args=>{
    if (args[1]==='list') return JSON.stringify(creates?[row]:[])
    if (args[3]==='repos/team/repo/pulls'){
      assert.ok(args.includes('draft=true'))
      creates++
      throw new Error('response lost')
    }
    if (args[1]==='view') return JSON.stringify({...row,statusCheckRollup:[{name:'ci',conclusion}]})
    if (args[1]==='ready'){
      readies++
      row.isDraft=false
      throw new Error('response lost')
    }
    return f.gh(args)
  })
  let claim=await gh.acquire(2,owner('author'),60000)
  assert.equal((await gh.createPr(claim,'main','Title','Body')).isDraft,true)
  assert.equal((await gh.createPr(claim,'main','Title','Body')).number,5)
  assert.equal(creates,1)
  claim=await gh.renew(claim,60000,5)
  await assert.rejects(gh.readyForReview(claim,'main',head,['ci']),/successful checks/)
  conclusion='SUCCESS'
  await assert.rejects(gh.readyForReview(claim,'main','b'.repeat(40),['ci']),/reviewed head/)
  await gh.readyForReview(claim,'main',head,['ci'])
  await gh.readyForReview(claim,'main',head,['ci'])
  assert.equal(readies,1)
})
