import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { consentPath, labelPlan, parseWorkflowLabels } from '../src/labels.ts'

export async function labels(argv, lookup=repository=>JSON.parse(execFileSync('gh',
  ['repo','view','github.com/'+repository,'--json','id,nameWithOwner'],{encoding:'utf8',windowsHide:true,timeout:20000})), location=consentPath) {
  const [action,repository,...rest]=argv
  const usage='Use plan OWNER/REPO [CONFIG_FILE], authorize OWNER/REPO DIGEST CONFIG_FILE, or disable OWNER/REPO.'
  if(!repository) throw new Error(usage)
  const key=labelPlan(repository,'ai:ready',parseWorkflowLabels({},'ai:ready')).repository
  if(action==='disable' && !rest.length) {
    await rm(location(key),{force:true})
    return {repository:key,synchronization:'disabled'}
  }
  if(!((action==='plan' && rest.length<=1) || (action==='authorize' && rest.length===2))) throw new Error(usage)
  const file=action==='plan'?rest[0]:rest[1]
  const config=file?JSON.parse(await readFile(file,'utf8')):{}
  const ready=config.readyLabel??'ai:ready'
  const mapping=parseWorkflowLabels(config.workflowLabels===undefined?{}:config.workflowLabels,ready)
  const plan=labelPlan(key,ready,mapping)
  if(action==='plan') return {...plan,operation:'Preview only. Create missing repository labels after reviewing these names.',
    enabledInConfig:config.workflowLabels!==undefined}
  if(!config.workflowLabels || rest[0]!==plan.digest) throw new Error('Review the matching opt-in label plan first.')
  const info=await lookup(key)
  if(info.nameWithOwner?.toLowerCase()!==key || typeof info.id!=='string' || !info.id) throw new Error('GitHub repository identity unconfirmed.')
  const path=location(key), temp=path+'.'+randomUUID()
  await mkdir(dirname(path),{recursive:true,mode:0o700})
  try {
    await writeFile(temp,JSON.stringify({repository:key,repositoryId:info.id,digest:plan.digest}),{flag:'wx',mode:0o600})
    await rename(temp,path)
  } finally { await rm(temp,{force:true}) }
  return {repository:key,synchronization:'authorized',digest:plan.digest}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {console.log(JSON.stringify(await labels(process.argv.slice(2)),null,2))}
  catch(error){console.error(error.message);process.exitCode=1}
}
