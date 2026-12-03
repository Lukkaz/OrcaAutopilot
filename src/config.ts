import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'
import { githubRead } from './policy'

export interface TeamConfig {
  readyLabel: string
  requiredChecks: string[]
  sensitivePaths: string[]
  maxConcurrency: number
  maxRemediations: number
  agent: 'codex' | 'claude'
}

const oid = /^[a-f0-9]{40}$/
const maxBytes = 16 * 1024
const keys = new Set(['schemaVersion', 'readyLabel', 'requiredChecks', 'sensitivePaths', 'maxConcurrency', 'maxRemediations', 'agent'])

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

export function parseConfig(input: unknown): TeamConfig {
  const data = object(input)
  if (Object.keys(data).some(k => !keys.has(k))) invalid('unknown property')
  if ('schemaVersion' in data && data.schemaVersion !== 1) invalid('schemaVersion')
  const sensitivePaths = names(data.sensitivePaths, 'sensitivePaths')
  for (const path of sensitivePaths) {
    if (!path.split('/').every(part => /^[a-zA-Z0-9._ -]+$/.test(part) && part === part.trim() && part !== '.' && part !== '..')) {
      invalid('sensitivePaths (use literal repository-relative paths)')
    }
  }
  const agent = data.agent === undefined ? 'codex' : data.agent
  if (agent !== 'codex' && agent !== 'claude') invalid('agent')
  return {
    readyLabel: name(data.readyLabel === undefined ? 'ai:ready' : data.readyLabel, 'readyLabel', 50),
    requiredChecks: names(data.requiredChecks, 'requiredChecks'),
    sensitivePaths,
    maxConcurrency: integer(data.maxConcurrency === undefined ? 3 : data.maxConcurrency, 1, 30, 'maxConcurrency'),
    maxRemediations: integer(data.maxRemediations === undefined ? 1 : data.maxRemediations, 0, 3, 'maxRemediations'),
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
export async function readConfig(repository: string, baseSha: string, read: typeof githubRead = githubRead): Promise<TeamConfig> {
  if (!oid.test(baseSha)) invalid('base commit')
  const commit = object(await read(repository, 'git/commits/' + baseSha))
  const root = object(commit.tree).sha
  if (commit.sha !== baseSha || typeof root !== 'string' || !oid.test(root)) invalid('Git commit response')
  const dir = await entry(read, repository, root, '.autopilot', '040000', 'tree')
  if (!dir) return parseConfig({})
  const file = await entry(read, repository, dir, 'config.json', '100644', 'blob')
  if (!file) return parseConfig({})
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
  return parseConfig(parsed)
}
