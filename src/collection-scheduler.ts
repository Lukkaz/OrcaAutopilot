import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { stopScope } from './interlock'
import { command } from './policy'
import { recentPresence, syncPresence } from './presence'
import type { CollectionReceipt, CollectionStatus as Status, RepositoryCollectionResult } from './protocol'
import { collectMergedBranches, collectionListQuery, collectionWorktreeMayUseBranch, inspectCollectionCheckout } from './repository-collector'

const minute = 60_000
const directoryInterval = 30_000
const scanInterval = 5 * minute
const maxInterval = 60 * minute
const scheduleKey = 'collection.schedule.v1'
const receiptLimit = 32
type Services = {gh:(args:string[])=>Promise<string>; collect:typeof collectMergedBranches; now:()=>number;
  coordinatorAllows?:(project:string,repository:string)=>Promise<boolean>}
type Project = {id:string; path:string}
type Baseline = {binding:string; installation:string; enabledAt:number}
type Visit = {status:Status; result?:RepositoryCollectionResult}
type Timing = {after:number; failures:number; quiet:number}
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
async function authority(repository:string, gh:Services['gh'], list:boolean) {
  const [owner,name] = repository.split('/')
  const query = list ? collectionListQuery : 'query CollectionAuthority($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner isArchived isFork viewerPermission}}'
  const raw = await gh(['api','--hostname','github.com','graphql','--include','-f','query='+query,
    '-f','owner='+owner,'-f','name='+name])
  const separator = /\r?\n\r?\n/.exec(raw)
  if (!separator) throw new Error('GitHub date unavailable')
  const headers = raw.slice(0,separator.index)
  const enabledAt = Date.parse(/^date:\s*(.+)$/im.exec(headers)?.[1] ?? '') + 999
  const body = raw.slice(separator.index+separator[0].length)
  const {data,errors} = JSON.parse(body)
  const repo = data?.repository, viewerId = data?.viewer?.id
  if (errors || !Number.isSafeInteger(enabledAt) || enabledAt < 1 || repo?.isArchived !== false ||
      repo.isFork !== false || repo.nameWithOwner?.toLowerCase() !== repository ||
      !['ADMIN','WRITE','MAINTAIN'].includes(repo.viewerPermission) || typeof repo.id !== 'string' ||
      !repo.id || typeof viewerId !== 'string' || !viewerId) throw new Error('GitHub identity unavailable')
  return {nodeId:repo.id as string, viewerId, enabledAt, firstPage:list ? body : undefined}
}

