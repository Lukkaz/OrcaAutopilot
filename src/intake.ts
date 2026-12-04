import { dependencies } from './policy'
import { metadata, taskOrder } from './metadata'
import { issueBranch, type PipelineIssue, type PipelineRun } from './pipeline'

type Candidate = {number: number; title: string; body: string}
export type IntakeClock = {next: number; failures: number}
export function nextScan(now: number, previous: IntakeClock | null, failed: boolean): IntakeClock {
  const failures = failed ? Math.min((previous?.failures ?? 0) + 1, 6) : 0
  return {failures, next: now + Math.min(15 * 60_000, 30_000 * 2 ** failures)}
}

/** Mutate the run only after discovery. The worker serializes dashboard actions and timer ticks. */
export async function ingest(run: PipelineRun, candidates: Candidate[],
  verify: (issue: Candidate) => Promise<void>, completed: (number: number) => Promise<boolean>) {
  const known = new Map(run.tasks.map(t => [t.number,t]))
  const proposed = new Map<number,PipelineIssue>()
  const resolved = new Map<number,Promise<boolean>>()
  let unavailable = false
  async function openDeps(body: string) {
    const outstanding = []
    for (const number of dependencies(body)) {
      if (known.get(number)?.phase === 'complete') continue
      if (!resolved.has(number)) resolved.set(number, completed(number))
      if (!await resolved.get(number)) outstanding.push(number)
    }
    return outstanding
  }
  for (const c of [...candidates].sort((a,b) => a.number-b.number)) {
    const task = known.get(c.number)
    if (task && (task.phase !== 'queued' || task.pending || !task.dependsOn.length)) continue
    try {
      if (task && (task.title !== c.title || (task.body ?? '') !== c.body)) continue
      await verify(c)
      const dependsOn = await openDeps(c.body)
      if (task) task.dependsOn = task.dependsOn.filter(n => dependsOn.includes(n))
      else proposed.set(c.number, {number:c.number,title:c.title,body:c.body,dependsOn,...metadata(c.body)})
    } catch (error) {
      // A single malformed or revoked issue must not starve unrelated work.
      if (/operation failed|timed out|rate limit|network|connectivity/i.test(String(error))) {
        unavailable = true
        if (/rate limit/i.test(String(error))) break
      }
    }
  }
  // Admit in dependency order. Missing and cyclic chains remain outside the run for the next scan.
  const admitted = new Set(known.keys())
  let changed = true
  while (changed) {
    changed = false
    for (const [number,issue] of proposed) {
      if (admitted.has(number) || !issue.dependsOn.every(n => admitted.has(n))) continue
      admitted.add(number)
      changed = true
      run.tasks.push({...issue, branch:issueBranch(run.config,issue),
        history:[{state:'DISCOVERED',at:new Date().toISOString()},{state:'QUEUED',at:new Date().toISOString()}],phase:'queued',attempts:0,activity:['queued'],terminals:[]})
    }
  }
  run.tasks.sort(taskOrder)
  if ((run.status === 'complete' || run.status === 'blocked') &&
      run.tasks.some(t => t.phase === 'queued' && !t.paused && !t.pending &&
        t.dependsOn.every(n => known.get(n)?.phase === 'complete'))) run.status = 'running'
  return unavailable
}
