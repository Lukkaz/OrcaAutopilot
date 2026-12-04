import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'
import { githubRead } from './policy.ts'
import { parseIssueOwnership, type IssueOwnership } from './issue-ownership.ts'
import { parseWorkflowLabels, type WorkflowLabels } from './labels.ts'
import type { MergePolicy } from './merge'
import type { RoleAgents, Role } from './metadata'

type GuardedQueue = Pick<MergePolicy,'checks'|'humanReviewers'>

export interface TeamConfig {
  branchPrefix?: 'story/'
  issueOwnership?: IssueOwnership
  requireDisjointPaths: boolean
  workflowLabels?: WorkflowLabels
  roleAgents?: RoleAgents
  guardedQueue?: GuardedQueue
  readyLabel: string
  requiredChecks: string[]
  sensitivePaths: string[]
  maxRemediations: number
  agent: 'codex' | 'claude'
}

const oid = /^[a-f0-9]{40}$/
const maxBytes = 16 * 1024
const keys = new Set(['schemaVersion', 'readyLabel', 'requiredChecks', 'sensitivePaths', 'maxConcurrency', 'maxRemediations', 'agent','guardedQueue','roleAgents','providerCaps','workflowLabels','requireDisjointPaths','issueOwnership','branchPrefix'])

function invalid(field: string): never {
  throw new Error('Invalid .autopilot/config.json ' + field)
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('object')
  return value as Record<string, unknown>
}

function name(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string' || !value.length || value.length > limit ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) invalid(field)
  return value
}

function names(value: unknown, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) invalid(field)
  const items = value.map(item => name(item, field, 255))
  if (new Set(items).size !== items.length) invalid(field)
  return items
}

function integer(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalid(field)
  return value
}

function queueConfig(value: unknown, requiredChecks: string[]): GuardedQueue {
  const q = object(value)
  if (Object.keys(q).some(k=>!['checks','humanReviewers'].includes(k))) invalid('guardedQueue property')
  const humanReviewers = names(q.humanReviewers,'guardedQueue.humanReviewers').map(n=>n.toLowerCase())
  if (!humanReviewers.length || new Set(humanReviewers).size!==humanReviewers.length ||
      humanReviewers.some(n=>!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(n))) invalid('guardedQueue.humanReviewers')
  if (!Array.isArray(q.checks) || !q.checks.length || q.checks.length>100) invalid('guardedQueue.checks')
  const checks = q.checks.map(raw=>{
    const check = object(raw)
    if (Object.keys(check).some(k=>!['name','appId','workflowId'].includes(k))) invalid('guardedQueue.checks property')
    const appId = integer(check.appId,1,Number.MAX_SAFE_INTEGER,'guardedQueue.checks.appId')
    if (appId===15368 && check.workflowId===undefined) invalid('GitHub Actions requires workflowId')
    return {name:name(check.name,'guardedQueue.checks.name',255),appId,
      ...(check.workflowId===undefined ? {} : {workflowId:integer(check.workflowId,1,Number.MAX_SAFE_INTEGER,'guardedQueue.checks.workflowId')})}
  })
  const trusted = new Set(checks.map(c=>c.name))
  if (trusted.size!==checks.length || requiredChecks.some(n=>!trusted.has(n))) invalid('guardedQueue.checks must identify each required check')
  return {checks,humanReviewers}
}

