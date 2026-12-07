import { addPickerFolders } from './project-folders'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'
import { record } from './native-chat-focus'
import type { ProjectInventory } from './protocol'
import { display } from './worker-observability'

type Directory = { projects: ProjectInventory['projects']; partial: boolean }
type Query = (args: string[], timeout: number) => Promise<unknown>
const maxBytes = 48 * 1024
const scanTimeout = 5000
const cacheDuration = 60_000
const maxConcurrentServers = 4

const queryOrca: Query = async (args, timeout) => {
  const {stdout} = await promisify(execFile)(orcaExecutable(), [...args, '--json'], {
    windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8'
  })
  return JSON.parse(stdout)
}

function list(response: unknown, key: string) {
  const result = record(response) && response.ok === true && record(response.result) ? response.result : undefined
  const rows = result?.[key]
  if (!Array.isArray(rows)) throw new Error('Shared project directory unavailable.')
  return {rows: rows as unknown[], partial: result?.truncated === true || result?.partial === true ||
    (typeof result?.totalCount === 'number' && rows.length < result.totalCount)}
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value)
}

function name(value: unknown) {
  return typeof value === 'string' ? display(value, 120).trim() : ''
}

function repoHost(repo: Record<string, unknown>): string | null {
  const {executionHostId, connectionId} = repo
  if (executionHostId != null) {
    return typeof executionHostId === 'string' && executionHostId.trim() ? executionHostId : null
  }
  if (connectionId == null) return 'local'
  if (typeof connectionId !== 'string' || !connectionId.trim()) return null
  try { return 'ssh:' + encodeURIComponent(connectionId) }
  catch { return null } // Malformed Unicode in a legacy connection ID.
}

async function readDirectory(query: Query, now: () => number): Promise<Directory> {
  const deadline = now() + scanTimeout
  // The saved environment directory is local to the CLI. Its rows can include pairing
  // endpoints, so only pass the ID and display label on to the project lookup.
  const saved = list(await query(['environment', 'list'], scanTimeout), 'environments')
  let partial = saved.partial
  const servers = new Map<string, string>()
  for (const env of saved.rows) {
    const serverName = record(env) && name(env.name)
    if (!serverName || !validId(env.id) || env.id === 'local') { partial = true; continue }
    servers.set(env.id, serverName)
  }

  const listings = new Map<string, Directory['projects']>()
  const remaining = servers.entries()
  // Reserve time for later servers even when every request in the first batch times out.
  const batches = Math.max(1, Math.ceil(servers.size / maxConcurrentServers))
  const serverTimeout = Math.max(1, Math.floor((deadline - now()) / batches))
  async function readServer() {
    for (const [serverId, sharedServer] of remaining) {
      const timeout = Math.min(serverTimeout, deadline - now())
      if (timeout <= 0) { partial = true; return }
      try {
        const repos = list(await query(['repo', 'list', '--environment', serverId], timeout), 'repos')
        partial ||= repos.partial
        const rows: Directory['projects'] = []
        const folders:Parameters<typeof addPickerFolders>[0]=[]
        const seen = new Set<string>()
        for (const repo of repos.rows) {
          if (record(repo) && (repo.hiddenAt != null || repo.hidden === true)) continue
          const projectName = record(repo) && name(repo.displayName)
          if (!projectName || !validId(repo.id) ||
              (repo.kind != null && repo.kind !== 'git' && repo.kind !== 'folder')) {
            partial = true
            continue
          }
          if (seen.has(repo.id)) continue
          seen.add(repo.id)
          const project:Directory['projects'][number]={id:'paired:'+serverId+':'+repo.id,name:projectName,sharedServer,
            kind:repo.kind==='folder' ? 'folder' : 'git',local:false,hidden:false,
            workspaces:null,working:null,waiting:null,partial:true}
          rows.push(project)
          const host = repoHost(repo)
          if (host === null) partial = true
          folders.push({project, path: repo.path, host})
        }
        await addPickerFolders(folders)
        listings.set(serverId, rows)
      } catch { partial = true }
    }
  }
  await Promise.all(Array.from({length: Math.min(maxConcurrentServers, servers.size)}, readServer))

  const rows = Array.from(servers.keys()).flatMap(id => listings.get(id) ?? [])
  const retained = new Set<string>()
  let bytes = Buffer.byteLength(JSON.stringify({projects: [], partial: false}))
  // Give distinct picker entries the budget first. Restore directory order for the caller.
  for (const aliases of [false, true]) {
    for (const row of rows) {
      if (Boolean(row.pickerAliasOf) !== aliases) continue
      if (row.pickerAliasOf && !retained.has(row.pickerAliasOf)) continue
      const cost = Buffer.byteLength(JSON.stringify(row)) + (retained.size ? 1 : 0)
      if (bytes + cost > maxBytes) { partial = true; continue }
      bytes += cost
      retained.add(row.id)
    }
  }
  return {projects: rows.filter(row => retained.has(row.id)), partial}
}

export function createSharedProjectReader(query: Query = queryOrca, now: () => number = Date.now) {
  let cached: Directory | undefined
  let expires = 0
  let pending: Promise<Directory> | undefined
  return (fresh = false): Promise<Directory> => {
    if (pending) return pending
    if (!fresh && cached && now() < expires) return Promise.resolve(cached)
    pending = readDirectory(query, now)
      .catch((): Directory => ({projects: [], partial: true}))
      .then(value => {
        cached = value
        expires = now() + cacheDuration
        return value
      }).finally(() => { pending = undefined })
    return pending
  }
}
