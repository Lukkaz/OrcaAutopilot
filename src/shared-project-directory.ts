import { addPickerFolders } from './project-folders'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'
import { record } from './native-chat-focus'
import type { ProjectInventory, SharedWorkspaces } from './protocol'
import { display, displayBranch } from './worker-observability'

type Directory = { projects: ProjectInventory['projects']; partial: boolean }
type Query = (args: string[], timeout: number) => Promise<unknown>
type Folders = Parameters<typeof addPickerFolders>[0]
type Route = {environmentId: string; repoId: string; path: string}
type RouteHistory = {nextGeneration: string; generations: Map<string, string>}
const directoryRoutes = new WeakMap<Directory, ReadonlyMap<string, Route>>()
const workspaceReaders = new WeakMap<Route, () => Promise<SharedWorkspaces|null>>()

export function sharedProjectRoutes(directory: Directory): ReadonlyMap<string, Route> {
  return directoryRoutes.get(directory) ?? new Map()
}

// Only a live, verified directory can supply CLI selectors. The panel sends
// the opaque picker ID, never an environment, repository selector or path.
export async function readSharedWorkspaces(directory:Directory, projectId:string) {
  const route=directoryRoutes.get(directory)?.get(projectId)
  const read=route && workspaceReaders.get(route)
  return read ? read().catch(()=>null) : null
}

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
    if (executionHostId === 'local') return connectionId == null ? 'local' : null
    return typeof executionHostId === 'string' && /^(?:ssh|runtime):\S+$/.test(executionHostId) ? executionHostId : null
  }
  if (connectionId == null) return 'local'
  if (typeof connectionId !== 'string' || !connectionId.trim()) return null
  try { return 'ssh:' + encodeURIComponent(connectionId) }
  catch { return null } // Malformed Unicode in a legacy connection ID.
}

function routePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.includes('\0')) return false
  // The filesystem belongs to the server. Ambiguous //, device paths and parent traversal do not prove a checkout.
  if (value.startsWith('/') && !value.startsWith('//')) return !value.split('/').includes('..')
  if (!/^(?:[a-z]:[\\/]|\\\\(?![?.][\\/])[^\\/]+[\\/][^\\/]+)/i.test(value)) return false
  return !value.split(/[\\/]/).includes('..')
}

function pairingGeneration(env: Record<string, unknown>) {
  const timestamp = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
  return {
    created: timestamp(env.createdAt), revision: timestamp(env.pairingRevision),
    device: validId(env.pairedDeviceId) ? env.pairedDeviceId : null
  }
}

function projectedId(scope: string, repo: Record<string, unknown>, kind: string, host: string | null) {
  // Include the checkout even on singleton reads: the other host may only appear on a later refresh.
  const addedAt = Number.isSafeInteger(repo.addedAt) ? repo.addedAt : null
  const proof = host && routePath(repo.path) && JSON.stringify([scope, repo.id, addedAt, kind, host, repo.path])
  return 'paired:v2:' + (proof ? createHash('sha256').update(proof).digest('base64url') : randomUUID())
}

function listingRuntime(response: unknown) {
  const id = record(response) && record(response._meta) && response._meta.runtimeId
  // A running Orca process has a UUID. Local/forwarder envelope markers are not runtime identities.
  return typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : undefined
}

async function confirmsRuntime(query: Query, serverId: string, runtimeId: string, timeout: number) {
  if (timeout <= 0) return false
  try {
    const response = await query(['status', '--environment', serverId], timeout)
    if (!record(response) || response.ok !== true || !record(response.result) || listingRuntime(response) !== runtimeId) return false
    const {target, runtime} = response.result
    return record(target) && target.kind === 'environment' && target.environment === serverId &&
      record(runtime) && runtime.reachable === true && runtime.runtimeId === runtimeId
  } catch { return false }
}

