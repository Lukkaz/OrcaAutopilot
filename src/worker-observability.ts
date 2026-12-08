import { latestTime } from './activity-time'
import { Buffer } from 'node:buffer'
import { reportedProgress } from './effort'
import { freemem, totalmem } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'
import type { DashboardSnapshot, DashboardTask, Ownership } from './protocol'
import { coordinationBranch, type GhRunner } from './github'

export type ProgressClaim = Pick<Ownership, 'issue' | 'developer' | 'heartbeatAt' | 'expiresAt'> & {
  claimedAt?: number; branch: string; state: 'active' | 'released'; pr?: number; generation?: number; execution?: string
}

export async function readLedger(repository: string, gh: GhRunner, record?: (claim: ProgressClaim) => void) {
  const canonicalRepository = repository.toLowerCase()
  const [owner, name] = repository.split('/')
  async function query(fields: string) {
    const source = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner ' + fields + '}}'
    const result = JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query=' + source,'-f','owner=' + owner,'-f','name=' + name]))
    if (result.errors?.length || result.data?.repository?.nameWithOwner?.toLowerCase() !== canonicalRepository) throw new Error('Ledger unavailable')
    return result.data.repository
  }
  let ref = 'refs/heads/'+coordinationBranch
  let snapshotHead:string|undefined
  if (record) {
    const snapshot = await query('ref(qualifiedName:"'+ref+'"){target{oid}}')
    if (snapshot.ref === null) return {claims:[],partial:false}
    const head = snapshot.ref?.target?.oid
    if (typeof head!=='string' || !/^[a-f0-9]{40}$/.test(head)) throw new Error('Coordination revision unavailable')
    snapshotHead=head
    ref=head
  }
  const tree = await query('object(expression:"' + ref + ':claims"){__typename ... on Tree {entries{name oid type}}}')
  if (tree.object === null) return { claims: [], partial: false }
  if (tree.object?.__typename !== 'Tree' || !Array.isArray(tree.object.entries)) throw new Error('Ledger directory unavailable')
  const files = (tree.object.entries as {name:string; oid:string; type:string}[]).slice().sort((a,b) =>
    (parseInt(b.name,10) || 0) - (parseInt(a.name,10) || 0))
  let partial = files.length > 100
  const claims: Ownership[] = []
  for (let i = 0; i < Math.min(files.length,100); i += 25) {
    const batch = files.slice(i,i+25).filter(f => /^[1-9]\d*\.json$/.test(f.name) && /^[0-9a-f]{40}$/.test(f.oid) && f.type === 'blob')
    if (batch.length !== Math.min(25,files.length-i)) partial = true
    if (!batch.length) continue
    const fields = batch.map((f,n) => 'c' + n + ':object(oid:"' + f.oid + '"){... on Blob {oid byteSize isTruncated text}}')
    const data = await query(fields.join(' ')).catch(() => undefined)
    if (!data) { partial = true; continue }
    for (const [n,file] of batch.entries()) {
      try {
        const blob = data['c' + n]
        if (blob?.oid !== file.oid || blob.isTruncated !== false || blob.byteSize > 16384 || typeof blob.text !== 'string') throw new Error()
        const c = JSON.parse(blob.text)
        if (c.repository !== canonicalRepository || String(c.issue) + '.json' !== file.name || !Number.isSafeInteger(c.issue) ||
            !['active','released'].includes(c.state) || !['installation','developer','execution'].every(k => typeof c[k] === 'string' && c[k].length > 0) ||
            ![c.heartbeatAt,c.expiresAt].every(x=>Number.isSafeInteger(x) && x > 0 && x < 8640000000000000) || c.heartbeatAt >= c.expiresAt) throw new Error()
        if (record) {
          if (typeof c.branch !== 'string' || !c.branch || c.branch.length > 1024 ||
              (c.pr !== undefined && (!Number.isSafeInteger(c.pr) || c.pr <= 0))) partial = true
          else record({ issue:c.issue, developer:display(c.developer,50), heartbeatAt:c.heartbeatAt,
            expiresAt:c.expiresAt, branch:c.branch, state:c.state, pr:c.pr, generation:c.generation, execution:c.execution,
            ...(Number.isSafeInteger(c.claimedAt) && c.claimedAt>0 && c.claimedAt<=c.heartbeatAt ? {claimedAt:c.claimedAt} : {}) })
        }
        if (c.state === 'active') claims.push({ issue:c.issue, installation: display(c.installation,80), developer:display(c.developer,50),
          execution:display(c.execution,96), heartbeatAt:c.heartbeatAt, expiresAt:c.expiresAt, ...displayBranch(c.branch) })
      } catch { partial = true }
    }
  }
  return { claims, partial, ...(snapshotHead ? {snapshotHead} : {}) }
}

