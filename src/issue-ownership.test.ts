import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { parseConfig } from './config'
import { designationDigest, verifyDesignation } from './policy'

const ownership = {requiredLabel:'studio', blockedLabels:['reserved'], requireSoleAssignee:true}

test('issue ownership requires an explicit, consistent label and assignee policy', () => {
  assert.equal(Object.hasOwn(parseConfig({}), 'issueOwnership'),false)
  assert.deepEqual(parseConfig({issueOwnership:ownership}).issueOwnership,ownership)
  for (const value of [null, {}, {...ownership,blockedLabels:null}, {...ownership,requireSoleAssignee:'false'},
    {...ownership,blockedLabels:['Reserved','reserved']}, {...ownership,blockedLabels:['STUDIO']},
    {...ownership,blockedLabels:['AI:READY']}, {...ownership,requiredLabel:' studio'}, {...ownership,unknown:true}]) {
    assert.throws(() => parseConfig({issueOwnership:value}), /issueOwnership/)
  }
})

test('a handoff changes which viewer passes the same attestation on the next exact issue read', async () => {
  const repo = 'team/repo'
  const issue = {number:17,id:112,title:'Scoped issue',body:'Implementation request',state:'open',
    labels:[{name:'ai:ready'},{name:'Studio'}],assignees:[{login:'ALICE'}]}
  const ready = {event:'labeled',label:{name:'ai:ready'},actor:{login:'maintainer'},created_at:'2026-12-03T01:00:00Z'}
  const comment = {event:'commented',user:{login:'maintainer'},created_at:ready.created_at,updated_at:ready.created_at,
    body:'Autopilot ready v1 '+designationDigest(repo,issue)}
  let permission = 'write'
  async function verify(viewer:string, requireSoleAssignee=true) {
    const calls:string[] = []
    const policy = parseConfig({issueOwnership:{...ownership,requireSoleAssignee}})
    try {
      await verifyDesignation(repo,17,issue,{viewer,policy},async <T>(repository:string,path:string) => {
        assert.equal(repository,repo)
        calls.push(path)
        if (path==='issues/17') return issue as T
        if (path==='issues/17/timeline?per_page=100') return [comment,ready] as T
        if (path==='collaborators/maintainer/permission') return {permission} as T
        throw new Error('Unexpected read')
      })
    } finally {
      assert.equal(calls.filter(path => path==='issues/17').length,1)
    }
  }
  await verify('alice')
  await assert.rejects(verify('bob'),/sole issue assignee/)
  issue.assignees = [{login:'bob'}]
  await verify('Bob')
  await assert.rejects(verify('alice'),/sole issue assignee/)
  issue.assignees.push({login:'alice'})
  await assert.rejects(verify('bob'),/sole issue assignee/)
  issue.assignees = []
  await assert.rejects(verify('bob'),/sole issue assignee/)
  await verify('bob',false)
  issue.labels.push({name:'RESERVED'})
  await assert.rejects(verify('bob',false),/reserved by label/)
  issue.labels = [{name:'ai:ready'}]
  await assert.rejects(verify('bob',false),/requires label/)
  issue.labels.push({name:'studio'})
  permission = 'read'
  await assert.rejects(verify('bob',false),/write permission/)
  permission = 'write'
  issue.body += ' changed'
  await assert.rejects(verify('bob',false),/digest comment/)
})
