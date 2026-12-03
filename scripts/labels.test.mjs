import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { labels } from './labels.mjs'

test('preview needs no network and grants require matching repository, names and local opt-in',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'orca-labels-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const config=join(dir,'config.json'), grant=join(dir,'grant.json')
  const forbidden=()=>{throw Error('unexpected GitHub call')}
  const invoke=(args,lookup=forbidden)=>labels(args,lookup,()=>grant)
  const defaults=await invoke(['plan','ORG/REPO'])
  assert.equal(defaults.enabledInConfig,false)
  await writeFile(config,JSON.stringify({workflowLabels:{review:'reviewing'}}))
  const plan=await invoke(['plan','org/repo',config])
  await assert.rejects(invoke(['authorize','org/repo',defaults.digest,config]),/matching opt-in/)
  await assert.rejects(invoke(['authorize','org/other',plan.digest,config]),/matching opt-in/)
  await invoke(['authorize','org/repo',plan.digest,config],()=>({id:'R_1',nameWithOwner:'Org/Repo'}))
  assert.deepEqual(JSON.parse(await readFile(grant)),{repository:'org/repo',repositoryId:'R_1',digest:plan.digest})
  await invoke(['disable','org/repo'])
  await assert.rejects(readFile(grant),{code:'ENOENT'})
})
