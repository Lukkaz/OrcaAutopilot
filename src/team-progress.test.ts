import { assert, test } from 'orca/testing'
import { projectIssue, readTeamProgress } from './team-progress'
import type { ProgressClaim } from './worker-observability'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'

const oid = '1'.repeat(40)
const issue = {number:3,title:'Unblock team sign-in'}
const claim:ProgressClaim = {issue:3,pr:8,state:'active',developer:'alice',branch:'issue-run',
  heartbeatAt:10000,expiresAt:Date.now()+600000}
const pull = {number:8,isCrossRepository:false,headRefName:'issue-run',headRefOid:oid,
  state:'OPEN',reviewDecision:null,mergeable:'UNKNOWN',commits:{nodes:[{commit:{oid,statusCheckRollup:{state:'PENDING'}}}]}}

test('shared pipeline binds CI and merge evidence to the claim branch and exact PR head',()=>{
  const render = (diff:Partial<typeof pull>)=>projectIssue('team/repo',claim,issue,{...pull,...diff})
  assert.equal(render({}).state,'CI pending')
  const failed = render({commits:{nodes:[{commit:{oid,statusCheckRollup:{state:'FAILURE'}}}]}})
  assert.equal(failed.state,'CI failed')
  assert.equal(failed.pr,'https://github.com/team/repo/pull/8')
  assert.equal(render({commits:{nodes:[{commit:{oid:'2'.repeat(40),statusCheckRollup:{state:'SUCCESS'}}}]}}).state,'PR open')
  for (const bad of [{number:7},{headRefName:'other'},{isCrossRepository:true}]) {
    const row = render({...bad,state:'MERGED'})
    assert.equal(row.stage,'blocked')
    assert.equal(row.pr,undefined)
  }
  assert.equal(render({state:'CLOSED'}).stage,'blocked')
  assert.equal(render({mergeable:'CONFLICTING'}).state,'Merge conflict')
  assert.equal(projectIssue('team/repo',{...claim,state:'released'},issue,{...pull,state:'MERGED'}).state,'MERGED')
  assert.equal(projectIssue('team/repo',{...claim,expiresAt:20000},issue,pull).state,'Lease expired')
})

test('an unavailable issue batch retains the ledger and later verified issues',async()=>{
  const files=Array.from({length:21},(_,i)=>({name:(i+1)+'.json',oid:(i+1).toString(16).padStart(40,'0'),type:'blob'}))
  let batches=0
  const result=await readTeamProgress('team/repo',async args=>{
    const query=args.find(a=>a.startsWith('query='))!
    const fields:Record<string,unknown>={nameWithOwner:'Team/Repo'}
    if (query.includes('ref(qualifiedName:')) fields.ref={target:{oid}}
    else if (query.includes('... on Tree')) fields.object={__typename:'Tree',entries:files}
    else if (query.includes(':object(oid:')) {
      for (const [,key,sha] of query.matchAll(/(c\d+):object\(oid:"([a-f0-9]+)"\)/g)) {
        const text=JSON.stringify({...claim,issue:parseInt(sha,16),repository:'team/repo',installation:'host',execution:'run'})
        fields[key]={oid:sha,byteSize:text.length,isTruncated:false,text}
      }
    } else {
      if (++batches===1) throw new Error('temporarily unavailable')
      const number=Number(/i0:issue\(number:(\d+)\)/.exec(query)![1])
      fields.i0={number,title:'Retained issue'}
      fields.p0=pull
    }
    return JSON.stringify({data:{repository:fields}})
  })
  assert.equal(result.tasks.length,1)
  assert.equal(result.tasks[0].state,'CI pending')
  assert.equal(result.partial,true)
  assert.equal(result.ledger.claims.length,21)
  assert.equal(result.ledger.partial,false)
})

test('team pipeline resolves a released issue against actual GitHub PR state in a bounded batch',async()=>{
  const repos = [
    {ref:{target:{oid}}},
    {object:{__typename:'Tree',entries:[{name:'3.json',type:'blob',oid}]}},
    {c0:{oid,isTruncated:false,byteSize:350,text:JSON.stringify({...claim,state:'released',repository:'team/repo',installation:'station',execution:'abc'})}},
    {nameWithOwner:'Team/Repo',i0:issue,p0:{...pull,state:'MERGED'}}
  ]
  const result = await readTeamProgress('team/repo',async args=>{
    assert.ok(args.some(a=>a.startsWith('query=query(')))
    return JSON.stringify({data:{repository:{nameWithOwner:'Team/Repo',...repos.shift()}}})
  })
  assert.equal(repos.length,0)
  assert.equal(result.partial,false)
  assert.equal(result.tasks[0].stage,'complete')
  assert.deepEqual(result.tasks[0].actions,[])
})