async function workspacePreview(query:Query, route:Route, runtimeId:string, scope:string, id:string):Promise<SharedWorkspaces|null> {
  const target=['--environment',route.environmentId]
  const response=await query(['worktree','list',...target,'--repo','id:'+route.repoId,'--limit','40'],3000)
  if (listingRuntime(response)!==runtimeId || !record(response) || !record(response.result)) return null
  const hosts=response.result.hostScope
  if (!record(hosts) || !Array.isArray(hosts.hostIds) || !hosts.hostIds.includes('local')) return null
  const worktrees=list(response,'worktrees')
  // The picker directory is cached. A removed, moved or reused registration
  // cannot authorize the preview, even on the same running server.
  const latest=await query(['repo','list',...target],2000)
  if (listingRuntime(latest)!==runtimeId) return null
  const repos=list(latest,'repos')
  const matches=repos.rows.filter(row=>record(row) && row.id===route.repoId)
  const repo=matches[0]
  if (repos.partial || matches.length!==1 || !record(repo) || repo.hiddenAt!=null || repo.hidden===true ||
      repoHost(repo)!=='local' || repo.path!==route.path || projectedId(scope,repo,String(repo.kind ?? 'git'),'local')!==id) return null
  const branches=new Set<string>()
  let count=0
  for (const row of worktrees.rows) {
    if (!record(row) || row.repoId!==route.repoId || row.hostId!=='local') return null
    if (row.isArchived===true) continue
    count++
    const {branch}=displayBranch(row.branch)
    if (branch && branches.size<4) branches.add(branch)
  }
  return {count:worktrees.partial ? null : count,branches:[...branches]}
}

