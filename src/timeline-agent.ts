import type { OrcaWorkerApi } from 'orca/worker'
import { chatHandle, focusNativeChat, localQuery, readChat, record, type LocalQuery, type NativeChat } from './native-chat-focus'
import type { DashboardTask } from './protocol'
import { itemUrl } from './tasks-navigation'

type Target = {repository:string; projectId:string; number:number; kind:'issue'|'pr'}
type TerminalAgent = {kind?:'terminal'; workspace:string; terminal:string; session?:string}
export type TimelineAgent = TerminalAgent | NativeChat
type Candidate = {workspace:string; provider:string} & (
  {kind:'terminal'; terminal:string; session?:string; reference:boolean} | {kind:'chat'; session:string; paneKey:string; reference:true})
const nativeHandle = /^term_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

async function findReference(url:string, projectId:string):Promise<unknown> {
  return localQuery(['reference','find',url,'--repo','id:'+projectId])
}

function sameUrl(url:unknown, expected:string) {
  return typeof url === 'string' && url.toLowerCase() === expected.toLowerCase()
}

// The CLI supplies a repository-qualified checkout path. The plugin host normally supplies
// an opaque workspace identity. Join the two through the verified local project's path.
function referenceWorkspace(projectId:string, path:string) {
  const normalized = /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\','/') : path
  return projectId+'::'+normalized
}

function referenceCandidate(response:unknown,target:Target,url:string):Candidate|null {
  if (!record(response) || response.ok!==true || !record(response.result)) return null
  const result=response.result
  if (result.kind!=='reference_matches' || result.truncated!==false || !sameUrl(result.query,url) ||
      !record(result.scope) || result.scope.repo!=='id:'+target.projectId || result.scope.includeArchived!==false ||
      result.scope.source!=='stored-metadata' || !Array.isArray(result.matches)) return null
  let candidate:Candidate|null=null
  const workspaces=new Set<string>()
  for (const row of result.matches) {
    if (!record(row) || !record(row.reference) || row.reference.provider!=='github' ||
        row.reference.type!==target.kind || row.reference.number!==target.number || !sameUrl(row.reference.url,url) ||
        !record(row.workspace) || row.workspace.hostId!=='local' || row.workspace.kind!=='worktree' ||
        row.workspace.archived!==false || typeof row.workspace.id!=='string' || !Array.isArray(row.agents)) return null
    const prefix=target.projectId+'::'
    if (!row.workspace.id.startsWith(prefix) || row.workspace.id.length===prefix.length) return null
    const workspace=referenceWorkspace(target.projectId,row.workspace.id.slice(prefix.length))
    if (workspaces.has(workspace)) return null
    workspaces.add(workspace)
    for (const agent of row.agents) {
      if (!record(agent) || typeof agent.linked!=='boolean') return null
      if (!agent.linked) continue
      if (candidate || agent.liveness!=='live' || typeof agent.agent!=='string' || !agent.agent) return null
      const provider=agent.agent
      if (agent.terminal===undefined && typeof agent.sessionId==='string' && typeof agent.paneKey==='string' &&
          chatHandle(agent.sessionId,agent.paneKey)) {
        candidate={kind:'chat',workspace,session:agent.sessionId,paneKey:agent.paneKey,provider,reference:true}
      } else {
        if (typeof agent.terminal!=='string' || !nativeHandle.test(agent.terminal) ||
            (agent.sessionId!==undefined && (typeof agent.sessionId!=='string' || !agent.sessionId))) return null
        candidate={kind:'terminal',workspace,terminal:agent.terminal,provider,reference:true,
          ...(typeof agent.sessionId==='string' ? {session:agent.sessionId} : {})}
      }
    }
  }
  return candidate
}

export async function resolveTimelineAgent(orca:OrcaWorkerApi,target:Target,journal:DashboardTask[],
  find:typeof findReference=findReference,query:LocalQuery=localQuery):Promise<TimelineAgent|null> {
  try {
    if (!target.projectId || !['issue','pr'].includes(target.kind)) return null
    const url=itemUrl(target.repository,target.kind==='pr' ? 'pull' : 'issues',target.number)
    if (!url) return null
    const tasks=journal.filter(task=>target.kind==='pr' ? sameUrl(task.pr,url) : task.issue==='#'+target.number)
    if (tasks.length>1) return null
    const task=tasks[0]
    let candidate:Candidate|null
    if (task?.nativeSession) {
      const {workspace,terminal}=task.nativeSession
      if (!workspace || !nativeHandle.test(terminal) || !task.agent ||
          !(task.role==='author' && task.stage==='active' || task.role==='reviewer' && task.stage==='review')) return null
      candidate={kind:'terminal',workspace,terminal,provider:task.agent,reference:false}
    } else candidate=referenceCandidate(await find(url,target.projectId),target,url)
    if (!candidate) return null
    const {workspaces,truncated}=await orca.host.call('workspace.list')
    if (truncated!==false) return null
    const matches=workspaces.filter(w=>candidate.reference
      ? w.projectId===target.projectId && referenceWorkspace(w.projectId,w.path)===candidate.workspace
      : w.id===candidate.workspace)
    if (matches.length!==1) return null
    const workspace=matches[0]
    if (!workspace.id || workspace.kind!=='worktree' || workspace.hostId!=='local' ||
        workspace.projectId!==target.projectId || workspaces.filter(w=>w.id===workspace.id).length!==1) return null
    if (candidate.kind==='chat') {
      if (process.platform!=='win32') return null
      const ref={worktreeId:candidate.workspace,session:candidate.session,paneKey:candidate.paneKey,provider:candidate.provider}
      const title=await readChat(ref,query)
      return title ? {kind:'chat',...ref,workspace:workspace.id,projectId:target.projectId,repository:target.repository,title} : null
    }
    if (!orca.host.has('terminal.focus')) return null
    const params={workspaceId:workspace.id}
    const [panes,status]=await Promise.all([
      orca.host.call('terminal.list',params),orca.host.call('agents.list',params)
    ])
    if (panes.truncated!==false || panes.terminals.filter(p=>p.id===candidate.terminal).length!==1 ||
        ('truncated' in status && status.truncated!==false)) return null
    const agents=status.agents.filter(a=>a.terminalId===candidate.terminal)
    if (agents.length!==1 || agents[0].agent!==candidate.provider ||
        !['working','waiting','blocked'].includes(agents[0].state)) return null
    const session=agents[0].sessionId
    if (candidate.session && session!==candidate.session) return null
    if (session && status.agents.filter(a=>a.sessionId===session).length!==1) return null
    return {workspace:workspace.id,terminal:candidate.terminal,...(session ? {session} : {})}
  } catch { return null }
}

export async function focusTimelineAgent(orca:OrcaWorkerApi,match:TimelineAgent,query:LocalQuery=localQuery):Promise<boolean> {
  try {
    if (match?.kind==='chat') return process.platform==='win32' && await focusNativeChat(match,query)
    if (!match?.workspace || !nativeHandle.test(match.terminal)) return false
    return (await orca.host.call('terminal.focus',{terminalId:match.terminal})).focused===true
  } catch { return false }
}
