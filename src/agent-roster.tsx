import {pagedSection} from './item-pager'
import { atom, Box, Heading, Image, read, Row, set, Stack, Text, type Tone } from 'orca'
import { assignmentRoles, branchProgress, compactEffort, type BranchEvidence, type BranchGoal } from './assignment-effort'
import {branchFreshFor, etaStatus} from './forecast-display'
import type { DashboardTask, NativeSession, OverviewProject, Ownership, ProjectInventory, StationBranch } from './protocol'
import type {BranchPull} from './repository-activity'

type BranchReport = StationBranch & {projectId:string;at?:number}
export type RosterStation = { key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number; assigned?:number;
  branchReports?:BranchReport[]; counts?:Map<string,{assigned:number;at:number;empty:boolean}> }
type Project = Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'|'repositoryActivity'|'repositoryActivityStatus'|'policy'>

function providerName(name?:string) {
  if (/^codex$/i.test(name ?? '')) return 'Codex'
  if (/^claude(?:[ -]code)?$/i.test(name ?? '')) return 'Claude Code'
  return name
}

function freshReportAt(branch:BranchReport, stationAt:number|undefined, now:number) {
  const at=branch.at ?? stationAt
  if (at!==undefined && at<=now && now-at<branchFreshFor) return at
}

function issueObservations(scoped:readonly Project[]) {
  // Checkouts can point at the same remote. Prefer a fresh ledger read and its matching task projection.
  type Observation={project:Project; task?:DashboardTask; claim?:Ownership}
  const observed=new Map<string,Observation>()
  function prefer(a:Observation,b:Observation) {
    const first=Number(a.project.sources.claims==='current')-Number(b.project.sources.claims==='current')
    const heartbeat=(a.claim?.heartbeatAt ?? 0)-(b.claim?.heartbeatAt ?? 0)
    const detail=(o:Observation)=>Number(o.project.sources.tasks==='current')*4+Number(!!o.task?.journal)*2+Number(!!o.task)
    return (first || heartbeat || detail(a)-detail(b))>0
  }
  for (const project of scoped) {
    const tasks=new Map(project.tasks.map(task=>[task.issue,task]))
    const claims=new Map(project.claims.map(c=>['#'+c.issue,c]))
    for (const issue of new Set([...tasks.keys(),...claims.keys()])) {
      if (!/^#[1-9]\d*$/.test(issue)) continue
      const key=project.repository.toLowerCase()+'/'+issue
      const candidate={project,task:tasks.get(issue),claim:claims.get(issue)}
      const previous=observed.get(key)
      if (!previous || prefer(candidate,previous)) observed.set(key,candidate)
    }
  }
  return observed
}

const branchPageVersion = atom(0)
let branchPage = {scope:'',page:0}
export function resetBranchPage() {
  branchPage={scope:'',page:0}
}
const agentsPerPage = 3
type BranchRow = {key:string; station:string; branch:string; projectId:string; project:string; provider?:string; task?:DashboardTask;
  claimed:boolean; assignment?:string; evidence?:BranchEvidence}

function agentIdentity(station:string, repository:string, agentKey:string) {
  return JSON.stringify([station,repository,agentKey])
}

function issueProgress(project:Project|undefined, issue:number|undefined, now:number, branch?:string, session?:NativeSession):BranchGoal|undefined {
  const activity=project?.repositoryActivity
  if (!project || !activity || activity.repository.toLowerCase()!==project.repository.toLowerCase() ||
      project.repositoryActivityStatus==='unavailable' || !Number.isSafeInteger(activity.observedAt))
    return {issue,timingHint:'Waiting for repository evidence'}
  if (activity.observedAt>now || now-activity.observedAt>=branchFreshFor)
    return {issue,timingHint:'Repository observation is stale'}
  const pulls=new Map([...(activity.branchEvidence?.pulls ?? []),...activity.pulls].map(p=>[p.number,p]))
  const repository=project.repository.toLowerCase()
  const exact=(p:BranchPull)=>!!branch && !p.merged && p.headRepository?.toLowerCase()===repository && p.headRefName===branch
  const openPulls=[...pulls.values()].filter(p=>!p.merged)
  const matches=openPulls.filter(exact)
  const linkedPR=(session as (NativeSession & {linkedPR?:number})|undefined)?.linkedPR
  // The worker certifies explicit workspace links through a scoped GitHub read.
  const linked=(activity as typeof activity & {
    verifiedLinkedPulls?: {projectId:string;workspaceId:string;branch:string;pull:BranchPull}[]
  }).verifiedLinkedPulls?.find(entry=>session && entry.projectId===session.projectId &&
    entry.workspaceId===session.workspaceId && entry.branch===branch && entry.pull.number===linkedPR && exact(entry.pull))
  const observed=linkedPR===undefined ? matches.length===1 ? matches[0] : undefined : linked?.pull
  const pr=observed?.branchIssue && (!issue || issue===observed.branchIssue && observed.issues.includes(issue)) ? observed : undefined
  const hasPull=!!observed || matches.length>0
  const partial=activity.unavailableGroups?.includes('open') ||
    openPulls.some(p=>p.headRefName===branch && !p.headRepository) ||
    (activity.openPullTotal!==undefined ? activity.openPullTotal>openPulls.length :
      activity.partial || project.repositoryActivityStatus==='partial')
  const missingTarget=linkedPR!==undefined && !linked ? 'Verify the workspace pull request link' :
    matches.length>1 ? 'Select the pull request for this workspace' :
    partial ? 'Waiting for complete open PR inventory' : 'Next branch milestone: Open a pull request'
  const firstPr=!hasPull && linkedPR===undefined && branch ? (activity as typeof activity & {
    firstPrForecasts?: Array<{branch:string;eta:number;observedAt:number;samples:number;etaLow?:number;etaHigh?:number}>
  }).firstPrForecasts?.find(p=>p.branch===branch && Number.isSafeInteger(p.observedAt) &&
    p.observedAt<=now && now-p.observedAt<branchFreshFor && Number.isSafeInteger(p.samples) && p.samples>=3) : undefined
  // Optional fields also allow the roster to read snapshots from earlier workers.
  const merge=observed as (BranchPull & {
    prMergeForecastReason?:string
    prMergeCi?:string
    prMergeSteps?:BranchGoal['steps']
    prMergeBasePull?:number
  }) | undefined
  const mergeWindow=merge?.prMergeForecast
  const ci=merge?.prMergeCi
  const ciCaption=ci==='not-required' ? 'No required CI' : ci==='unknown' ? 'CI status unknown' :
    ci==='passed' ? 'CI passed' : ci==='failed' ? 'CI failed' : undefined
  const stage=observed ? observed.baseStatus==='conflict' ? 'Merge conflict' : observed.checks==='FAILURE' ? 'Checks failed' :
    observed.review==='CHANGES_REQUESTED' ? 'Changes requested' : ci==='pending' || observed.checks==='PENDING' ? 'Waiting for CI' :
    observed.draft ? 'Draft PR' : mergeWindow && ciCaption ? ciCaption : observed.review==='APPROVED' ? 'Approved' :
    observed.review==='REVIEW_REQUIRED' ? 'Awaiting review' : 'PR open' : undefined
  const mergeHint=merge && !mergeWindow && (!pr || merge.prMergeForecastReason || merge.base!==activity.base) ?
    mergeTimingHint(merge,activity.base,merge.prMergeForecastReason,ci,merge.prMergeBasePull) : undefined
  issue ??= pr?.branchIssue
  if (!issue) return {hasPull,pull:observed?.number,mergeWindow,mergeHint,firstPr,stage,steps:merge?.prMergeSteps,
    timingHint:!observed && !firstPr ? missingTarget : undefined}
  const row=activity.issues.find(item=>item.number===issue) ?? activity.branchEvidence?.issues.find(item=>item.number===issue)
  const closed=activity.closedIssues?.find(item=>item.number===issue)
  if (closed) return row ? undefined : {issue,closed:true,completedGoal:closed.completedGoal}
  const counts=row?.subIssues ?? pr?.goalChecklist
  const checklist=counts && Number.isSafeInteger(counts.total) && Number.isSafeInteger(counts.completed) &&
    counts.total>0 && counts.completed>=0 && counts.completed<=counts.total ? counts : undefined
  const prior=activity.prePrPredictions?.find(p=>p.branch===branch && p.issue===issue && (!hasPull || p.eta>now))
  const task=project.tasks.find(t=>t.issue==='#'+issue)
  const turnTimingPaused=!!task && (task.state.startsWith('Paused / ') || !!task.effortState || task.dependencies.length>0)
  const gated=(checklist && checklist.completed===checklist.total) || task && (project.policy?.mode!=='automatic' ||
    !assignmentRoles.has(task.state) || turnTimingPaused)
  const estimate=pr?.goalForecast
  const forecast=!gated && estimate && Number.isSafeInteger(estimate.percentComplete) &&
    estimate.percentComplete>=0 && estimate.percentComplete<100 && Number.isSafeInteger(estimate.samples) && estimate.samples>=3 &&
    etaStatus(estimate.eta,now)!=='missing' ? estimate : undefined
  const liveForecast=forecast && etaStatus(forecast.eta,now)==='current' ? forecast : undefined
  const window=!gated && !liveForecast ? pr?.goalForecastRange : undefined
  const reasons={history:'Limited completion history',uncertain:'Timing varies across similar PRs',
    stale:'Last PR activity is too old',unverified:'Issue closure link unverified'}
  const previous=!gated && (!hasPull || pr?.goalEligible && (pr.goalForecastReason==='history' || pr.goalForecastReason==='uncertain')) ? prior : undefined
  const timingHint=pr?.goalForecastReason ? reasons[pr.goalForecastReason] :
    observed && !pr ? 'Verify the pull request closes this issue' :
    !observed && !firstPr ? missingTarget :
    pr ? 'Waiting for issue closure evidence' : undefined
  return {issue,checklist,hasPull,pull:observed?.number,mergeWindow,mergeHint,firstPr,window,timingHint,stage,
    issueTimingPaused:!!gated,turnTimingPaused,steps:pr?.goalSteps,prior:previous,
    interval:!gated ? liveForecast ?? window ?? forecast : undefined,
    forecastRemaining:liveForecast ? 100-liveForecast.percentComplete : undefined,samples:(liveForecast ?? (window ? undefined : forecast))?.samples,
    eta:gated ? undefined : liveForecast?.eta ?? window?.eta ?? forecast?.eta ??
      (checklist && (!hasPull || pr?.goalEligible) ? row?.goalEta : undefined)}
}

function mergeTimingHint(pull:BranchPull,base:string,reason?:string,ci?:string,basePull?:number) {
  if (basePull) return 'PR merge depends on PR #'+basePull
  if (pull.base!==base) return 'PR merge depends on base branch '+pull.base
  if (pull.draft) return 'Mark the pull request ready for review'
  if (pull.baseStatus==='conflict') return 'Resolve the merge conflict'
  if (pull.review==='CHANGES_REQUESTED') return 'Address requested changes'
  if (ci==='failed' || pull.checks==='FAILURE') return 'Resolve failing checks'
  switch (reason) {
    case 'stale': return 'Waiting for fresh PR activity'
    case 'overdue': return 'PR merge estimate expired'
    case 'outside-horizon': return 'PR merge estimate beyond 7 days'
    case 'uncertain': return 'Merge timing varies across similar PRs'
    case 'blocked': return 'Resolve the PR merge blocker'
    case 'rework': return 'Waiting for a revised PR head'
  }
  if (ci==='unknown' || !ci && (pull.checks==='UNKNOWN' || !pull.checks)) return 'Waiting for CI evidence on this head'
  if (ci==='not-required') return reason==='history' ? 'No required CI. PR merge needs comparable history.' : 'No required CI on this base'
  if (!ci && pull.checks==='NONE') return 'No CI checks reported for this head'
  if (reason==='unverified') return 'Confirm the PR head and merge requirements'
  return 'PR merge ETA needs more comparable history'
}

function withRepositoryActivity(projects:readonly Project[], now:number) {
  // The overview transports one activity window per canonical origin, even for several checkouts.
  const origins=new Map<string,NonNullable<Project['repositoryActivity']>>()
  for (const project of projects) {
    const data=project.repositoryActivity, origin=project.repository.toLowerCase()
    if (data && data.repository.toLowerCase()===origin && project.repositoryActivityStatus!=='unavailable' && data.observedAt<=now &&
        data.observedAt>(origins.get(origin)?.observedAt ?? 0)) origins.set(origin,data)
  }
  return projects.map(p=>{
    const data=origins.get(p.repository.toLowerCase())
    return data ? {...p,repositoryActivity:data,repositoryActivityStatus:undefined} : p
  })
}

export function compactTeamRoster(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string) {
  return branchRoster(stations,projects,inventory,pausedProject)
}

export function projectActiveBranches(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    projectId:string, pausedProject?:string) {
  return <Stack gap="sm"><Heading level={2}>Branch progress</Heading>
    {branchRoster(stations,projects,inventory,pausedProject,projectId)}
  </Stack>
}

function branchRoster(stations:readonly RosterStation[], allProjects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string, projectId?:string) {
  const now=Date.now()
  const projects=withRepositoryActivity(allProjects,now).filter(p=>projectId===undefined || p.projectId===projectId)
  const rows:BranchRow[]=[]
  const visibleProjects=new Set(inventory?.projects.filter(p=>p.local && !p.hidden && p.kind==='git' &&
    (projectId===undefined || p.id===projectId)).map(p=>p.id))
  const localSessions=(inventory?.nativeSessions ?? []).filter(s=>s.local===true && visibleProjects.has(s.projectId))
  const projectNames=new Map(inventory?.projects.map(p=>[p.id,p.name]))
  const byProject=new Map(projects.filter(p=>p.repository).map(p=>[p.projectId,p]))
  function stationFresh(at:number) { return at<=now && now-at<30*60_000 }
  const stationByKey=new Map(stations.filter(s=>s.state==='Connected' && s.title.trim() &&
    (s.observedAt===undefined || stationFresh(s.observedAt))).map(s=>[s.key,s]))
  const localStation=inventory?.localStation
  if (localStation?.name.trim() && stationFresh(localStation.at)) {
    stationByKey.set('local',{...stationByKey.get('local'),key:'local',title:localStation.name,
      detail:'',state:'Connected',tone:'success',observedAt:localStation.at})
  }
  const selected=inventory?.projects.find(p=>p.id===projectId)
  const locallyIdle=selected?.working===0 && !selected.partial && !!inventory?.nativeSessions && !inventory.nativeSessionsPartial &&
    !inventory.directoryPartial
  const selectedName=selected?.name || projects[0]?.repository || projectId
  const sessionKey=(project:string,workspace:string,terminal:string)=>JSON.stringify([project,workspace,terminal])
  const linked=new Set<string>()
  const managed=new Set<string>()
  const localIds=new Set(allProjects.map(p=>p.localInstallation))
  const originByProject=new Map(allProjects.map(p=>[p.projectId,p.repository.toLowerCase()]))
  type ObservedReport = {report:BranchReport; project:Project; station:string; at:number; key?:string}
  const keyedReports=new Map<string,ObservedReport>()
  const legacyReports:ObservedReport[]=[]
  for (const station of stationByKey.values()) {
    if (station.key==='local' || localIds.has(station.key)) continue
    for (const report of station.branchReports ?? []) {
      const project=byProject.get(projectId ?? report.projectId)
      if (!project || (inventory && !visibleProjects.has(project.projectId))) continue
      const repository=project.repository.toLowerCase()
      if (repository!==originByProject.get(report.projectId)) continue
      const at=freshReportAt(report,station.observedAt,now)
      if (at===undefined) continue
      if (!report.agentKey) legacyReports.push({report,project,station:station.key,at})
      else {
        const key=agentIdentity(station.key,repository,report.agentKey)
        const prior=keyedReports.get(key)
        if (!prior || at>prior.at || (at===prior.at && report.projectId===project.projectId && prior.report.projectId!==project.projectId))
          keyedReports.set(key,{report,project,station:station.key,at,key})
      }
    }
  }
  const reports=[...keyedReports.values(),...legacyReports]
  const supersededReports=new Set<ObservedReport>()
  const nativeIdentity=new Map<NativeSession,string>()
  const nativeAgents=new Map<string,NativeSession>()
  const sessionsByTerminal=new Map<string,Map<string,NativeSession>>()
  for (const session of localSessions) {
    const key=session.agentKey ? agentIdentity('local',originByProject.get(session.projectId) || session.projectId,session.agentKey) :
      session.terminalId ? sessionKey(session.projectId,session.workspaceId,session.terminalId) :
        JSON.stringify([session.projectId,session.workspaceId,null,nativeIdentity.size])
    nativeIdentity.set(session,key)
    const prior=nativeAgents.get(key)
    if (!prior || (prior.state==='done' && session.state!=='done') || (!prior.branch && session.branch)) nativeAgents.set(key,session)
    if (session.terminalId) {
      const terminal=sessionKey(session.projectId,session.workspaceId,session.terminalId)
      const candidates=sessionsByTerminal.get(terminal) ?? new Map<string,NativeSession>()
      if (!candidates.has(key)) candidates.set(key,session)
      sessionsByTerminal.set(terminal,candidates)
    }
  }
  for (const {project,claim,task} of issueObservations(projects.filter(p=>p.repository)).values()) {
    if (!task) continue
    const native=task.journal && task.nativeSession
    const candidates=native && sessionsByTerminal.get(sessionKey(project.projectId,native.workspace,native.terminal))
    const receipt=candidates?.size===1 ? candidates.values().next().value : undefined
    const local=claim?.installation===project.localInstallation
    const matchingSessions=!task.journal && local && claim?.branch ? [...nativeAgents.values()].filter(s=>
      s.state!=='done' && originByProject.get(s.projectId)===project.repository.toLowerCase() &&
      s.branch===claim.branch && providerName(s.provider)===providerName(task.agent)) : []
    const issueSessions=matchingSessions.filter(s=>s.linkedIssue?.number===claim?.issue &&
      s.linkedIssue?.repository.toLowerCase()===project.repository.toLowerCase())
    if (issueSessions.length>1) continue
    const session=receipt || issueSessions[0]
    const identity=session && nativeIdentity.get(session)
    // A reused terminal can belong to a different agent entirely.
    if (task.journal && (!session || session.state==='done' || providerName(session.provider)!==providerName(task.agent))) continue
    if (session?.linkedIssue && (session.linkedIssue.repository.toLowerCase()!==project.repository.toLowerCase() ||
        session.linkedIssue.number!==claim?.issue)) continue
    // The local review or author checkout can differ from the published claim branch.
    const receiptBranch=task.nativeSession?.branch
    if (session && (!session.branch || (receiptBranch && session.branch!==receiptBranch) ||
        (!receiptBranch && !session.linkedIssue && session.branch!==claim?.branch))) continue
    const paused=(project.projectId===pausedProject && claim?.installation===project.localInstallation) || task.state.startsWith('Paused / ')
    if (identity && receipt && (!claim || task.execution===claim.execution) && (paused || (claim && claim.expiresAt<=now))) linked.add(identity)
    const phase=task.state.replace(/^Paused \/ /,'')
    const goal=issueProgress(project,claim?.issue,now,session?.branch || claim?.branch,session)
    if (goal?.closed) continue
    const suspended=paused ? 'paused' : task.effortState
    if (identity && suspended && !projectId && claim?.execution===task.execution) linked.add(identity)
    const role=phase==='REVIEWING' ? 'reviewer' : 'author'
    const assignment=assignmentRoles.get(phase)
    if (!assignment || task.role!==role || (!suspended && task.stage!==(role==='reviewer'?'review':'active')) ||
        !claim || claim.expiresAt<=now || claim.heartbeatAt>now || !task.execution || task.execution!==claim.execution ||
          project.sources.claims!=='current' || (!task.journal && project.sources.tasks!=='current')) continue
    if (!task.journal && now-claim.heartbeatAt>=15*60_000) continue
    const station=local?'local':claim.installation
    const report=stationByKey.get(station)
    const matchingReports=reports.filter(({project:source,report:b,station:owner})=>owner===station &&
      source.repository.toLowerCase()===project.repository.toLowerCase() && b.branch===claim.branch &&
      providerName(b.provider)===providerName(task.agent))
    // A claim has no agent key. Associate its role only when the issue identifies a single keyed agent.
    const issueReports=matchingReports.filter(({report:b})=>b.issue===claim.issue)
    const issueAgents=issueReports.filter(({key})=>key)
    if (issueAgents.length>1) continue
    const peer=issueAgents[0] ?? issueReports.sort((a,b)=>b.at-a.at)[0]
    if (peer && suspended && peer.at>claim.heartbeatAt) continue
    if (peer && suspended) supersededReports.add(peer)
    const witness=peer && (peer.key || peer.at>=claim.heartbeatAt) ? peer.report : undefined
    if (suspended && !projectId) continue
    if (peer && !projectId && witness?.state) {
      supersededReports.add(peer)
      continue
    }
    if (session && !projectId && session.state!=='working') continue
    if (!peer && matchingReports.some(({key,report:b})=>key && !b.issue)) continue
    if (!session && matchingSessions.some(s=>!s.linkedIssue)) continue
    const proof=report?.counts?.get(project.repository.toLowerCase())
    const empty=!!proof?.empty && proof.at>=claim.heartbeatAt && now-proof.at<branchFreshFor
    if (empty && (!projectId || !goal)) continue
    if (task.journal) {
      if (!local) continue
      if (!suspended && session?.state!=='working' && !(projectId && (session?.state==='waiting' || session?.state==='blocked'))) continue
    } else {
      // Shared role reports are read from the claim's exact heartbeat, generation and execution.
      const assigned=report?.counts ? proof?.assigned : report?.assigned
      const idleAfterClaim=assigned===0 && (proof?.at ?? report?.observedAt ?? now)>=claim.heartbeatAt
      if (!session && !empty && !witness && !suspended && (idleAfterClaim || (local && locallyIdle))) continue
    }
    const branch=session?.branch || claim.branch
    if (branch) {
      const key=identity || peer?.key || JSON.stringify([station,project.repository,claim.issue,claim.execution])
      if (managed.has(key)) continue
      managed.add(key)
      if (identity) linked.add(identity)
      if (peer) supersededReports.add(peer)
      rows.push({key,station,branch,projectId:project.projectId,project:projectNames.get(project.projectId) || project.repository,
        provider:session?.provider || task.agent,task,assignment,claimed:!session?.branch,evidence:{
          goal,state:suspended ?? witness?.state ?? (empty ? 'last-known' : session?.state==='waiting' || session?.state==='blocked' ? session.state : undefined),
          turn:session ? session.forecast : peer && witness?.forecast && witness.forecast.observedAt<=peer.at ? witness.forecast : undefined,
          turnRange:session?.forecastRange,
          turnUnavailable:session ? session.forecastUnavailable : witness?.unavailable}})
    }
  }
  for (const [key,session] of nativeAgents) {
    if (!session.branch || session.state==='done') continue
    const project=byProject.get(session.projectId)
    const issue=session.linkedIssue
    const linkedTask=issue && issue.repository.toLowerCase()===project?.repository.toLowerCase()
    const goal=issueProgress(project,linkedTask ? issue.number : undefined,now,session.branch,session) ??
      (linkedTask ? {issue:issue.number} : undefined)
    if (goal?.closed || (!projectId && session.state!=='working') || linked.has(key)) continue
    rows.push({key,station:'local',branch:session.branch,projectId:session.projectId,project:projectNames.get(session.projectId) ||
      project?.repository || 'Unknown project',provider:session.provider,claimed:false,
      evidence:{goal,state:session.projectId===pausedProject ? 'paused' : session.state==='working' ? undefined : session.state,
        turn:session.forecast,turnRange:session.forecastRange,turnUnavailable:session.forecastUnavailable}})
  }
  const reportKey=(station:string,repository:string,branch:string,provider?:string)=>
    JSON.stringify([station,repository.toLowerCase(),branch,providerName(provider)?.toLowerCase()])
  const represented=new Map<string,Set<number|undefined>>()
  function noteRepresentation(key:string, issue:number|undefined) {
    const issues=represented.get(key) ?? new Set<number|undefined>()
    issues.add(issue)
    represented.set(key,issues)
  }
  for (const row of rows) {
    noteRepresentation(reportKey(row.station,byProject.get(row.projectId)?.repository || '',row.branch,row.provider),
      row.task ? Number(row.task.issue.slice(1)) : row.evidence?.goal?.issue)
  }
  for (const {station,project,report} of [...keyedReports.values(),...supersededReports]) {
    // An aggregate cannot identify an additional agent already represented by a keyed row or claim.
    noteRepresentation(reportKey(station,project.repository,report.branch,report.provider),report.issue)
  }
  for (const observed of reports) {
    const {key,station,project,report}=observed
    if (supersededReports.has(observed)) continue
    const goal=issueProgress(project,report.issue,now,report.branch) ?? (report.issue ? {issue:report.issue} : undefined)
    if (goal?.closed || (report.state && !projectId)) continue
    const group=reportKey(station,project.repository,report.branch,report.provider)
    const issue=report.issue ?? goal?.issue
    if (!key) {
      const issues=represented.get(group)
      if (issues && (issues.has(undefined) || issues.has(issue) || !issue)) continue
      noteRepresentation(group,issue)
    }
    rows.push({key:key ?? JSON.stringify([group,issue]),station,projectId:project.projectId,
      project:projectNames.get(project.projectId) || project.repository,branch:report.branch,provider:report.provider,
      claimed:false,evidence:{goal,state:report.state,
        turn:report.forecast && report.forecast.observedAt<=observed.at ? report.forecast : undefined,
        turnUnavailable:report.unavailable}})
  }
  rows.sort((a,b)=>Number(b.station==='local')-Number(a.station==='local') ||
    a.station.localeCompare(b.station) || a.project.localeCompare(b.project) || a.branch.localeCompare(b.branch) ||
    Number(!!b.task)-Number(!!a.task) || a.key.localeCompare(b.key))
  const byBranch=new Map<string,BranchRow[]>()
  for (const row of rows) {
    if (projectId===undefined && !stationByKey.has(row.station)) continue
    const key=projectId===undefined ? JSON.stringify([row.station,row.projectId,row.branch]) : row.branch
    const members=byBranch.get(key)
    if (members) members.push(row)
    else byBranch.set(key,[row])
  }
  type AgentEntry = {row:BranchRow;detail:string}
  // Keep agents on the same branch together within each tier, then cap the page by agent count.
  const pullRequests:AgentEntry[]=[], measured:AgentEntry[]=[], other:AgentEntry[]=[]
  for (const members of byBranch.values()) {
    const activeBar=members.some(({evidence})=>evidence && !evidence.state && !evidence.goal?.closed &&
      branchProgress(evidence,now).remaining!==undefined)
    const tier=members.some(row=>row.evidence?.goal?.hasPull) ? pullRequests : activeBar ? measured : other
    const providerCounts=new Map<string,number>()
    const providerOffsets=new Map<string,number>()
    const providerGroup=(row:BranchRow)=>JSON.stringify([row.station,providerName(row.provider)])
    for (const row of members) {
      const key=providerGroup(row)
      providerCounts.set(key,(providerCounts.get(key) ?? 0)+1)
    }
    for (const row of members) {
      const key=providerGroup(row)
      const offset=(providerOffsets.get(key) ?? 0)+1
      providerOffsets.set(key,offset)
      const name=providerName(row.provider) || 'Unknown agent'
      const provider=(providerCounts.get(key) ?? 0)>1 ? name+' '+offset : name
      const issue=row.task?.issue ?? (row.evidence?.goal?.issue ? '#'+row.evidence.goal.issue : undefined)
      const details=projectId===undefined ? [row.project,provider,issue] :
        [issue,provider,row.assignment,stationByKey.get(row.station)?.title]
      tier.push({row,detail:details.filter(Boolean).join(' · ')})
    }
  }
  const agents=pullRequests.concat(measured,other)
  const scope=JSON.stringify([projectId ?? null,projects.map(p=>[p.projectId,p.repository.toLowerCase()]).sort()])
  read(branchPageVersion)
  const pages=Math.ceil(agents.length/agentsPerPage)
  const page=branchPage.scope===scope ? Math.min(branchPage.page,Math.max(0,pages-1)) : 0
  // Remember the displayed page even if the branch feed shrinks and subsequently grows.
  branchPage={scope,page}
  const changePage=(next:number)=>{
    branchPage={scope,page:next}
    set(branchPageVersion,read(branchPageVersion)+1)
  }
  const start=page*agentsPerPage
  return <Stack gap="xs">
    {pagedSection(page,pages,changePage,agents.slice(start,start+agentsPerPage).map(({row,detail},i)=>{
      const previous=i===0 ? undefined : agents[start+i-1]
      const heading=projectId===undefined && row.claimed && row.task?.role==='reviewer' ? 'Under review · '+row.branch : row.branch
      return <Box key={row.key} gap="xs" minWidth={0}>
        {projectId===undefined && previous?.row.station!==row.station &&
          <Row gap="xs" align="center"><Box width={16} height={16} shrink={false}>
            <Image src="assets/workstation.png" size="full" fit="contain" alt=""/></Box>
            <Text weight="semibold" size="sm" truncate>{stationByKey.get(row.station)?.title}</Text></Row>}
        {compactEffort(heading,detail,projectId!==undefined,row.evidence,now)}
      </Box>
    }),{height:212,gap:'xs'})}
    {agents.length===0 && <Text muted size="sm">{projectId===undefined ? 'No active branches reported.' : locallyIdle ?
      'No local agents are working on a branch in '+selectedName+'.' : 'No active branches reported for '+selectedName+'.'}</Text>}
    {inventory?.nativeSessionsPartial && <Text muted size="xs">Orca session inventory is incomplete.</Text>}
  </Stack>
}