async function readDirectory(query: Query, now: () => number, history: RouteHistory): Promise<Directory> {
  const deadline = now() + scanTimeout
  // The saved directory is local to the CLI. Endpoints and pairing details stay out of the inventory.
  const saved = list(await query(['environment', 'list'], scanTimeout), 'environments')
  let partial = saved.partial
  const servers = new Map<string, {name: string; savedRuntime: unknown; pairing: ReturnType<typeof pairingGeneration>}>()
  const generations = new Map<string, string>()
  for (const env of saved.rows) {
    const serverName = record(env) && name(env.name)
    if (!serverName || !validId(env.id) || env.id === 'local') { partial = true; continue }
    servers.set(env.id, {name: serverName, savedRuntime: env.runtimeId, pairing: pairingGeneration(env)})
    generations.set(env.id, history.generations.get(env.id) ?? history.nextGeneration)
  }
  if (!partial) {
    // Only a complete enumeration proves removal. One generation for arrivals between complete
    // scans also keeps IDs stable through partial reads without accumulating omitted routes.
    history.generations = generations
    history.nextGeneration = randomUUID()
  }

  const listings = new Map<string, Folders>()
  const routes = new Map<string, Route>()
  const remaining = servers.entries()
  // Reserve time for later servers even when every request in the first batch times out.
  const batches = Math.max(1, Math.ceil(servers.size / maxConcurrentServers))
  const serverTimeout = Math.max(1, Math.floor((deadline - now()) / batches))
  async function readServer() {
    for (const [serverId, server] of remaining) {
      const timeout = Math.min(serverTimeout, deadline - now())
      if (timeout <= 0) { partial = true; return }
      try {
        const serverDeadline = now() + timeout
        const response = await query(['repo', 'list', '--environment', serverId], timeout)
        const repos = list(response, 'repos')
        partial ||= repos.partial
        const runtimeId = listingRuntime(response)
        const confirmed = repos.rows.length > 0 && runtimeId && (server.savedRuntime == null || server.savedRuntime === runtimeId) &&
          await confirmsRuntime(query, serverId, runtimeId, serverDeadline - now())
        // An authenticated pairing generation survives process restarts. Older servers only prove the live process.
        const {created, revision, device} = server.pairing
        const durable = server.savedRuntime === runtimeId && created !== null && revision !== null && revision >= created && device !== null
        const incarnation = confirmed ? (durable ? null : runtimeId) : randomUUID()
        const scope = JSON.stringify([serverId, generations.get(serverId), created, revision, device, incarnation])
        const hostScope = confirmed ? ['runtime', runtimeId] : ['environment', serverId]
        const folders: Folders = []
        const repoIds = new Set<string>()
        const ambiguous = new Set<string>()
        for (const repo of repos.rows) {
          if (!record(repo) || !validId(repo.id)) continue
          if (repoIds.has(repo.id)) ambiguous.add(repo.id)
          repoIds.add(repo.id)
        }
        const seen = new Set<string>()
        for (const repo of repos.rows) {
          if (record(repo) && (repo.hiddenAt != null || repo.hidden === true)) continue
          const projectName = record(repo) && name(repo.displayName)
          if (!projectName || !validId(repo.id) ||
              (repo.kind != null && repo.kind !== 'git' && repo.kind !== 'folder')) {
            partial = true
            continue
          }
          const kind = repo.kind === 'folder' ? 'folder' : 'git'
          const host = repoHost(repo)
          const id = projectedId(scope, repo, kind, host)
          if (seen.has(id)) continue
          seen.add(id)
          const project:Directory['projects'][number]={id,name:projectName,sharedServer:server.name,
            kind,local:false,hidden:false,
            workspaces:null,working:null,waiting:null,partial:true}
          if (host === null) partial = true
          folders.push({project, path: repo.path, host: host && JSON.stringify([hostScope, host])})
          if (confirmed && runtimeId && !repos.partial && !ambiguous.has(repo.id) && host === 'local' && routePath(repo.path)) {
            const route={environmentId: serverId, repoId: repo.id, path: repo.path}
            routes.set(project.id,route)
            workspaceReaders.set(route,()=>workspacePreview(query,route,runtimeId,scope,id))
          }
        }
        listings.set(serverId, folders)
      } catch { partial = true }
    }
  }
  await Promise.all(Array.from({length: Math.min(maxConcurrentServers, servers.size)}, readServer))

  const folders = Array.from(servers.keys()).flatMap(id => listings.get(id) ?? [])
  await addPickerFolders(folders)
  const rows = folders.map(row => row.project)
  const retained = new Map<string, string | undefined>()
  let bytes = Buffer.byteLength(JSON.stringify({projects: [], partial: false}))
  // Give distinct picker entries the budget first. Restore directory order for the caller.
  for (const aliases of [false, true]) {
    for (const row of rows) {
      if (Boolean(row.pickerAliasOf) !== aliases) continue
      if (row.pickerAliasOf) {
        if (!retained.has(row.pickerAliasOf)) continue
        // A selected alternate route keeps its public folder caption through a disconnect.
        const folder = retained.get(row.pickerAliasOf)
        if (folder) row.folderLabel = folder
      }
      const cost = Buffer.byteLength(JSON.stringify(row)) + (retained.size ? 1 : 0)
      if (bytes + cost > maxBytes) { partial = true; continue }
      bytes += cost
      retained.set(row.id, row.folderLabel)
    }
  }
  const directory = {projects: rows.filter(row => retained.has(row.id)), partial}
  for (const id of routes.keys()) if (!retained.has(id)) routes.delete(id)
  directoryRoutes.set(directory, routes)
  return directory
}

export function createSharedProjectReader(query: Query = queryOrca, now: () => number = Date.now) {
  const history: RouteHistory = {nextGeneration: '', generations: new Map()}
  let cached: Directory | undefined
  let expires = 0
  let pending: Promise<Directory> | undefined
  return (fresh = false): Promise<Directory> => {
    if (pending) return pending
    if (!fresh && cached && now() < expires) return Promise.resolve(cached)
    pending = readDirectory(query, now, history)
      .catch((): Directory => ({projects: [], partial: true}))
      .then(value => {
        cached = value
        expires = now() + cacheDuration
        return value
      }).finally(() => { pending = undefined })
    return pending
  }
}
