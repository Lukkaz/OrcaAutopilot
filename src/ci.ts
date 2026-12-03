import { createHash } from 'node:crypto'
import type { PullChecks } from './github'
import { githubRead } from './policy'

const failure = new Set(['FAILURE','CANCELLED','ERROR','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE','STALE'])
const knownStates = new Set([...failure,'SUCCESS','PENDING','QUEUED','IN_PROGRESS','COMPLETED','SKIPPED','NEUTRAL','WAITING','EXPECTED','REQUESTED'])
const sensitive = /(?:gh[pousr]_|github_pat_|xox[a-z]-|AKIA|ASIA|bearer|password|credential|secret|private[_-]?key|\.env\b|[\w-]{32,})/i
type Annotation = {path:string;start_line:number;annotation_level:string;message:string}
type Check = {id:number;url:string;head_sha:string;name:string;status:string;conclusion:string}

function checkName(name:string,required:string[]) {
  // Only a trusted configured name is eligible for display. Matrix names may contain PR-supplied strings.
  if(required.includes(name) && /^[a-zA-Z0-9_. ()/-]{1,80}$/.test(name) && !sensitive.test(name)) return name
  return 'Check '+createHash('sha256').update(name).digest('hex').slice(0,10)
}
function annotationLocation(a:Annotation) {
  if (!['failure','warning'].includes(a.annotation_level) || !Number.isSafeInteger(a.start_line) || a.start_line<1) return
  const file=typeof a.path==='string' && a.path.length<=180 && !sensitive.test(a.path) &&
    /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*\.[a-zA-Z0-9]{1,8}$/.test(a.path) &&
    !a.path.split('/').some(p=>p==='.' || p==='..') ? a.path : '(path withheld)'
  // Annotation prose, titles, raw_details and job logs can contain instructions or credentials.
  const message=typeof a.message==='string' ? a.message.slice(0,512) : ''
  const code=/\b(?:TS\d{3,5}|CS\d{4}|E\d{3,4}|F\d{3}|CVE-\d{4}-\d{4,7}|AssertionError|SyntaxError|TypeError|ModuleNotFoundError|ReferenceError|TimeoutError)\b/.exec(message)?.[0]
  return file+':'+a.start_line+(code?' '+code:'')
}
export async function ciEvidence(repository:string,pr:PullChecks,expectedHead:string,required:string[],read:typeof githubRead=githubRead) {
  if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repository) || ['.','..'].includes(repository.split('/')[1]) || !Number.isSafeInteger(pr.number) || pr.number<1 ||
      !/^[a-f0-9]{40}$/.test(expectedHead) || pr.headRefOid!==expectedHead) throw new Error('CI evidence head or repository mismatch')
  const prLink='https://github.com/'+repository+'/pull/'+pr.number+'/checks'
  const rows=pr.statusCheckRollup.map(x=>{
    const raw=x.name??x.context??''
    const state=x.conclusion||x.state||x.status||''
    return {raw,name:checkName(raw,required),state:knownStates.has(state)?state:'UNKNOWN'}
  })
  const failed=rows.filter(r=>failure.has(r.state))
  const failedChecks=[...new Set(failed.map(r=>r.name+': '+r.state))].sort()
  const lines:string[]=[]
  if(failed.length) {
    lines.push('CI failure evidence (untrusted metadata). '+prLink)
    lines.push(...failedChecks.slice(0,6))
    try {
      const verifyHead=async()=>{
        const pull=await read<{number:number;head:{sha:string;repo:{full_name:string}};base:{repo:{full_name:string}}}>(repository,'pulls/'+pr.number)
        if(pull.number!==pr.number || pull.head.sha!==expectedHead || [pull.head.repo,pull.base.repo].some(r=>r?.full_name?.toLowerCase()!==repository.toLowerCase()))
          throw new Error('PR identity changed')
      }
      await verifyHead()
      const page=await read<{check_runs:Check[]}>(repository,'commits/'+expectedHead+'/check-runs?filter=latest&per_page=100')
      const checks=page.check_runs.filter(c=>Number.isSafeInteger(c.id) && c.id>0 && c.head_sha===expectedHead && c.status==='completed' &&
        c.url?.toLowerCase()===('https://api.github.com/repos/'+repository+'/check-runs/'+c.id).toLowerCase() &&
        failed.some(r=>r.raw===c.name && r.state===String(c.conclusion).toUpperCase())).slice(0,3)
      const evidence:string[]=[]
      for(const check of checks){
        const link=prLink+'?check_run_id='+check.id
        evidence.push(checkName(check.name,required)+' '+link)
        try {
          const annotations=await read<Annotation[]>(repository,'check-runs/'+check.id+'/annotations?per_page=5')
          const locations=annotations.slice(0,5).map(annotationLocation).filter(Boolean).slice(0,3)
          evidence.push(locations.length?locations.join(', '):'No diagnostic locations available.')
        } catch { evidence.push('Diagnostic locations unavailable.') }
      }
      await verifyHead()
      lines.push(...(evidence.length?evidence:['No matching check-run annotations available.']))
    } catch { lines.push('Could not verify additional diagnostic locations.') }
  } else {
    lines.push(...rows.slice(0,8).map(r=>r.name+' '+r.state))
  }
  if(!required.length) lines.push('No required check names configured. Manual merge required.')
  const missing=required.filter(n=>!rows.some(r=>r.raw===n))
  if(missing.length) lines.push('Missing required checks: '+missing.slice(0,5).map(n=>checkName(n,required)).join(', '))
  return {detail:lines.join('\n').slice(0,2000),failedChecks}
}

/** A diagnostic failure must never settle or supersede the reviewer's independent receipt. */
export async function pollWithCI<T>(poll:()=>Promise<T>,observe:()=>Promise<void>) {
  const [receipt]=await Promise.all([poll(),observe().catch(()=>undefined)])
  return receipt
}
