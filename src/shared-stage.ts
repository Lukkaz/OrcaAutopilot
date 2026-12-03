import type { PipelineConfig, PipelineTask } from './pipeline'
import { provider } from './metadata.ts'
import { workflowState, type WorkflowState } from './workflow.ts'
import { parseEffortEstimate, parseReportedEffort } from './effort.ts'
import type { ReportedEffort } from './protocol'

export type StageSample = {state:WorkflowState; attempts:number; role?:'author'|'reviewer'; provider?:'codex'|'claude'; head?:string; effort?:ReportedEffort}
export type SharedStage = StageSample & {version:1; issue:number; generation:number; execution:string; at:number}
type ClaimIdentity = Pick<SharedStage,'issue'|'generation'|'execution'> & {heartbeatAt:number}
const states = new Set<WorkflowState>(['DISCOVERED','QUEUED','CLAIMED','PROVISIONING','IMPLEMENTING','IMPLEMENTATION_VALIDATION',
  'PR_CREATED','REVIEWING','CI_PENDING','REMEDIATION_REQUIRED','REMEDIATING','READY_TO_MERGE','MERGING','MERGED',
  'CLEANUP_PENDING','COMPLETE','BLOCKED','FAILED','CANCELLED','RECOVERY_REQUIRED'])
const fields = new Set(['version','issue','generation','execution','at','state','attempts','role','provider','head','effort'])

/** Assignment IDs also bind private completion receipts. Only the four numeric fields leave the local journal. */
export function taskEffort(t:PipelineTask, now=Date.now()):ReportedEffort|undefined {
  const a=t.assignment
  if (!a || !t.effort || t.paused || t.pending || t.retryWait || !a.startedAt || a.deadline<=now ||
      !((t.phase==='working' && a.role==='author' && t.workspace===a.workspace && (!t.head || t.head===a.startHead)) ||
        (t.phase==='reviewing' && a.role==='reviewer' && t.head===a.startHead && t.reviewWorkspaces?.some(
          w=>w.head===t.head && w.workspace===a.workspace && !!w.terminal && w.terminal===t.reviewer)))) return
  const e=parseEffortEstimate(t.effort,a.id)
  if (!e || e.observedAt<a.startedAt-1000 || e.observedAt>now+1000 || now-e.observedAt>15*60_000) return
  return {completedUnits:e.completedUnits,remainingUnits:e.remainingUnits,percentRemaining:e.percentRemaining,observedAt:e.observedAt}
}

export function parseSharedStage(raw:unknown, claim:ClaimIdentity): SharedStage | undefined {
  if (!raw || typeof raw!=='object' || Array.isArray(raw) || Object.keys(raw).some(k=>!fields.has(k))) return
  const s = raw as SharedStage
  if (s.version!==1 || !Number.isSafeInteger(s.issue) || s.issue<1 || s.issue!==claim.issue ||
      !Number.isSafeInteger(s.generation) || s.generation<1 || s.generation!==claim.generation ||
      typeof s.execution!=='string' || !/^[a-zA-Z0-9_.-]{1,160}$/.test(s.execution) || s.execution!==claim.execution ||
      !Number.isSafeInteger(s.at) || s.at<=0 || s.at!==claim.heartbeatAt || !states.has(s.state) ||
      !Number.isSafeInteger(s.attempts) || s.attempts<0 ||
      (s.role!==undefined && s.role!=='author' && s.role!=='reviewer') ||
      (s.provider!==undefined && s.provider!=='codex' && s.provider!=='claude') ||
      (s.head!==undefined && (typeof s.head!=='string' || !/^[a-f0-9]{40}$/.test(s.head)))) return
  if (s.effort === undefined) return s
  const {effort,...stage} = s
  const valid = parseReportedEffort(effort)
  // A missing or invalid optional reading must never deny a regular heartbeat or verified workflow stage.
  if (!valid || !s.head || valid.observedAt>s.at+60_000 || s.at-valid.observedAt>15*60_000 ||
      !((s.role==='author' && (s.state==='IMPLEMENTING' || s.state==='REMEDIATING')) ||
        (s.role==='reviewer' && s.state==='REVIEWING'))) return stage
  return {...stage,effort:valid}
}

export function stageSample(config:PipelineConfig, task:PipelineTask):StageSample {
  const sample:StageSample = {state:workflowState(task),attempts:task.attempts}
  if (task.phase==='working' || task.phase==='reviewing') {
    sample.role = task.phase==='reviewing' ? 'reviewer' : 'author'
    const agent = provider(config,task,sample.role==='reviewer' ? 'review' : task.attempts ? 'remediation' : 'implementation')
    if (agent==='codex' || agent==='claude') sample.provider = agent
  }
  const head = task.head ?? task.authoredHead ?? task.assignment?.startHead
  if (head && /^[a-f0-9]{40}$/.test(head)) sample.head = head
  const effort = taskEffort(task)
  if (effort && sample.head) sample.effort=effort
  return sample
}

export type StageAttempt = {execution:string; generation:number; time:number; failures?:number; sent?:string}
export function stageDue(claim:ClaimIdentity, sample:StageSample, prior:StageAttempt|null, now:number) {
  const delay = 30_000 * 2 ** Math.min(4,Math.max(0,(prior?.failures ?? 0)-1))
  return !prior || prior.generation!==claim.generation || prior.execution!==claim.execution ||
    (prior.sent!==JSON.stringify(sample) && now-prior.time>=delay)
}
