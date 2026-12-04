export interface IssueOwnership {
  requiredLabel: string
  blockedLabels: string[]
  requireSoleAssignee: boolean
}

export function parseIssueOwnership(input: unknown, readyLabel: string): IssueOwnership {
  function invalid(): never { throw new Error('Invalid .autopilot/config.json issueOwnership') }
  function validLabel(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 50 &&
      value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !['requiredLabel','blockedLabels','requireSoleAssignee'].includes(k))) invalid()
  const {requiredLabel, blockedLabels, requireSoleAssignee} = input as Record<string,unknown>
  if (!validLabel(requiredLabel) || !Array.isArray(blockedLabels) || blockedLabels.length > 100 ||
      !blockedLabels.every(validLabel) || typeof requireSoleAssignee !== 'boolean') invalid()
  const blocked = new Set(blockedLabels.map(label => label.toLowerCase()))
  if (blocked.size !== blockedLabels.length || blocked.has(requiredLabel.toLowerCase()) || blocked.has(readyLabel.toLowerCase())) invalid()
  return {requiredLabel,blockedLabels:[...blockedLabels],requireSoleAssignee}
}

export function verifyIssueOwnership(policy: IssueOwnership, viewer: string,
  issue: {labels: {name:string}[]; assignees?: {login:string}[]}) {
  const labels = new Set(issue.labels.map(label => label.name.toLowerCase()))
  if (!labels.has(policy.requiredLabel.toLowerCase())) throw new Error('Issue requires label ' + policy.requiredLabel)
  const blocked = policy.blockedLabels.find(label => labels.has(label.toLowerCase()))
  if (blocked) throw new Error('Issue reserved by label ' + blocked)
  if (policy.requireSoleAssignee && (!viewer || !Array.isArray(issue.assignees) || issue.assignees.length !== 1 ||
      issue.assignees[0]?.login?.toLowerCase() !== viewer.toLowerCase())) {
    throw new Error('Current GitHub user must be the sole issue assignee')
  }
}
