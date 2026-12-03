import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { designate, prepareDesignation } from './designate'

function fixture(){
  const repo='org/repo', time='2026-12-03T00:00:00Z'
  const issue={number:7,id:42,node_id:'I_7',title:'Implement greeting',body:'Full text\nSecond line',state:'open',
    repository_url:'https://api.github.com/repos/Org/Repo',labels:[] as {name:string}[]}
  const state={viewer:'alice',permission:'write',events:[] as Record<string,unknown>[],posts:0,adds:0,
    lost:false,afterPost:()=>{}}
  const run=async(args:string[])=>{
    const path=args[3]
    if(path==='user')return JSON.stringify({login:state.viewer})
    if(path.endsWith('/permission'))return JSON.stringify({permission:state.permission})
    if(path.endsWith('/labels/ready'))return '{"name":"ready","node_id":"L_1"}'
    if(path.endsWith('/issues/7'))return JSON.stringify(issue)
    if(path.endsWith('/timeline?per_page=100'))return JSON.stringify(state.events)
    if(path.endsWith('/comments')){
      state.posts++
      state.events.push({event:'commented',body:args.at(-1)!.slice(5),user:{login:state.viewer},created_at:time,updated_at:time})
      state.afterPost()
      if(state.lost) throw Error('comment response lost')
      return '{}'
    }
    if(path==='graphql'){
      assert.ok(args.includes('l=L_1'))
      assert.ok(args.includes('i=I_7'))
      state.adds++
      issue.labels.push({name:'ready'})
      state.events.push({id:33,event:'labeled',label:{name:'ready'},created_at:time,actor:{login:state.viewer}})
      if(state.lost)throw Error('label response lost')
      return '{}'
    }
    throw Error('Unexpected request '+path)
  }
  return {issue,state,prepare:()=>prepareDesignation(repo,7,'ready',run),apply:(digest:string)=>designate(repo,7,'ready',digest,run)}
}
test('full plain-text designation preview is read-only and rejects truncated or hidden content',async()=>{
  const f=fixture(), p=await f.prepare()
  assert.equal(p.title,f.issue.title)
  assert.equal(p.body,f.issue.body)
  assert.equal(p.maintainer,'alice')
  assert.match(p.digest,/^[a-f0-9]{64}$/)
  assert.equal(f.state.posts+f.state.adds,0)
  f.issue.body='a'.repeat(17*1024)
  await assert.rejects(f.prepare(),/full-preview/)
  f.issue.body='prefix\u202ehidden'
  await assert.rejects(f.prepare(),/full-preview/)
})
test('reconciles lost comment and label receipts and coalesces duplicate confirmations',async()=>{
  const f=fixture(), p=await f.prepare()
  f.state.lost=true
  await Promise.all([f.apply(p.digest),f.apply(p.digest)])
  assert.equal((await f.apply(p.digest)).alreadyDesignated,true)
  assert.equal(f.state.posts,1)
  assert.equal(f.state.adds,1)
})
test('reuses a valid pending maintainer attestation after restart',async()=>{
  const f=fixture(), p=await f.prepare(), time='2026-12-03T00:00:00Z'
  f.state.events.push({event:'commented',body:'Autopilot ready v1 '+p.digest,user:{login:'alice'},created_at:time,updated_at:time})
  assert.equal((await f.apply(p.digest)).alreadyDesignated,true)
  assert.equal(f.state.posts,0)
})
test('edits, account switches and permission revocation before labeling withhold designation',async()=>{
  for(const change of ['content','login','permission']){
    const f=fixture()
    f.issue.title+=' '+change
    const p=await f.prepare()
    f.state.afterPost=()=>{
      if(change==='content') f.issue.body+=' changed'
      if(change==='login') f.state.viewer='bob'
      if(change==='permission') f.state.permission='read'
    }
    await assert.rejects(f.apply(p.digest))
    assert.equal(f.state.adds,0)
  }
})
test('changed content or an existing unverifiable ready label cannot be designated by confirmation',async()=>{
  const f=fixture(), p=await f.prepare()
  f.issue.title+=' changed'
  await assert.rejects(f.apply(p.digest),/changed/)
  f.issue.title=p.title
  f.issue.labels.push({name:'ready'})
  await assert.rejects(f.apply(p.digest))
  assert.equal(f.state.posts+f.state.adds,0)
  assert.deepEqual(f.issue.labels,[{name:'ready'}])
})
