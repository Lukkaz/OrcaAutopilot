import { assert, test } from 'orca/testing'
import { GitHub, MergeReservationContention, acquisitionExcluded, type ClaimOwner } from './github'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'

function fixture() {
  let generation = 1
  let defaultBranch = 'main'
  let now = Date.UTC(2026, 11, 3)
  let lostResponse = false
  let truncated = false
  const hash=(text:string)=>createHash('sha1').update(text).digest('hex')
  const claimTrees=new Map<string,{path:string;mode:string;type:string;sha:string;size:number}[]>()
  const blobs=new Map<string,string>()
  const pulls=new Map<number,{number:number;state:string;headRefOid:string;baseRefName:string;mergeQueueEntry:null|{id:string}}>()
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
      for (const [,marker] of fields.query.matchAll(/\{path:"(merge-scopes\/[a-f0-9]{64})",contents:\$content\}/g))
        files.set(marker,atob(fields.content))
      if (fields.stagePath) {
        assert.match(fields.query,/expectedHeadOid:\$oid/)
        assert.match(fields.query,/additions:\[\{path:\$path,contents:\$content\},\{path:\$stagePath,contents:\$stageContent\},\{path:\$effortPath,contents:\$effortContent\}\]/)
        files.set(fields.stagePath,atob(fields.stageContent))
        files.set(fields.effortPath,atob(fields.effortContent))
      }
      generation++
      versions.set(oid(),files)
      if (lostResponse) throw new Error('connection lost after send')
      return JSON.stringify({data:{createCommitOnBranch:{commit:{oid:oid()}}}})
    }
    if (fields.query.includes('file(path:$path)')) {
      assert.ok(args.includes('--include'))
      const text=versions.get(oid())?.get(fields.path)
      const file=text ? {object:{text,isTruncated:false}} : null
      return 'HTTP/2 200 OK\r\nDate: '+new Date(now).toUTCString()+'\r\n\r\n'+
        JSON.stringify({data:{repository:{defaultBranchRef:{name:defaultBranch},ref:{target:{oid:oid(),file}}}}})
    }
    if (fields.query.includes('tip:object(oid:$oid)')) {
      const files=versions.get(fields.oid)
      if (!files) throw new Error('Unknown scope tip')
      const rows:Record<string,unknown>={tip:{oid:fields.oid}}
      for (const [,alias,tip,path] of fields.query.matchAll(/([sr]\d+):object\(expression:"([a-f0-9]{40}):([^"]+)"\)/g)) {
        assert.equal(tip,fields.oid)
        const text=files.get(path)
        rows[alias]=text===undefined ? null : {text,isTruncated:false}
      }
      for (const [,alias,pr] of fields.query.matchAll(/(p\d+):pullRequest\(number:(\d+)\)/g))
        rows[alias]=pulls.get(Number(pr)) ?? null
      return JSON.stringify({data:{repository:rows}})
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
    return JSON.stringify({data:{repository:{defaultBranchRef:{name:defaultBranch},ref:{target:{oid:oid()}}}}})
  }
  return {gh,pulls,file:(path:string)=>versions.get(oid())!.get(path),client:()=>new GitHub('team/repo',gh), advance:()=>{now+=120_000}, lose:()=>{lostResponse=true},
    changeDefault:(branch:string)=>{defaultBranch=branch},
    truncate:()=>{truncated=true}, seed:(path:string,text:string)=>{versions.get(oid())!.set(path,text)},
    clear:(path:string)=>{ const next=new Map(versions.get(oid())); next.delete(path); generation++; versions.set(oid(),next) }}
}
test('claim renewal stops when the coordination branch becomes the repository default',async()=>{
  const f=fixture(), client=f.client()
  const claim=await client.acquire(1,owner('first'),60000)
  const before=f.file('claims/1.json')
  f.changeDefault('autopilot/coordination')
  await assert.rejects(client.renew(claim,120000),/coordination base/i)
  assert.equal(f.file('claims/1.json'),before)
})
test('an incomplete or expired single-response claim cannot authorize renewal',async()=>{
  const f=fixture()
  const claim=await f.client().acquire(1,owner('first'),60000)
  const file={object:{text:JSON.stringify(claim),isTruncated:false}}
  const target={oid:'a'.repeat(40),file}
  const data=(value:unknown)=>({repository:{defaultBranchRef:{name:'main'},ref:{target:value}}})
  const date=new Date(claim.heartbeatAt).toUTCString()
  for (const [stamp,body] of [
    [date,{data:data(target),errors:[{message:'partial result'}]}],['bad date',{data:data(target)}],
    [date,{data:data({oid:target.oid})}],[date,{data:data({...target,oid:'bad'})}],
    [date,{data:data({...target,file:{object:{...file.object,isTruncated:true}}})}],
    [new Date(claim.expiresAt).toUTCString(),{data:data(target)}]
  ] as const) {
    let reads=0
    const gh=new GitHub('team/repo',async args=>{
      reads++
      assert.ok(args.includes('--include') && args.includes('path=claims/1.json'))
      return 'HTTP/2 200 OK\r\nDate: '+stamp+'\r\n\r\n'+JSON.stringify(body)
    })
    await assert.rejects(gh.renew(claim,60000))
    assert.equal(reads,1)
  }
})
test('a claim bound to a PR cannot create a replacement when the original no longer matches',async()=>{
  const f=fixture()
  let posts=0
  const client=new GitHub('team/repo',async args=>{
    if (args[1]==='list') return '[]'
    if (args[3]==='repos/team/repo/pulls') { posts++; return '{}' }
    return f.gh(args)
  })
  const initial=await client.acquire(1,owner('author'),60000)
  const bound=await client.renew(initial,60000,5)
  for (const claim of [initial,bound]) await assert.rejects(client.createPr(claim,'main','Title','Body'),/bound/i)
  assert.equal(posts,0)
})
function owner(id: string): ClaimOwner {
  return {execution:id,installation:id,developer:'dev',branch:'autopilot-'+id}
}
test('overlapping issue claims racing across clients have one winner; a fresh snapshot still excludes the loser',async()=>{
  const f=fixture()
  const scopes=[['Src/Core','tests/Util.ts'],['src/core/one.ts']]
  const heads:string[]=[]
  const acquire=(index:number)=>f.client().acquire(index+1,owner(String(index)),60000,undefined,
    async attempt=>{heads.push(attempt.head)},{allowedPaths:scopes[index]})
  const race=await Promise.allSettled([acquire(0),acquire(1)])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(heads.length,2)
  assert.equal(heads[0],heads[1])
  const loser=race.findIndex(r=>r.status==='rejected')
  assert.match(String((race[loser] as PromiseRejectedResult).reason),/Coordination head changed/)
  await assert.rejects(acquire(loser),/overlapping path/)
  assert.equal(heads.length,2)
  assert.equal(await f.client().readClaim(loser+1),null)
})

