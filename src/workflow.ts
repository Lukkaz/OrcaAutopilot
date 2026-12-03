import type { PipelineTask } from './pipeline'

export type WorkflowState =
  | 'DISCOVERED' | 'QUEUED' | 'CLAIMED' | 'PROVISIONING' | 'IMPLEMENTING'
  | 'IMPLEMENTATION_VALIDATION' | 'PR_CREATED' | 'REVIEWING' | 'CI_PENDING'
  | 'REMEDIATION_REQUIRED' | 'REMEDIATING' | 'READY_TO_MERGE' | 'MERGING'
  | 'MERGED' | 'CLEANUP_PENDING' | 'COMPLETE' | 'BLOCKED' | 'FAILED'
  | 'CANCELLED' | 'RECOVERY_REQUIRED'

export function workflowState(t: PipelineTask): WorkflowState {
  switch (t.phase) {
    case 'queued': return t.pending ? 'PROVISIONING' : 'QUEUED'
    case 'implement': return 'PROVISIONING'
    case 'working': return t.attempts ? 'REMEDIATING' : 'IMPLEMENTING'
    case 'pull': return 'IMPLEMENTATION_VALIDATION'
    case 'review': return 'PR_CREATED'
    case 'reviewing': return 'REVIEWING'
    case 'checks': return 'CI_PENDING'
    case 'remediate': return 'REMEDIATION_REQUIRED'
    case 'approval': return t.submittedHead ? 'MERGING' : 'READY_TO_MERGE'
    case 'merge': return 'MERGING'
    case 'cleanup': return 'CLEANUP_PENDING'
    case 'complete': return 'COMPLETE'
    case 'blocked': return t.pending ? 'RECOVERY_REQUIRED' : t.failure ? 'FAILED' : 'BLOCKED'
    case 'cancelled': return 'CANCELLED'
  }
}

export function observe(t: PipelineTask, state: WorkflowState) {
  t.history ??= []
  if (t.history.at(-1)?.state !== state) {
    t.history.push({ state, at: new Date().toISOString() })
    if (t.history.length > 64) t.history.shift()
  }
}