export function parseConfig(input: unknown): TeamConfig {
  const data = object(input)
  if (Object.keys(data).some(k => !keys.has(k))) invalid('unknown property')
  if ('schemaVersion' in data && data.schemaVersion !== 1) invalid('schemaVersion')
  if ('branchPrefix' in data && data.branchPrefix !== 'story/') invalid('branchPrefix (expected story/)')
  if ('requireDisjointPaths' in data && typeof data.requireDisjointPaths !== 'boolean') invalid('requireDisjointPaths')
  const sensitivePaths = names(data.sensitivePaths, 'sensitivePaths')
  for (const path of sensitivePaths) {
    if (!path.split('/').every(part => /^[a-zA-Z0-9._ -]+$/.test(part) && part === part.trim() && part !== '.' && part !== '..')) {
      invalid('sensitivePaths (use literal repository-relative paths)')
    }
  }
  const agent = data.agent === undefined ? 'codex' : data.agent
  if (agent !== 'codex' && agent !== 'claude') invalid('agent')
  const requiredChecks = names(data.requiredChecks, 'requiredChecks')
  const readyLabel = name(data.readyLabel === undefined ? 'ai:ready' : data.readyLabel, 'readyLabel', 50)
  const queue = data.guardedQueue === undefined ? undefined : queueConfig(data.guardedQueue,requiredChecks)
  const roleAgents: RoleAgents = {}
  for (const [role,value] of Object.entries(data.roleAgents === undefined ? {} : object(data.roleAgents))) {
    if (!['implementation','review','remediation'].includes(role) || (value !== 'codex' && value !== 'claude')) invalid('roleAgents')
    roleAgents[role as Role] = value
  }
  return {
    requireDisjointPaths: data.requireDisjointPaths === true,
    ...(data.branchPrefix === 'story/' ? {branchPrefix:data.branchPrefix} : {}),
    ...(data.roleAgents !== undefined ? {roleAgents} : {}),
    ...(queue ? {guardedQueue:queue} : {}),
    readyLabel,
    ...(data.issueOwnership === undefined ? {} : {issueOwnership:parseIssueOwnership(data.issueOwnership,readyLabel)}),
    ...(data.workflowLabels===undefined ? {} : {workflowLabels:parseWorkflowLabels(data.workflowLabels,readyLabel)}),
    requiredChecks: queue ? queue.checks.map(c=>c.name) : requiredChecks,
    sensitivePaths,
    maxRemediations: integer(data.maxRemediations === undefined ? 3 : data.maxRemediations, 0, 3, 'maxRemediations'),
    agent
  }
}

async function entry(read: typeof githubRead, repository: string, tree: string, path: string, mode: string, type: string) {
  const result = object(await read(repository, 'git/trees/' + tree))
  if (result.sha !== tree || result.truncated !== false || !Array.isArray(result.tree)) invalid('incomplete Git tree')
  const matches = result.tree.map(object).filter(row => {
    if (typeof row.path !== 'string' || !row.path.length) invalid('invalid Git tree entry')
    return row.path === path
  })
  if (!matches.length) return undefined
  const row = matches[0]
  if (matches.length !== 1 || row.type !== type || row.mode !== mode || typeof row.sha !== 'string' || !oid.test(row.sha)) {
    invalid('unexpected Git entry for ' + path)
  }
  return row.sha
}

/** The caller supplies the resolved default-branch commit, never a PR head. */
export async function readConfigRecord(repository: string, baseSha: string, read: typeof githubRead = githubRead) {
  if (!oid.test(baseSha)) invalid('base commit')
  const commit = object(await read(repository, 'git/commits/' + baseSha))
  const root = object(commit.tree).sha
  if (commit.sha !== baseSha || typeof root !== 'string' || !oid.test(root)) invalid('Git commit response')
  const dir = await entry(read, repository, root, '.autopilot', '040000', 'tree')
  if (!dir) return {exists:false, policy:parseConfig({})}
  const file = await entry(read, repository, dir, 'config.json', '100644', 'blob')
  if (!file) return {exists:false, policy:parseConfig({})}
  const blob = object(await read(repository, 'git/blobs/' + file))
  if (blob.sha !== file || blob.encoding !== 'base64' || typeof blob.content !== 'string' ||
      typeof blob.size !== 'number' || !Number.isInteger(blob.size) || blob.size < 1 || blob.size > maxBytes) invalid('Git blob')
  const encoded = blob.content.replace(/[\r\n]/g, '')
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length !== blob.size || bytes.toString('base64') !== encoded) invalid('Git blob encoding')
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    invalid('UTF-8 JSON')
  }
  return {exists:true, policy:parseConfig(parsed)}
}
export async function readConfig(repository: string, baseSha: string, read: typeof githubRead = githubRead): Promise<TeamConfig> {
  return (await readConfigRecord(repository,baseSha,read)).policy
}