export function createCollectionScheduler(orca:OrcaWorkerApi, overrides:Partial<Services> = {}) {
  const {gh:transport,collect,now} = {gh:(args:string[])=>command('gh',args), collect:collectMergedBranches, now:Date.now, ...overrides}
  const controller = new AbortController()
  const receipts:CollectionReceipt[] = []
  const due = new Map<string,Timing>()
  let restored = false
  let limitedUntil = 0
  let limitFailures = 0
  let cursor = ''
  let lastPoll = 0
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

  // Persist timing hints only. An expired or malformed hint can cause another
  // read, but cannot provide identity, permissions, candidate or mutation proof.
  async function restore(visible:Map<string,Project>) {
    const saved = await orca.storage.get(scheduleKey) as {
      at:number; cursor:string; limitedUntil:number; limitFailures:number; projects:Record<string,Timing>
    }|null
    restored = true
    if (!saved || !Number.isSafeInteger(saved.at) || saved.at > now() || now()-saved.at > maxInterval) return
    nextDirectory = saved.at+directoryInterval
    const validCount = (n:number) => Number.isInteger(n) && n>=0 && n<=6
    if (validCount(saved.limitFailures) && Number.isSafeInteger(saved.limitedUntil) && saved.limitedUntil<=saved.at+maxInterval) {
      limitedUntil = saved.limitedUntil
      limitFailures = saved.limitFailures
    }
    for (const id of visible.keys()) {
      const hash = digest(id)
      if (hash === saved.cursor) cursor = id
      const row = saved.projects?.[hash]
      if (row && validCount(row.failures) && validCount(row.quiet) && Number.isSafeInteger(row.after) && row.after <= saved.at+maxInterval)
        due.set(id,{after:row.after,quiet:row.quiet,failures:row.failures})
    }
  }

  async function gh(args:string[]) {
    if (now()<limitedUntil) throw new Error('GitHub collector rate limited')
    try {
      const raw = await transport(args)
      if (args.includes('--include')) {
        const headers = raw.split(/\r?\n\r?\n/,1)[0]
        if (/^x-ratelimit-remaining:\s*0\s*$/im.test(headers)) {
          const reset = Number(/^x-ratelimit-reset:\s*(\d+)/im.exec(headers)?.[1])*1000
          const server = Date.parse(/^date:\s*(.+)$/im.exec(headers)?.[1] ?? '')
          if (reset>server) limitedUntil = now()+Math.min(maxInterval,reset-server+1000)
          throw new Error('GitHub collector rate limited')
        }
      }
      return raw
    } catch (error) {
      if (error instanceof Error && /rate[ -]?limit|HTTP 429/i.test(error.message)) {
        // gh redacts failing responses. Back off account-wide even when a
        // candidate's optional rules/presence query catches its own error.
        if (now()>=limitedUntil) limitedUntil = now()+Math.min(maxInterval,scanInterval*2**limitFailures)
        limitFailures = Math.min(6,limitFailures+1)
      }
      throw error
    }
  }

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
    const {nodeId, viewerId, enabledAt, firstPage} = await authority(repository,gh,!!saved)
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
    let presenceFailed = false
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
        if (!busy.has(peer.id) && !await collectionWorktreeMayUseBranch(peer.path,branch,controller.signal)) continue
        if (!active() || (await inspectCollectionCheckout(peer.path,controller.signal)).repository === repository) return true
      }
      if (!active()) return true
      if (presenceFailed) throw new Error('Peer presence unavailable')
      const peerReports = await syncPresence(gh,nodeId,undefined,viewerId,{requireCompleteRead:true}).catch(()=>{
        presenceFailed = true
        throw new Error('Peer presence unavailable')
      })
      return !active() || peerReports.some(row =>
        recentPresence(row.at,now()) && row.branches?.some(report=>report.branch === branch))
    }
    const result = await collect({projectId:project.id, path:project.path, repository, nodeId, viewerId,
      expectedCheckout:checkout, enabledAt:savedBaseline.enabledAt}, {gh,firstPage,isEnabled,branchInUse,signal:controller.signal})
    const status = active() ? (result.partial ? 'partial' : 'complete') : 'stopped'
    return {status,result}
  }

  async function scan(stopped:()=>boolean) {
    const active = () => !controller.signal.aborted && !stopped() && permitted() && now()>=limitedUntil
    const time = now()
    if (time < lastPoll) {
      // Wall-clock adjustment: keep waits bounded relative to the new clock.
      const shift = lastPoll-time
      nextDirectory -= shift
      limitedUntil -= shift
      for (const row of due.values()) row.after -= shift
    }
    lastPoll = time
    if (controller.signal.aborted || stopped() || now() < Math.max(nextDirectory,limitedUntil)) return
    if (!permitted()) {
      record('permissionRequired')
      nextDirectory = now() + backoff(++directoryFailures)
      return
    }
    let visible:Map<string,Project>
    try {
      visible = await projects(orca)
      if (!restored) await restore(visible)
      directoryFailures = 0
      if (now()<nextDirectory) return
      nextDirectory = now() + directoryInterval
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
    const throttled = now()<limitedUntil
    record(throttled ? 'unavailable' : status,project,result)
    const previous = due.get(id)
    const failures = throttled || status === 'partial' || status === 'unavailable' ? Math.min(6,(previous?.failures ?? 0)+1) : 0
    const quiet = status === 'complete' && !result?.remoteDeleted && !result?.localDeleted ? Math.min(4,(previous?.quiet ?? 0)+1) : 0
    const interval = Math.min(maxInterval,scanInterval*2**(failures ? failures-1 : quiet))
    due.set(id,{after:now()+interval, failures, quiet})
    if (!throttled && (status==='complete' || status==='enrolled')) limitFailures = 0
    if (controller.signal.aborted || stopped() || !permitted()) return
    try {
      await orca.storage.set(scheduleKey,{at:now(),cursor:digest(cursor),limitedUntil,limitFailures,
        projects:Object.fromEntries([...due].map(([id,timing])=>[digest(id),timing]))})
    } catch { /* In-memory schedule still bounds this worker. */ }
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
