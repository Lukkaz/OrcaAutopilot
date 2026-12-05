import { localQuery, record, type LocalQuery } from './native-chat-focus'

export type RetirementTarget = {
  id:string; projectId:string; path:string; branch:string; head:string; completedPanes:{paneKey:string;state:string}[]
}

function result(response:unknown) {
  if (!record(response) || response.ok!==true || !record(response.result) || response.result.truncated===true)
    throw new Error('Incomplete Orca retirement inventory')
  return response.result
}

function workspaceKey(id:string) {
  id=id.replace(/^id:/,'')
  return process.platform==='win32' ? id.replaceAll('\\','/').toLowerCase() : id
}

// Called only for the author and review workspaces in the pipeline cleanup journal.
export async function verifyRetirement(target:RetirementTarget, focus:()=>Promise<string|undefined>, query:LocalQuery=localQuery) {
  const selector=target.id.startsWith('identity:wt2:local:') ? target.id : 'id:'+target.id
  const row=result(await query(['worktree','show','--worktree',selector])).worktree
  const legacy=target.projectId+'::'+target.path.replaceAll('\\','/')
  if (!record(row) || !record(row.identity) || typeof row.instanceId!=='string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(row.instanceId) ||
      row.identity.executionHostId!=='local' || row.identity.instanceId!==row.instanceId ||
      row.identity.key!=='wt2:local:'+row.instanceId || typeof row.id!=='string' || workspaceKey(row.id)!==workspaceKey(legacy) ||
      typeof row.path!=='string' || workspaceKey(row.path)!==workspaceKey(target.path) ||
      row.repoId!==target.projectId || row.hostId!=='local' || row.isMainWorktree!==false || row.isBare!==false ||
      row.isPinned!==false || row.isArchived!==false || !Array.isArray(row.childWorktreeIds) || row.childWorktreeIds.length ||
      !['completed','in-progress'].includes(String(row.workspaceStatus)) ||
      row.branch!=='refs/heads/'+target.branch || row.head!==target.head)
    throw new Error('Owned worktree identity or native workspace status changed')

  const identity='identity:'+row.identity.key
  const ids=[identity,row.id].map(workspaceKey)
  if (!ids.includes(workspaceKey(target.id))) throw new Error('Owned worktree instance changed')
  const [automationReply,tabReply,agentReply,focused]=await Promise.all([
    query(['automations','list']), query(['tab','list','--worktree',identity]),
    query(['agent','list','--worktree',identity]), focus()
  ])
  if (!focused || !/^(?:identity:wt2:|folder:|.+::)/.test(focused) || ids.includes(workspaceKey(focused))) throw new Error('Preserve the focused or unidentified workspace')
  const schedules=result(automationReply)
  const reservations=schedules.automations
  if (schedules.orphanCount!==0 || !Array.isArray(reservations) || reservations.some(a=>{
    if (!record(a)) return true
    if (typeof a.workspaceId==='string' && ids.includes(workspaceKey(a.workspaceId))) return true
    if (a.workspaceMode==='new_per_run') return false
    return a.workspaceMode!=='existing' || typeof a.workspaceId!=='string' || !a.workspaceId
  }))
    throw new Error('Worktree is reserved by an automation or its schedule is unverified')
  const {tabs}=result(tabReply)
  if (!Array.isArray(tabs) || tabs.length) throw new Error('Worktree has browser tabs or incomplete tab inventory')
  const agents=result(agentReply)
  if (agents.truncated!==false || !record(agents.hostScope) || !Array.isArray(agents.hostScope.hostIds) ||
      !agents.hostScope.hostIds.includes('local') || !Array.isArray(agents.agents) || agents.agents.some(a=>
        !record(a) || a.hostId!=='local' || a.worktreeId!==row.id || a.kind!=='terminal' ||
        !['done','waiting'].includes(String(a.state)) || typeof a.paneKey!=='string' || !target.completedPanes.some(p=>p.paneKey===a.paneKey && p.state===a.state)))
    throw new Error('Worktree contains an active or unrelated native session')
  return identity
}
