import { test } from 'orca/testing'
import assert from 'node:assert/strict'
import { GitHub } from './github'
import { parseConfig } from './config'
import { labelPlan, parseWorkflowLabels } from './labels'

const mapping=parseWorkflowLabels({},'ai:ready')
test('workflow labels default off and opt-in plans cover ready without managing it',()=>{
  assert.equal(parseConfig({}).workflowLabels,undefined)
  assert.deepEqual(parseConfig({workflowLabels:{}}).workflowLabels,mapping)
  assert.throws(()=>parseConfig({workflowLabels:{blocked:'AI:READY'}}))
  assert.throws(()=>parseConfig({workflowLabels:{failed:'AI:BLOCKED'}}))
  assert.notEqual(labelPlan('team/repo','ai:ready',mapping).digest,labelPlan('team/other','ai:ready',mapping).digest)
})
test('projection edits only named status IDs and preserves ready and unrelated labels',async()=>{
  const current=new Map([['a','ai:ready'],['b','ai:working'],['c','priority']])
  const writes:string[]=[]
  const gh=new GitHub('team/repo',async args=>{
    const query=args.find(x=>x.startsWith('query='))!
    if(query.includes('query(')) return JSON.stringify({data:{repository:{id:'repo',label:{id:'d',name:'ai:review'},
      issue:{id:'issue',number:1,labels:{nodes:[...current].map(([id,name])=>({id,name})),pageInfo:{hasNextPage:false}}}}}})
    const id=args.find(k=>k.startsWith('label='))!.slice(6)
    const action=query.includes('addLabelsToLabelable')?'addLabelsToLabelable':'removeLabelsFromLabelable'
    if(action==='addLabelsToLabelable') current.set(id,'ai:review')
    else current.delete(id)
    writes.push(action+id)
    return JSON.stringify({data:{[action]:{labelable:{id:'issue'}}}})
  })
  const sync=(repoId:string,verify:()=>Promise<void>)=>gh.syncWorkflowLabel(1,repoId,'ai:ready',mapping,'review',verify)
  await assert.rejects(sync('other',async()=>{}))
  await assert.rejects(sync('repo',async()=>{throw Error('revoked')}))
  assert.equal(writes.length,0)
  await sync('repo',async()=>{})
  await sync('repo',async()=>{})
  assert.deepEqual(writes,['addLabelsToLabelabled','removeLabelsFromLabelableb'])
  assert.deepEqual([...current.keys()],['a','c','d'])
})
