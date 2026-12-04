import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { stopScope } from './interlock'
import { command } from './policy'
import { recentPresence, syncPresence } from './presence'
import type { Station } from './protocol'
import { collectMergedBranches, inspectCollectionCheckout, type RepositoryCollectionResult } from './repository-collector'

const minute = 60_000
const scanInterval = 5 * minute
const receiptLimit = 32
type Services = {gh:(args:string[])=>Promise<string>; collect:typeof collectMergedBranches; now:()=>number;
  coordinatorAllows?:(project:string,repository:string)=>Promise<boolean>}
type Project = {id:string; path:string}
type Baseline = {binding:string; installation:string; enabledAt:number}
type Status = 'enrolled'|'complete'|'partial'|'unavailable'|'stopped'|'permissionRequired'
type Visit = {status:Status; result?:RepositoryCollectionResult}
export type CollectionReceipt = Readonly<RepositoryCollectionResult & {at:number; projectKey?:string; status:Status}>
const noActions = {scanned:0, remoteDeleted:0, localDeleted:0, retained:0, partial:false}

function digest(...parts:string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function baseline(value:unknown, binding:string):Baseline|undefined {
  const row = value as Partial<Baseline>|null
  if (row?.binding === binding && typeof row.installation === 'string' &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(row.installation) &&
      typeof row.enabledAt === 'number' && Number.isSafeInteger(row.enabledAt) && row.enabledAt > 0)
    return {binding, installation:row.installation, enabledAt:row.enabledAt}
}

async function projects(orca:OrcaWorkerApi) {
  const listing = await orca.host.call('project.list')
  if (listing.truncated) throw new Error('Project list incomplete')
  const ids = new Set<string>()
  const found = new Map<string,Project>()
  for (const row of listing.projects) {
    if (ids.has(row.id)) { found.delete(row.id); continue }
    ids.add(row.id)
    if (row.kind === 'git' && row.hostId === 'local' && !row.hidden && row.id && isAbsolute(row.path))
      found.set(row.id, {id:row.id, path:row.path})
  }
  return found
}

// GitHub timestamps merges. Use its clock so a workstation running behind
// GitHub cannot qualify historical merges, including ones in the enrollment second.
async function authority(repository:string, gh:Services['gh']) {
  const [owner,name] = repository.split('/')
  const query = 'query CollectionAuthority($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner isArchived isFork viewerPermission}}'
  const raw = await gh(['api','--hostname','github.com','graphql','--include','-f','query='+query,
    '-f','owner='+owner,'-f','name='+name])
  const separator = /\r?\n\r?\n/.exec(raw)
  if (!separator) throw new Error('GitHub date unavailable')
  const headers = raw.slice(0,separator.index)
  const enabledAt = Date.parse(/^date:\s*(.+)$/im.exec(headers)?.[1] ?? '') + 999
  const {data,errors} = JSON.parse(raw.slice(separator.index+separator[0].length))
  const repo = data?.repository, viewerId = data?.viewer?.id
  if (errors || !Number.isSafeInteger(enabledAt) || enabledAt < 1 || repo?.isArchived !== false ||
      repo.isFork !== false || repo.nameWithOwner?.toLowerCase() !== repository ||
      !['ADMIN','WRITE','MAINTAIN'].includes(repo.viewerPermission) || typeof repo.id !== 'string' ||
      !repo.id || typeof viewerId !== 'string' || !viewerId) throw new Error('GitHub identity unavailable')
  return {nodeId:repo.id as string, viewerId, enabledAt}
}

export function createCollectionScheduler(orca:OrcaWorkerApi, overrides:Partial<Services> = {}) {
  const {gh,collect,now} = {gh:(args:string[])=>command('gh',args), collect:collectMergedBranches, now:Date.now, ...overrides}
  const controller = new AbortController()
  const receipts:CollectionReceipt[] = []
  const due = new Map<string,{after:number; failures:number}>()
  let cursor = ''
  let nextDirectory = 0
  let directoryFailures = 0
  let pending:Promise<void>|undefined

  function record(status:Status, project?:Project, result = noActions) {
    const {scanned,remoteDeleted,localDeleted,retained,partial} = result
    receipts.push(Object.freeze({at:now(), status, ...(project ? {projectKey:digest(project.id).slice(0,16)} : {}),
      scanned,remoteDeleted,localDeleted,retained,partial}))
    if (receipts.length > receiptLimit) receipts.shift()
  }
  const permitted = () => !!orca.storage?.get && !!orca.storage?.set &&
    ['storage:own','workspace:read','workspace:write'].every(cap=>orca.grantedCapabilities?.includes(cap))
  const backoff = (failures:number) => minute * 2 ** Math.min(failures - 1, 5)

  async function visit(project:Project, active:()=>boolean):Promise<Visit> {
    const key = 'collection.baseline.v1.' + digest(project.id)
    const saved = await orca.storage.get(key)
    if (!active()) return {status:'stopped'}
    const {repository,checkout} = await inspectCollectionCheckout(project.path,controller.signal)
    const scope = stopScope(project.id,repository)
    async function running() {
      if (!active() || (overrides.coordinatorAllows && !await overrides.coordinatorAllows(project.id,repository))) return false
      const stop = await orca.storage.get(scope)
      return active() && (stop == null || stop === false)
    }
    if (!await running() || !active()) return {status:'stopped'}
    const {nodeId, viewerId, enabledAt} = await authority(repository,gh)
    const binding = digest(project.id, project.path, checkout, repository, nodeId, viewerId)
    const savedBaseline = baseline(saved,binding)

    async function registered() {
      if (!active()) return false
      const visible = await projects(orca)
      return visible.get(project.id)?.path === project.path && await running()
    }
    if (!active()) return {status:'stopped'}
    if (!savedBaseline) {
      if (!await registered() || !active()) return {status:'stopped'}
      const fresh = await inspectCollectionCheckout(project.path,controller.signal)
      if (fresh.checkout !== checkout || !active()) return {status:'stopped'}
      await orca.storage.set(key, {binding, enabledAt, installation:randomUUID()})
      return {status:'enrolled'}
    }
    const isEnabled = async () => {
      try {
        if (!await registered()) return false
        const live = baseline(await orca.storage.get(key),binding)
        return active() && live?.installation === savedBaseline.installation && live.enabledAt === savedBaseline.enabledAt
      } catch { return false }
    }
    if (!await isEnabled() || !active()) return {status:'stopped'}
    // Only a candidate about to lose its remote ref needs a presence lookup.
    // An unreadable snapshot holds the remaining candidates in this pass.
    let peerReports:Station[]|null|undefined
    let readAt = 0
    // Registered clones have independent worktree lists. A registered root
    // need not have a corresponding workspace row in the desktop.
    async function branchInUse(branch:string) {
      if (!active()) return true
      const [visible, inventory] = await Promise.all([projects(orca),orca.host.call('workspace.list')])
      if (inventory.truncated || visible.size > 64 || visible.get(project.id)?.path !== project.path) return true
      const busy = new Set<string>()
      for (const row of inventory.workspaces) {
        if (row.kind !== 'worktree' || row.branch?.replace(/^refs\/heads\//,'').toLowerCase() !== branch.toLowerCase()) continue
        if (row.hostId && row.hostId !== 'local') continue
        if (!row.projectId) return true
        busy.add(row.projectId)
      }
      if (busy.has(project.id)) return true
      for (const peer of visible.values()) {
        if (peer.id === project.id) continue
        if (!active()) return true
        if (!busy.has(peer.id)) {
          const records = await command('git',['-C',peer.path,'worktree','list','--porcelain','-z'])
          if (!records.endsWith('\0\0')) return true
          if (!records.split('\0').some(field=>field.toLowerCase()==='branch refs/heads/'+branch.toLowerCase())) continue
        }
        if (!active() || (await inspectCollectionCheckout(peer.path,controller.signal)).repository === repository) return true
      }
      if (!active()) return true
      const time = now()
      if (peerReports !== null && (!peerReports || time < readAt || time-readAt >= 5_000)) {
        readAt = time
        peerReports = await syncPresence(gh,nodeId,undefined,viewerId,{requireCompleteRead:true}).catch(()=>null)
      }
      if (peerReports === null) throw new Error('Peer presence unavailable')
      return !active() || peerReports.some(row =>
        recentPresence(row.at,now()) && row.branches?.some(report=>report.branch === branch))
    }
    const result = await collect({projectId:project.id, path:project.path, repository, nodeId, viewerId,
      expectedCheckout:checkout, enabledAt:savedBaseline.enabledAt}, {gh,isEnabled,branchInUse,signal:controller.signal})
    const status = active() ? (result.partial ? 'partial' : 'complete') : 'stopped'
    return {status,result}
  }

  async function scan(stopped:()=>boolean) {
    const active = () => !controller.signal.aborted && !stopped() && permitted()
    if (controller.signal.aborted || stopped() || now() < nextDirectory) return
    if (!permitted()) {
      record('permissionRequired')
      nextDirectory = now() + backoff(++directoryFailures)
      return
    }
    let visible:Map<string,Project>
    try {
      visible = await projects(orca)
      directoryFailures = 0
      nextDirectory = now() + 30_000
    } catch {
      record('unavailable')
      nextDirectory = now() + backoff(++directoryFailures)
      return
    }
    if (!active()) return
    for (const id of due.keys()) if (!visible.has(id)) due.delete(id)
    const ready = [...visible.keys()].filter(id => (due.get(id)?.after ?? 0) <= now()).sort()
    const id = ready.find(id => id > cursor) ?? ready[0]
    if (!id) return
    cursor = id
    const project = visible.get(id)!
    let outcome:Visit
    try { outcome = await visit(project,active) } catch { outcome = {status:active() ? 'unavailable' : 'stopped'} }
    const {status,result} = outcome
    record(status,project,result)
    const failures = status === 'partial' || status === 'unavailable' ? (due.get(id)?.failures ?? 0) + 1 : 0
    due.set(id,{after:now() + (failures ? backoff(failures) : scanInterval), failures})
  }

  return {
    poll(stopped:()=>boolean = () => false) {
      pending ??= scan(stopped).finally(() => { pending = undefined })
      return pending
    },
    async close() { controller.abort(); await pending },
    lastResults:():readonly CollectionReceipt[] => receipts.slice()
  }
}