test('peer role and progress require the same live generation, heartbeat and PR head',async()=>{
  const heartbeatAt=Date.now()
  const record={...claim,heartbeatAt,expiresAt:heartbeatAt+600000,generation:2,execution:'run2',installation:'other',repository:'team/repo'}
  const sample={version:1,issue:3,generation:2,execution:'run2',at:heartbeatAt,head:oid,state:'REVIEWING',attempts:1,role:'reviewer',provider:'claude'}
  const effort={observedAt:heartbeatAt,completedUnits:1,remainingUnits:3,percentRemaining:75}
  const gitBlobId=(value:string)=>createHash('sha1').update('blob '+Buffer.byteLength(value)+'\0'+value).digest('hex')
  async function observeStage(delta:object,options:{
    pr?:typeof pull|null; prNumber?:number; legacy?:boolean; absent?:boolean; reported?:typeof effort; eta?:unknown; effortState?:unknown
  }={}) {
    const {pr=pull,prNumber=8,legacy,absent,reported=effort,eta=heartbeatAt+60_000,effortState}=options
    const frame={...sample,...delta}
    const current=JSON.stringify(frame,null,2)+'\n'
    const stageText=legacy ? JSON.stringify(frame) : current
    const results=[
      {ref:{target:{oid}}},
      {object:{__typename:'Tree',entries:[{name:'3.json',type:'blob',oid}]}},
      {c0:{oid,isTruncated:false,byteSize:400,text:JSON.stringify({...record,pr:prNumber || undefined})}},
      {i0:issue,p0:pr,s0:{oid:gitBlobId(stageText),isTruncated:false,byteSize:300,text:stageText},
        e0:absent ? null : {isTruncated:false,byteSize:300,text:JSON.stringify({version:1,stageOid:gitBlobId(current),effort:reported,eta,effortState})}}
    ]
    return (await readTeamProgress('Team/Repo',async args=>{
      const query=args.find(a=>a.startsWith('query='))!
      if(query.includes('e0:object')) assert.ok(query.includes(oid+':progress/3.json') && query.includes(oid+':progress/3.effort.json'))
      return JSON.stringify({data:{repository:{nameWithOwner:'Team/Repo',...results.shift()}}})
    })).tasks[0]
  }
  const ok=await observeStage({})
  assert.equal(ok.state,'REVIEWING')
  assert.equal(ok.role,'reviewer')
  assert.deepEqual(ok.effort,effort)
  assert.equal(ok.eta,heartbeatAt+60_000)
  for(const eta of ['tomorrow',heartbeatAt-1000,heartbeatAt+10*86400_000]) {
    const row=await observeStage({},{eta})
    assert.deepEqual(row.effort,effort)
    assert.equal(row.eta,undefined)
  }
  for (const effortState of ['last-known','paused']) {
    const retained=await observeStage({},{effortState})
    assert.deepEqual(retained.effort,effort)
    assert.equal(retained.effortState,effortState)
    assert.equal(retained.eta,undefined)
  }
  const absent=await observeStage({},{absent:true})
  assert.equal(absent.effort,undefined)
  assert.equal(absent.eta,undefined)
  // The legacy writer omits the effort sibling and rewrites its v1 stage in the same second.
  const replaced = await observeStage({},{legacy:true})
  assert.equal(replaced.effort,undefined)
  assert.equal(replaced.eta,undefined)
  assert.equal(replaced.state,'REVIEWING')
  const corrupt = await observeStage({},{reported:{...effort,percentRemaining:0}})
  assert.equal(corrupt.effort,undefined)
  assert.equal(corrupt.state,'REVIEWING')
  assert.equal(ok.agent,'claude')
  assert.equal(ok.retries,1)
  assert.ok(ok.validation.includes('Checks pending'))
  const merged=await observeStage({},{pr:{...pull,state:'MERGED'}})
  assert.equal(merged.state,'MERGED')
  assert.equal(merged.agent,undefined)
  assert.equal(merged.role,undefined)
  assert.equal(merged.effort,undefined)
  assert.equal((await observeStage({state:'MERGING'})).state,'CI pending')
  assert.equal((await observeStage({},{pr:null,prNumber:0})).state,'Claimed')
  for(const delta of [{generation:1},{execution:'old'},{at:heartbeatAt-1},{head:'d'.repeat(40)},{state:'MERGED'}]) {
    const row=await observeStage(delta)
    assert.equal(row.state,'CI pending')
    assert.equal(row.stage,'ci')
    assert.equal(row.effort,undefined)
    assert.equal(row.eta,undefined)
  }
})

test('managed activity uses verified issue, claim and pull evidence across lease renewals',()=>{
  const updatedIssue={...issue,updatedAt:'2025-01-01T00:00:00Z'}
  const updatedPull={...pull,updatedAt:'2025-01-02T00:00:00Z'}
  const owner={...claim,claimedAt:8000}
  assert.equal(projectIssue('team/repo',claim,issue).activityAt,undefined)
  assert.equal(projectIssue('team/repo',owner,issue).activityAt,8000)
  for (const heartbeatAt of [9000,12000]) {
    assert.equal(projectIssue('team/repo',{...owner,heartbeatAt},updatedIssue,updatedPull).activityAt,Date.parse(updatedPull.updatedAt))
    assert.equal(projectIssue('team/repo',owner,updatedIssue,{...updatedPull,isCrossRepository:true}).activityAt,Date.parse(updatedIssue.updatedAt))
  }
})
