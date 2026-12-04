import { branchFreshFor } from './forecast-display'
import type { OverviewProject, ProjectInventory, Station } from './protocol'

type ProjectEvidence=Pick<OverviewProject,'projectId'|'repository'|'localInstallation'|'sources'|'claims'|'stations'|'tasks'>

// Branches describe distinct work. Two sessions on the same branch are still two agents.
export function projectWorkEvidence(projectId:string,repo:string|undefined,base:string|undefined,inventory:ProjectInventory|null,
    project:ProjectEvidence|undefined,now=Date.now()) {
  const selected=inventory?.projects.find(p=>p.id===projectId && p.local && !p.hidden && p.kind==='git')
  const sessions=(inventory?.nativeSessions ?? []).filter(s=>selected && s.projectId===projectId && s.local===true && s.state!=='done')
  const branches:{branch:string;issue?:number}[]=[]
  const issues=new Set<number>()
  function observe(branch:string|undefined,issue:number|undefined,working:boolean) {
    if (!repo) return
    if (issue!==undefined && Number.isSafeInteger(issue) && issue>0) issues.add(issue)
    if (working && branch && base && branch!==base) branches.push({branch,...(issue && {issue})})
  }
  const scoped=!!repo && project?.projectId===projectId && project.repository.toLowerCase()===repo.toLowerCase()
  const claims=scoped && project.sources.claims!=='unavailable' ? project.claims.filter(c=>c.heartbeatAt<=now && now<c.expiresAt) : []
  const receipts=scoped ? project.tasks.filter(t=>t.journal && t.nativeSession && t.stage!=='complete') : []
  const terminals=new Set<string>()
  let working=0
  for (const s of sessions) {
    if (s.state==='working' && (!s.terminalId || !terminals.has(s.terminalId))) working++
    if (s.state==='working' && s.terminalId) terminals.add(s.terminalId)
    const linked=s.linkedIssue?.repository.toLowerCase()===repo?.toLowerCase() ? s.linkedIssue?.number : undefined
    let issue=linked
    if (!s.linkedIssue && s.terminalId) {
      const matches=receipts.filter(t=>t.nativeSession!.workspace===s.workspaceId && t.nativeSession!.terminal===s.terminalId &&
        t.agent && t.agent.toLowerCase()===s.provider.toLowerCase() && /^#[1-9]\d*$/.test(t.issue) &&
        !claims.some(c=>'#'+c.issue===t.issue && (c.installation!==project?.localInstallation || c.execution!==t.execution || c.branch && c.branch!==s.branch)))
      if (matches.length===1) issue=Number(matches[0].issue.slice(1))
    }
    observe(s.branch,issue,s.state==='working')
  }
  const localCount=selected?.localWorking ?? working
  const nativeComplete=selected?.localWorking!==undefined || !!selected &&
    (selected.working===0 && !selected.partial || !!inventory?.nativeSessions && !inventory.nativeSessionsPartial && !selected.partial)
  let peersComplete=scoped && project.sources.stations==='current'
  let branchesComplete=!!selected && (selected.working===0 && !selected.partial || !!inventory?.nativeSessions && !inventory.nativeSessionsPartial)
  let peerCount=0
  const peers=new Map<string,Station>()
  if (scoped) {
    for (const t of project.tasks) if (t.journal && t.stage==='queue' && /^(QUEUED|READY)$/i.test(t.state) && /^#[1-9]\d*$/.test(t.issue))
      issues.add(Number(t.issue.slice(1)))
    for (const claim of claims) observe(claim.branch,claim.issue,true)
    if (project.sources.stations!=='unavailable') for (const peer of project.stations) {
      if (peer.id===project.localInstallation) continue
      const prior=peers.get(peer.id)
      if (!prior || peer.at>prior.at) peers.set(peer.id,peer)
    }
  }
  for (const peer of peers.values()) {
    if (now-peer.at>=30*60_000) continue
    if (!peer.name || peer.at>now || now-peer.at>=branchFreshFor) {
      peersComplete=false
      branchesComplete=false
      continue
    }
    const seen=new Set<string>()
    for (const b of peer.branches ?? []) {
      if (!b.state) seen.add(JSON.stringify([b.branch,b.provider.toLowerCase()]))
      observe(b.branch,b.issue,!b.state)
    }
    const exact=peer.workingAgents
    if (exact!==undefined && Number.isSafeInteger(exact) && exact>=seen.size) peerCount+=exact
    else {
      peerCount+=seen.size
      if (seen.size || !peer.branches || peer.branchesPartial) peersComplete=false
    }
    if (!peer.branches || peer.branchesPartial) branchesComplete=false
  }
  // Without an installation ID a report may belong to this host. Retain only a safe lower bound.
  const overlap=!project?.localInstallation && localCount>0 && peerCount>0
  return {active:overlap ? Math.max(localCount,peerCount) : localCount+peerCount,
    activeComplete:nativeComplete && peersComplete && !overlap,activeObserved:nativeComplete || working>0 || peersComplete || peerCount>0,
    branchesComplete:branchesComplete && scoped && project.sources.stations==='current',
    branchIssues:[...issues],branches}
}
