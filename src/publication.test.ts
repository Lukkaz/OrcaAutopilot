import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { checkPublication } from './publication'
import type { Claim } from './github'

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
