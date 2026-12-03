import { assert, test } from 'orca/testing'
import { inspectStudio } from './studio'
import { parseConfig } from './config'

const identity = {repositoryId:'repo1',viewerId:'user1',viewer:'dev',base:'main',sha:'a'.repeat(40)}
function fixture(branchProtected = true, hidden = false) {
  const records: Record<string,unknown> = {
    '': {node_id:'repo1',default_branch:'main',has_issues:true,archived:false},
    'branches/main': {name:'main',protected:branchProtected,commit:{sha:identity.sha}},
    'labels/ai%3Aready':{name:'ai:ready'},
    'rules/branches/main':[
      {type:'pull_request',parameters:{required_approving_review_count:1}},
      {type:'required_status_checks',parameters:{required_status_checks:[{context:'verify'}]}}
    ]
  }
  return {authority:async()=>identity,policy:async()=>({exists:true,policy:parseConfig({requiredChecks:['verify']})}),
    read:async<T>(_repo:string,path:string): Promise<T> => {
      if (!(path in records) || (hidden && path.includes('rules'))) throw new Error('unavailable')
      return records[path] as T
    }}
}
test('studio inspection binds repository identity, branch tip and configured checks',async()=>{
  const adapter=fixture()
  const report=await inspectStudio('ACME/repo','repo1',adapter)
  assert.equal(report.repository,'acme/repo')
  assert.equal(report.proposedConfig,undefined)
  assert.ok(report.findings.every(f=>f.status==='observed'))
  await assert.rejects(inspectStudio('acme/repo','another repository',adapter),/identity/)
  await assert.rejects(inspectStudio('acme/repo','repo1',{...adapter,authority:async()=>({...identity,sha:'b'.repeat(40)})}),/changed/)
})
test('absent shared config offers a conservative preview and an unreadable label remains unverified',async()=>{
  const adapter = fixture()
  const report = await inspectStudio('acme/repo','repo1',{...adapter,
    policy:async()=>({exists:false,policy:parseConfig({})}),
    read:async<T>(repo:string,path:string) => {
      if (path.startsWith('labels/')) throw new Error('unavailable')
      return adapter.read<T>(repo,path)
    }})
  assert.equal(parseConfig(JSON.parse(report.proposedConfig!)).maxConcurrency,1)
  assert.equal(report.findings.find(f=>f.label==='Plugin CI policy')?.status,'missing')
  assert.equal(report.findings.find(f=>f.label==='Issue intake')?.status,'unknown')
  const missing = await inspectStudio('acme/repo','repo1',{...adapter,read:async<T>(repo:string,path:string)=>{
    if (path.startsWith('labels/')) throw new Error('unavailable')
    if (path==='labels?per_page=100') return [] as T
    return adapter.read<T>(repo,path)
  }})
  assert.equal(missing.findings.find(f=>f.label==='Issue intake')?.status,'missing')
})
test('invisible rules and unprotected branches cannot report enforced supervised controls',async()=>{
  const hidden=await inspectStudio('acme/repo',undefined,fixture(true,true))
  assert.equal(hidden.findings.find(f=>f.label==='Required PR approval')?.status,'unknown')
  const unprotected=await inspectStudio('acme/repo',undefined,fixture(false))
  assert.equal(unprotected.findings.find(f=>f.label==='Required checks on GitHub')?.status,'missing')
})
