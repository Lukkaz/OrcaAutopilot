import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { checkPublication, readPublishedHead } from './publication'
import { GitHub, type Claim } from './github'

const base = 'a'.repeat(40), head = 'b'.repeat(40)
const claim = { repository:'team/repo', branch:'autopilot-2-abcd' } as Claim
test('seeds an execution ref with the base and then verifies branch protection', async () => {
  let seeded = false, verified = 0
  await checkPublication(claim,base,undefined,head,async () => {verified++},async args => {
    if (args.includes('graphql')) return JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},ref:null}}})
    if (args.includes('POST')) {
      assert.ok(args.includes('sha=' + base))
      seeded = true
      throw new Error('Simulated lost response')
    }
    assert.equal(seeded,true)
    return JSON.stringify({name:claim.branch,commit:{sha:base},protected:false})
  })
  assert.equal(verified,2)
})
test('blocks a protected, unknown or externally advanced publication target', async () => {
  for (const branch of [{protected:true,commit:{sha:base}},{commit:{sha:base}},{protected:false,commit:{sha:'c'.repeat(40)}}]) {
    await assert.rejects(() => checkPublication(claim,base,undefined,head,async () => {},async args =>
      args.includes('graphql') ? JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},ref:{target:{oid:base}}}}}) :
      JSON.stringify({name:claim.branch,...branch})),/protected, changed/)
  }
})

test('story publication binds the exact generated ref to the pinned convention, issue and execution',async()=>{
  const naming={branchPrefix:'story/' as const,id:'abcd',title:'My story'}
  const target={...claim,issue:2,execution:'abcd-2',branch:'story/2-my-story-abcd'}
  const ref='refs/heads/'+target.branch
  const calls:string[]=[]
  await checkPublication(target,base,undefined,head,async()=>{},async args=>{
    if(args.includes('graphql')){
      assert.ok(args.includes('ref='+ref))
      return JSON.stringify({data:{repository:{defaultBranchRef:{name:'main'},ref:null}}})
    }
    if(args.includes('POST')) assert.ok(args.includes('ref='+ref))
    calls.push(args[3])
    return JSON.stringify({name:target.branch,commit:{sha:base},protected:false})
  },naming)
  assert.deepEqual(calls,['repos/team/repo/git/refs','repos/team/repo/branches/story%2F2-my-story-abcd'])
  const unexpected=async()=>{throw Error('Unexpected GitHub call')}
  for(const wrong of [{branch:'story/2-other-abcd'},{issue:3},{execution:'other'},{branch:'main'},{branch:'story/../main'}])
    await assert.rejects(checkPublication({...target,...wrong},base,undefined,head,unexpected,unexpected,naming),/Invalid publication target/)
  await assert.rejects(checkPublication(target,base,undefined,head,unexpected,unexpected),/Invalid publication target/)
  await assert.rejects(checkPublication(target,base,undefined,head,unexpected,async()=>JSON.stringify({
    data:{repository:{defaultBranchRef:{name:target.branch},ref:null}}
  }),naming),/non-default/)
})

test('the verified published ref and the draft PR head use the full story name',async()=>{
  const target={...claim,branch:'story/2-my-story-abcd'}
  const expectedRef='refs/heads/'+target.branch
  const lookup=(ref:string,type:string)=>async <T>(repo:string,path:string)=>{
    assert.equal(repo,target.repository)
    assert.equal(path,'git/ref/heads/story/2-my-story-abcd')
    return {ref,object:{type,sha:head}} as T
  }
  assert.equal(await readPublishedHead(target,head,lookup(expectedRef,'commit')),head)
  await assert.rejects(readPublishedHead(target,head,lookup('refs/heads/main','commit')),/Published branch/)
  await assert.rejects(readPublishedHead(target,head,lookup(expectedRef,'tag')),/Published branch/)
  await assert.rejects(readPublishedHead(target,base,lookup(expectedRef,'commit')),/Published branch/)
  let posted=false
  const client=new GitHub(target.repository,async args=>{
    if(args[1]==='list'){
      assert.equal(args[args.indexOf('--head')+1],target.branch)
      return JSON.stringify(posted?[{number:4,headRefName:target.branch,baseRefName:'main',isCrossRepository:false}]:[])
    }
    assert.ok(args.includes('draft=true') && args.includes('head='+target.branch) && args.includes('base=main'))
    posted=true
    return '{}'
  })
  client.verify=async c=>c
  assert.equal((await client.createPr(target,'main','My story','Closes #2')).number,4)
})
