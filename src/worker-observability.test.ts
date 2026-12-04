import { Buffer } from 'node:buffer'
import { assert, test } from 'orca/testing'
import type { DashboardSnapshot } from './protocol'
import { boundDashboard, displayBranch, readLedger } from './worker-observability'

test('ownership observations reject a repository mismatch even on an empty ledger',async()=>{
  await assert.rejects(readLedger('team/repo',async()=>JSON.stringify({data:{repository:{
    nameWithOwner:'team/previous',object:null
  }}})),/Ledger unavailable/)
})

test('reads 30 remote ownership records at immutable blob IDs in three requests', async () => {
  let calls = 0
  const files = Array.from({length:30},(_,i)=>({ name:(i+1)+'.json',oid:(i+1).toString(16).padStart(40,'0'),type:'blob' }))
  const result = await readLedger('team/repo', async args => {
    calls++
    if (calls===1) return JSON.stringify({data:{repository:{nameWithOwner:'Team/Repo',object:{__typename:'Tree',entries:files}}}})
    const fields: Record<string, unknown> = {}
    for (const match of args.find(a=>a.startsWith('query='))!.matchAll(/(c\d+):object\(oid:"([a-f0-9]+)"\)/g)) {
      const issue = parseInt(match[2],16)
      const text = JSON.stringify({repository:'team/repo',issue,developer:'dev',installation:'host-'+issue,
        execution:'run-'+issue,heartbeatAt:1000,expiresAt:3000,state:'active',branch:'story/'+issue})
      fields[match[1]] = {oid:match[2],byteSize:text.length,isTruncated:false,text}
    }
    return JSON.stringify({data:{repository:{nameWithOwner:'Team/Repo',...fields}}})
  })
  assert.equal(result.claims.length,30)
  assert.equal(result.claims[0].branch,'story/30')
  assert.equal(result.partial,false)
  assert.equal(calls,3)
})

test('branch projection preserves exact short names while dropping sensitive, oversized or path-bearing labels',()=>{
  assert.deepEqual(displayBranch('refs/heads/author/story'),{branch:'author/story'})
  for (const value of [null,42,'/private/work','C:/private/work','ghp_supersecret','x'.repeat(181)])
    assert.deepEqual(displayBranch(value),{})
})

test('30 busy agents fit in the panel event budget with redacted, bounded histories', () => {
  const secret = 'ghp_thisMustNeverReachThePanel'
  const long = secret + ' ' + 'ç§‘'.repeat(2048)
  const view: DashboardSnapshot = {revision:3, repositories:[],repositoryId:'project',onboarded:true,
    mode:'assisted',settingsEditable:false,status:'Running',controls:[],modes:[],
    audit:Array(50).fill(long),activity:Array(100).fill(long),permissions:[],readiness:[],
    tasks:Array.from({length:30},(_,i)=>({id:String(i+1),issue:'#'+(i+1),role:'author',stage:'active',title:long,
      state:'working',agent:'codex', workspace:'workspace-'+i,validation:long,activity:Array(100).fill(long),
      retries:2,actions:['pause'],dependencies:Array(9).fill('#123')})),
    ledger:{status:'current',claims:Array.from({length:30},(_,i)=>({issue:i+1,developer:'dev'+i,
      installation:'installation-'+i,execution:'execution-'+i,heartbeatAt:1000,expiresAt:2000,branch:'story/'+i}))}}
  const json = JSON.stringify(boundDashboard(view))
  const size = Buffer.byteLength(json)
  assert.equal(view.tasks.length,30)
  assert.equal(view.ledger?.claims.length,30)
  assert.equal(view.ledger?.claims[0].branch,'story/0')
  assert.equal(json.includes(secret),false)
  assert.ok(size < 128*1024)
  console.log('30-agent dashboard simulation: ' + size + ' UTF-8 bytes')
})

test('dashboard counts the full observed pipeline before display limits', () => {
  const view: DashboardSnapshot = {revision:1,repositories:[],repositoryId:'p',onboarded:true,mode:'assisted',
    settingsEditable:false,status:'Idle',resources:{assigned:0},readiness:[],permissions:[],
    controls:[],modes:[],audit:[],activity:[],tasks:Array.from({length:104},(_,i)=>({
      id:String(i+1),issue:'#'+(i+1),title:'Task',stage:i===103?'active':'queue',state:i===103?'CLEANUP_PENDING':'QUEUED',
      retries:0,validation:'',actions:[],dependencies:[],activity:[]
    }))}
  const result=boundDashboard(view)
  assert.equal(result.tasks.length,100)
  assert.deepEqual(result.totals,{queued:103,active:0,review:0,merged:1})
})