test('compares file and directory boundaries case-insensitively and retains scopes through renewal, expiry and release',async()=>{
  const f=fixture(), a=f.client(), b=f.client()
  const paths=['src/Core','tests/Utilities/one.ts']
  const first=await a.acquire(1,owner('A'),60000,undefined,undefined,{allowedPaths:paths})
  const acquire=(issue:number,path:string)=>b.acquire(issue,owner(String(issue)),60000,undefined,undefined,{allowedPaths:[path]})
  const renewed=await a.renew(first,60000)
  assert.deepEqual(renewed.allowedPaths,paths)
  for (const path of ['SRC/core','src/Core/child','TESTS/utilities','tests/utilities/one.TS'])
    await assert.rejects(acquire(2,path),/issue #1 with overlapping path/)
  for (const [i,path] of ['src/corelib','src/corner','tests/utilities/two.ts','tests/utilities/one.tsx'].entries())
    assert.equal((await acquire(i+2,path)).issue,i+2)
  f.advance()
  await assert.rejects(acquire(9,'src/core'),/issue #1/)
  assert.deepEqual((await a.release(renewed)).allowedPaths,paths)
  assert.equal((await acquire(9,'src/core')).issue,9)
})

test('active unscoped claims and enforced scopes exclude each other, including after expiry',async()=>{
  const f=fixture(), a=f.client(), b=f.client()
  const unscoped=await a.acquire(1,owner('legacy'),60000)
  const scoped=()=>b.acquire(2,owner('new'),60000,undefined,undefined,{allowedPaths:['docs']})
  await assert.rejects(scoped(),/issue #1.*no path scope/)
  f.advance()
  await assert.rejects(scoped(),/issue #1.*no path scope/)
  await a.release(unscoped)
  await scoped()
  await assert.rejects(a.acquire(3,owner('default'),60000),/issue #2.*no path scope/)
})

test('missing, malformed, aliased and oversized scopes never enroll a claim attempt',async()=>{
  const f=fixture(), a=f.client()
  let attempts=0
  for(const paths of [undefined, [], [''], ['../lib'], ['/lib'], ['C:/lib'], ['dir\\file'], ['dir/./x'], ['lib//x'],
    ['lib/'], ['src/**'], ['file:stream'], ['src/.git/config'], ['lib.'], ['lib /x'], ['dir/LPT1.txt'], ['lib\nfile'],
    ['x'.repeat(256)],Array(100).fill('x'.repeat(255))]) {
    await assert.rejects(a.acquire(1,owner('new'),60000,undefined,async()=>{attempts++},{allowedPaths:paths}),/Allowed paths/)
  }
  assert.equal(attempts,0)
  assert.equal(await a.readClaim(1),null)
  const claim=await a.acquire(1,owner('old'),60000)
  f.seed('claims/1.json',JSON.stringify({...claim,allowedPaths:['../elsewhere']}))
  await assert.rejects(a.acquire(2,owner('new'),60000,undefined,undefined,{allowedPaths:['lib']}),/Invalid stored claim/)
})
test('two clients reading one head cannot both acquire an issue',async () => {
  const f = fixture()
  const race = await Promise.allSettled(['alice','bob'].map(id => f.client().acquire(7,{...owner(id),developer:id},60_000)))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  const rejected = race.find(r=>r.status==='rejected')
  assert.match(String(rejected?.reason),/Coordination head changed before acquisition/)
})
test('more than 30 independent active claims use exact-head CAS and can retry unrelated contention',async()=>{
  const f=fixture(), client=f.client()
  const acquire=(issue:number)=>client.acquire(issue,owner(String(issue)),60000)
  const race=await Promise.allSettled([acquire(1),acquire(2)])
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.match(String(race.find(r=>r.status==='rejected')?.reason),/Coordination head changed/)
  await acquire(race[0].status==='fulfilled'?2:1)
  for(let issue=3;issue<=48;issue++) assert.equal((await acquire(issue)).issue,issue)
  assert.ok(!('maxConcurrency' in (await client.readClaim(48))!))
})
test('historical ledger length does not limit new issue admission',async()=>{
  const f=fixture(), client=f.client()
  const original=await client.acquire(1,owner('first'),60000)
  for(let issue=2;issue<=1025;issue++)
    f.seed('claims/'+issue+'.json',JSON.stringify({...original,issue,state:'released'}))
  assert.equal((await client.acquire(1026,owner('next'),60000)).issue,1026)
})
test('records the exact CAS before sending and never retries an unresolved generation',async()=>{
  const f=fixture(), client=f.client()
  const attempt={head:'',generation:0}
  const original=await client.acquire(1,owner('first'),60000,undefined,async a=>{Object.assign(attempt,a)})
  assert.equal(attempt.generation,1)
  assert.match(attempt.head,/^[0-9a-f]{40}$/)
  assert.equal(acquisitionExcluded(attempt,attempt.head,null,'first'),false)
  assert.equal(acquisitionExcluded(attempt,'moved',original,'first'),false)
  assert.equal(acquisitionExcluded(attempt,'moved',{...original,execution:'other'},'first'),true)
  assert.equal(acquisitionExcluded(attempt,'moved',{...original,execution:'other',generation:2},'first'),false)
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
    await assert.rejects(client.acquire(2,owner('new'),60000))
    assert.equal(await client.readClaim(2),null)
  }
})
test('active legacy quotas survive until an upgraded owner renews or releases its exact claim',async()=>{
  const f=fixture(), client=f.client()
  const claim=await client.acquire(1,owner('old'),60000)
  f.seed('claims/1.json',JSON.stringify({...claim,maxConcurrency:1}))
  await assert.rejects(client.acquire(2,owner('new'),60000),/older client/)
  const renewed=await client.renew(claim,60000)
  assert.equal(renewed.generation,claim.generation)
  assert.ok(!('maxConcurrency' in renewed))
  assert.equal((await client.acquire(2,owner('new'),60000)).issue,2)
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
  await assert.rejects(client.reserveMergeIntent(claim,{...intent,pr:12},['a.ts']),/does not match/)
  await client.renew(claim,90_000)
  f.lose()
  await assert.rejects(client.reserveMergeIntent(claim,intent,['a.ts']),/connection lost/)
  assert.equal(await f.client().reserveMergeIntent(claim,intent,['a.ts']),false)
  assert.equal((await client.verify(claim)).execution,'a')
})
test('competing merge reservations admit one enqueue for a PR head',async()=>{
  const f=fixture(), a=f.client(), b=f.client()
  const claim=await a.renew(await a.acquire(7,owner('a'),60000),60000,11)
  const intent={repository:'team/repo',pr:11,head:'b'.repeat(40),base:'main'}
  const results=await Promise.allSettled([a.reserveMergeIntent(claim,intent,['same.ts']),b.reserveMergeIntent(claim,intent,['same.ts'])])
  assert.equal(results.filter(r=>r.status==='fulfilled' && r.value===true).length,1)
  assert.equal(await b.reserveMergeIntent(claim,intent,['same.ts']),false)
})
test('a different owned PR losing the ledger CAS retries after proving its intent absent',async()=>{
  const f=fixture(), a=f.client(), b=f.client()
  const claims=[await a.renew(await a.acquire(7,owner('a'),60_000),60_000,11),
    await b.renew(await b.acquire(8,owner('b'),60_000),60_000,12)]
  const reserve=(i:number)=>[a,b][i].reserveMergeIntent(claims[i],{repository:'team/repo',pr:claims[i].pr!,head:'b'.repeat(40),base:'main'},['disjoint'+i+'.ts'])
  const results=await Promise.allSettled([reserve(0),reserve(1)])
  const lost=results.findIndex(r=>r.status==='rejected' && r.reason instanceof MergeReservationContention)
  assert.ok(lost>=0)
  assert.equal(results.filter(r=>r.status==='fulfilled' && r.value).length,1)
  assert.equal(await reserve(lost),true)
  assert.equal(await reserve(lost),false)
})
test('different checkouts racing overlapping PRs cannot both enqueue before the native queue is visible',async()=>{
  for (const outcome of ['merged','confirmed closed','operator reconciled']) {
    const f=fixture(), clients=[f.client(),f.client()]
    const claims=[await clients[0].renew(await clients[0].acquire(7,owner('a'),60_000),60_000,11),
      await clients[1].renew(await clients[1].acquire(8,owner('b'),60_000),60_000,12)]
    const intents=claims.map((c,i)=>({repository:'team/repo',pr:c.pr!,head:(i===0 ? 'a' : 'b').repeat(40),base:'main'}))
    const reserve=(i:number)=>clients[i].reserveMergeIntent(claims[i],intents[i],[i===0 ? 'SRC/app.ts' : 'src/App.ts'])
    const race=await Promise.allSettled([reserve(0),reserve(1)])
    assert.equal(race.filter(r=>r.status==='fulfilled' && r.value).length,1)
    const lost=race.findIndex(r=>r.status==='rejected' && r.reason instanceof MergeReservationContention)
    assert.ok(lost>=0)
    const winner=1-lost, peer=intents[winner]
    const pr={number:peer.pr,state:'OPEN',headRefOid:peer.head,baseRefName:'main',mergeQueueEntry:null}
    f.pulls.set(peer.pr,pr)
    const contention=(error:unknown)=>error instanceof MergeReservationContention
    await assert.rejects(reserve(lost),contention)
    pr.state='CLOSED'
    await assert.rejects(reserve(lost),contention)
    if (outcome==='merged') pr.state='MERGED'
    if (outcome==='confirmed closed') {
      await clients[winner].confirmMergeIntent(claims[winner],peer)
      await clients[winner].confirmMergeIntent(claims[winner],peer)
      pr.headRefOid='c'.repeat(40)
      await assert.rejects(reserve(lost),contention)
      pr.headRefOid=peer.head
    }
    if (outcome==='operator reconciled') f.clear('merge-intents/'+peer.pr+'/'+peer.head+'.json')
    assert.equal(await reserve(lost),true)
    assert.equal(await reserve(lost),false)
  }
})
test('an existing legacy merge receipt is retained and never grants another enqueue',async()=>{
  const f=fixture(), client=f.client()
  const claim=await client.renew(await client.acquire(7,owner('a'),60000),60000,11)
  const intent={repository:'team/repo',pr:11,head:'b'.repeat(40),base:'main'}, path='merge-intents/11/'+intent.head+'.json'
  const legacy=JSON.stringify({...intent,generation:1,issue:7,execution:'a',reservedAt:claim.claimedAt})
  f.seed(path,legacy)
  assert.equal(await client.reserveMergeIntent(claim,intent,['file.ts']),false)
  assert.equal(f.file(path),legacy)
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

test('a stage and its heartbeat share one fenced commit and keep the strict claim schema',async()=>{
  const f=fixture(), client=f.client()
  const claim=await client.acquire(4,owner('one'),60000)
  const stage={state:'REVIEWING',role:'reviewer',provider:'claude',attempts:1,head:'f'.repeat(40)} as const
  const renewed=await client.renew(claim,60000,3,stage)
  assert.deepEqual(JSON.parse(f.file('progress/4.json')!),{...stage,version:1,issue:4,generation:claim.generation,
    execution:claim.execution,at:renewed.heartbeatAt})
  assert.deepEqual(await client.readClaim(4),renewed)
  const sidecar=f.file('progress/4.json')
  assert.equal(f.file('progress/4.effort.json'),'null')
  const effort={observedAt:renewed.heartbeatAt,completedUnits:2,remainingUnits:6,percentRemaining:75}
  await client.renew(renewed,60000,3,{...stage,effort})
  const original={...stage,version:1,issue:4,generation:claim.generation,execution:claim.execution,at:renewed.heartbeatAt}
  const pretty=JSON.stringify(original,null,2)+'\n'
  const blob=(value:string)=>createHash('sha1').update('blob '+Buffer.byteLength(value)+'\0'+value).digest('hex')
  assert.equal(f.file('progress/4.json'),pretty)
  assert.deepEqual(JSON.parse(f.file('progress/4.effort.json')!),{version:1,stageOid:blob(pretty),effort})
  const latest={...effort,observedAt:renewed.heartbeatAt+350}
  const eta=latest.observedAt+120_000
  await client.renew(renewed,60000,3,{...stage,effort:latest,eta})
  assert.equal(f.file('progress/4.json'),pretty)
  assert.deepEqual(JSON.parse(f.file('progress/4.effort.json')!),{version:1,stageOid:blob(pretty),effort:latest,eta})
  await client.renew(renewed,60000,3,{...stage,effort:latest,eta,effortState:'last-known'})
  assert.equal(f.file('progress/4.json'),pretty)
  assert.deepEqual(JSON.parse(f.file('progress/4.effort.json')!),{version:1,stageOid:blob(pretty),effort:latest,effortState:'last-known'})
  assert.notEqual(blob(pretty),blob(JSON.stringify(original)))
  await client.renew(renewed,60000,3,stage)
  assert.equal(f.file('progress/4.effort.json'),'null')
  await client.release(renewed)
  await client.acquire(4,owner('two'),60000)
  await assert.rejects(client.renew(renewed,60000,3,stage),/ownership/)
  assert.equal(f.file('progress/4.json'),sidecar)
})
