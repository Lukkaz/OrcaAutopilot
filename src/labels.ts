import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { PipelineRun, PipelineTask } from './pipeline'
import type { Claim, GitHub } from './github'

const defaults = {
  backlog:'ai:backlog',working:'ai:working',review:'ai:review',blocked:'ai:blocked',
  approved:'ai:approved',complete:'ai:complete',failed:'ai:failed'
}
export type WorkflowLabels = typeof defaults
export function parseWorkflowLabels(input: unknown, ready: string): WorkflowLabels {
  if(!input || typeof input!=='object' || Array.isArray(input) ||
    Object.keys(input).some(k=>!Object.hasOwn(defaults,k))) throw new Error('Invalid workflowLabels mapping')
  const names={...defaults,...input}
  const all=[ready,...Object.values(names)]
  if(all.some(n=>typeof n!=='string' || !n.trim() || n.trim()!==n || n.length>50 || /[\x00-\x1f\x7f]/.test(n)) ||
    new Set(all.map(n=>n.toLowerCase())).size!==all.length) throw new Error('Invalid or overlapping workflowLabels and readyLabel')
  return names
}
export function labelPlan(repository: string,ready: string,labels: WorkflowLabels) {
  if(!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repository) || ['.','..'].includes(repository.split('/')[1])) throw new Error('Invalid repository')
  const names=parseWorkflowLabels(labels,ready)
  const definitions={ready,...names}
  const scope=repository.toLowerCase()
  const digest=createHash('sha256').update(JSON.stringify([scope,definitions])).digest('hex')
  return {repository:scope,definitions,digest}
}
export function consentPath(repository: string) {
  return join(homedir(),'.orca-autopilot','labels',Buffer.from(repository.toLowerCase()).toString('base64url')+'.json')
}
export async function labelConsent(repository: string,digest: string): Promise<string | undefined> {
  try {
    const record=JSON.parse(await readFile(consentPath(repository),'utf8'))
    if(record.repository===repository.toLowerCase() && record.digest===digest && typeof record.repositoryId==='string' && record.repositoryId)
      return record.repositoryId
  } catch(error) {
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw new Error('Cannot verify local label permission')
  }
}
export function taskLabel(task: PipelineTask): keyof WorkflowLabels | undefined {
  if(task.paused) return 'blocked'
  switch(task.phase) {
    case 'implement': case 'working': case 'pull': case 'remediate': return 'working'
    case 'review': case 'reviewing': case 'checks': return 'review'
    case 'approval': case 'merge': case 'cleanup': return 'approved'
    case 'blocked': return task.failure ? 'failed' : 'blocked'
    case 'complete': return 'complete'
    default: return undefined
  }
}

export async function reconcileWorkflowLabels(
  gh: GitHub, run: PipelineRun, installation: string, ready: string, mapping: WorkflowLabels,
  get:<T>(key:string)=>Promise<T|null>, set:(key:string,value:unknown)=>Promise<unknown>,
  currentDigest:()=>Promise<string|undefined>, log:(message:string)=>void
) {
  const plan=labelPlan(gh.repository,ready,mapping)
  const repoId=await labelConsent(gh.repository,plan.digest)
  if (!repoId) return
  let checkedPolicy=false
  for (const t of run.tasks) {
    const stage=taskLabel(t)
    if(!stage) continue
    const key='workflowLabel.'+run.config.id+'.'+t.number, scope=plan.digest+'.'+stage
    const last=await get<{scope:string;next:number}>(key)
    if(last?.scope===scope && last.next>Date.now()) continue
    await set(key,{scope,next:Date.now()+60_000})
    const local=await get<Claim>('claim.'+t.number)
    if(local?.execution!==run.config.id+'-'+t.number || local.installation!==installation) continue
    if(!checkedPolicy) {
      if(await currentDigest()!==plan.digest) return
      checkedPolicy=true
    }
    const verify=async()=>{
      if(await labelConsent(gh.repository,plan.digest)!==repoId) throw new Error('Label authorization changed')
      if(t.phase==='complete') {
        const remote=await gh.readClaim(t.number)
        if(remote?.state!=='released' || remote.execution!==local.execution || remote.generation!==local.generation ||
           remote.installation!==local.installation) throw new Error('Final claim identity changed')
      } else await gh.verify(local)
    }
    try {
      await verify()
      await gh.syncWorkflowLabel(t.number,repoId,ready,mapping,stage,verify)
      await set(key,{scope,next:Date.now()+15*60_000})
    } catch { log('Workflow label update deferred for issue #'+t.number) }
  }
}