export async function availableAgents() {
  const {stdout} = await promisify(execFile)(orcaExecutable(), ['agent','installed','--environment','local','--json'],
    {windowsHide:true,timeout:15_000,maxBuffer:256*1024})
  const reply = JSON.parse(stdout)
  if (reply.ok !== true || !Array.isArray(reply.result?.agents)) throw new Error('Orca agent inventory unavailable.')
  return ['codex','claude'].filter(id => reply.result.agents.some((agent:{id:string}) => agent.id === id))
}

export function workstationName(value:unknown): value is string {
  return typeof value==='string' && value.length<=64 && value.trim()===value &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'’-]*$/u.test(value) &&
    display(value,64)===value && !/^(?:[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{16,})$/i.test(value)
}

export async function workstationNames(read = async () => {
  // host list is explicitly local-only. The CLI refuses --environment local on this command.
  const {stdout}=await promisify(execFile)(orcaExecutable(),['host','list','--json'],
    {windowsHide:true,timeout:5000,maxBuffer:256*1024})
  return stdout
}):Promise<ReadonlyMap<string,string>> {
  const names=new Map<string,string>()
  const seen=new Set<string>()
  try {
    const reply=JSON.parse(await read())
    if (reply.ok!==true || !Array.isArray(reply.result?.hosts)) return names
    for (const row of reply.result.hosts) {
      if (!row || typeof row.id!=='string' || !row.id || row.id.length>256 || !row.id.isWellFormed()) continue
      let host:string
      if (row.kind==='local' && row.id==='local') host='local'
      else if (row.kind==='environment') host='runtime:'+encodeURIComponent(row.id)
      else if (row.kind==='ssh') host='ssh:'+encodeURIComponent(row.id)
      else continue
      const label=host==='local' ? row.machineName : row.name
      if (seen.has(host)) names.delete(host)
      else if (workstationName(label)) names.set(host,label)
      seen.add(host)
    }
  } catch { /* Names are optional when the local host directory is unavailable. */ }
  return names
}

export function memory() {
  const total = totalmem()
  return total > 0 ? Math.round((1 - freemem()/total) * 100) : undefined
}

export function display(value: string, length: number) {
  // Redact before truncating so a token straddling the display limit cannot leak its prefix.
  return value.slice(0,4096)
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*/gi,'[redacted]')
    .replace(/(?:https?:\/\/)[^\s/@]+:[^\s/@]+@[^\s]+/gi,'[redacted URL]')
    .replace(/\b(?:github_pat_|gh[pousr]_|sk-|AKIA|ASIA)[a-zA-Z0-9_=-]+/g,'[redacted]')
    .replace(/\b(?:authorization|bearer|token|password|secret|api[_-]?key)\s*[:= ]\s*[^\n]*/gi,'[redacted]')
    .replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,length)
}

export function projectPull(url:string|undefined,repository:string|undefined) {
  if (!url || url.length>300 || !repository) return
  const match=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/[1-9]\d*$/i.exec(url)
  if (match?.[1].toLowerCase()===repository.toLowerCase()) return url
}

/** Keep branch identity exact. Omit unsafe or oversized refs instead of truncating two names to the same label. */
export function displayBranch(value:unknown): {branch?:string} {
  if (typeof value!=='string') return {}
  const branch=value.replace(/^refs\/heads\//,'')
  if (!branch || branch!==display(branch,180) || /[\s\\:~^?*\[\x00-\x1f\x7f]|\.\.|@\{|^\/|\/\/|\/$/.test(branch)) return {}
  return {branch}
}

/** Forward only exact bounded correlation fields. A truncated handle could match the wrong session. */
export function taskIdentity(task:DashboardTask): Pick<DashboardTask,'execution'|'nativeSession'|'journal'> {
  const result:Pick<DashboardTask,'execution'|'nativeSession'|'journal'>={}
  if (task.execution && display(task.execution,96)===task.execution) result.execution=task.execution
  if (task.journal) result.journal=true
  const session=task.nativeSession
  if (task.journal && session?.workspace && session.terminal && display(session.workspace,256)===session.workspace &&
      display(session.terminal,160)===session.terminal) result.nativeSession={workspace:session.workspace,terminal:session.terminal,...displayBranch(session.branch)}
  return result
}

// Apply the same budget to RPC replies and panel events, including cold and failed discovery.
export function boundDashboard(view: DashboardSnapshot, completeTaskSources = true, repository = view.issueRepository?.fullName) {
  const clean = (a: string[], count: number, width: number) => a.slice(0,count).map(v=>display(v,width))
  view.activity = clean(view.activity,24,128)
  view.audit = clean(view.audit,24,128)
  view.readiness = view.readiness.slice(0,32).map(r=>({...r,label:display(r.label,60),detail:display(r.detail,220)}))
  view.permissions = view.permissions.slice(0,16).map(r=>({...r,label:display(r.label,60),detail:display(r.detail,120)}))
  view.repositories = view.repositories.filter(r => r.id.length <= 512).slice(0,60).map(r=>({...r,name:display(r.name,80)}))
  if (view.ledger) {
    const claims = view.ledger.claims
    view.ledger = { ...view.ledger, claims:claims.slice(0,100).map(c=>({
      issue:c.issue, heartbeatAt:c.heartbeatAt, expiresAt:c.expiresAt,
      installation:display(c.installation,80), developer:display(c.developer,50), execution:display(c.execution,96), ...displayBranch(c.branch)
    })) }
    if (claims.length > 100) view.ledger.status = 'partial'
  }
  if (view.repositoryId && (view.repositoryId.length>512 || display(view.repositoryId,512)!==view.repositoryId)) view.repositoryId = null
  if (view.issueRepository && (view.issueRepository.fullName.length>160 || view.issueRepository.nodeId.length>256 ||
      view.issueRepository.projectId!==view.repositoryId)) delete view.issueRepository
  view.repositories = view.repositories.filter(r => display(r.id,512) === r.id)
  const tasks = view.tasks
  if (view.resources && completeTaskSources) {
    view.totals = {
      queued: tasks.filter(t => t.stage === 'queue').length,
      active: tasks.filter(t => t.stage === 'active' && t.state !== 'CLEANUP_PENDING' && t.state !== 'MERGED').length,
      review: tasks.filter(t => t.stage === 'review').length,
      merged: tasks.filter(t => t.stage === 'complete' || t.state === 'CLEANUP_PENDING' || t.state === 'MERGED').length
    }
  }
  view.tasks = []
  let bytes = Buffer.byteLength(JSON.stringify(view)) + 256
  while (bytes > 64 * 1024 && (view.repositories.length || view.ledger?.claims.length)) {
    if (view.repositories.length > 1) view.repositories.pop()
    else if (view.ledger?.claims.length) { view.ledger.claims.pop(); view.ledger.status = 'partial' }
    else view.repositories.pop()
    bytes = Buffer.byteLength(JSON.stringify(view)) + 256
  }
  for (const task of tasks) {
    if (view.tasks.length >= 100) break
    if (task.id.length > 128 || display(task.id,128) !== task.id) continue
    const item: DashboardTask = { id:task.id,title:display(task.title,140),issue:display(task.issue,28),stage:task.stage,
      state:display(task.state,72),validation:display(task.validation,180),retries:task.retries,
      dependencies:clean(task.dependencies,10,20),activity:clean(task.activity,3,96),actions:task.actions.slice(0,6) }
    const at=latestTime(task.activityAt)
    if (at!==undefined) item.activityAt=at
    if (task.agent) item.agent = display(task.agent,48)
    Object.assign(item,taskIdentity(task))
    if (task.role) item.role = task.role
    Object.assign(item,reportedProgress(task,Date.now()))
    if (task.workspace && task.workspace.length <= 256 && display(task.workspace,256) === task.workspace) item.workspace = task.workspace
    const pr = projectPull(task.pr,repository)
    if (pr) item.pr = pr
    if (task.head && /^[a-f0-9]{40}$/.test(task.head)) item.head = task.head
    const size = Buffer.byteLength(JSON.stringify(item))+1
    if (bytes + size > 160 * 1024) break
    bytes += size
    view.tasks.push(item)
  }
  const visibleIds=new Set(view.tasks.map(task=>task.id))
  view.workTasksComplete=completeTaskSources && tasks.every(task=>task.stage==='complete' || visibleIds.has(task.id))
  view.omittedTasks = tasks.length - view.tasks.length
  return JSON.parse(JSON.stringify(view)) as DashboardSnapshot
}
