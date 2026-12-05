import {pagedSection} from './item-pager'
import { atom, Box, Heading, Image, read, Row, set, Stack, Text, type Tone } from 'orca'
import { assignmentRoles, branchProgress, compactEffort, type BranchEvidence, type BranchGoal } from './assignment-effort'
import {branchFreshFor} from './forecast-display'
import type {BranchPull} from './repository-activity'
import type { DashboardTask, OverviewProject, Ownership, ProjectInventory, StationBranch } from './protocol'

export type RosterStation = { key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number; assigned?:number;
  branchReports?:(StationBranch & {projectId:string;at?:number})[]; counts?:Map<string,{assigned:number;at:number;empty:boolean}> }
type Project = Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'|'repositoryActivity'|'repositoryActivityStatus'|'policy'>

function providerName(name?:string) {
  if (/^codex$/i.test(name ?? '')) return 'Codex'
  if (/^claude(?:[ -]code)?$/i.test(name ?? '')) return 'Claude Code'
  return name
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
const branchesPerPage = 3
type BranchRow = {station:string; branch:string; projectId:string; project:string; provider?:string; task?:DashboardTask; claimed:boolean;
  evidence?:BranchEvidence; sessionKey?:string}

function branchStage(pr:BranchPull,base:string,pulls:readonly BranchPull[],repository:string) {
  const ci:Record<string,string>={PENDING:'CI running',FAILURE:'CI failed',SUCCESS:'CI passed'}
  const reviews:Record<string,string>={REVIEW_REQUIRED:'Awaiting review',CHANGES_REQUESTED:'Changes requested'}
  const target=pr.base!==base && base ? (pulls.some(other=>!other.merged &&
    other.headRepository===repository && other.headRefName===pr.base) ?
    'Waiting for '+pr.base+' to merge' : 'Targets '+pr.base) : undefined
  const merge={conflict:'Merge conflict',blocked:'Merge blocked',behind:'Branch behind base'}
  return [(pr.draft?'Draft PR #':'PR #')+pr.number,ci[pr.checks],reviews[pr.review],pr.baseStatus && merge[pr.baseStatus],target]
    .filter(Boolean).join(' · ')
}

function issueProgress(project:Project|undefined, issue:number|undefined, now:number, branch?:string):BranchGoal|undefined {
  const activity=project?.repositoryActivity
  if (!project || !activity || activity.repository.toLowerCase()!==project.repository.toLowerCase() ||
      project.repositoryActivityStatus==='unavailable' || !Number.isSafeInteger(activity.observedAt) ||
      activity.observedAt>now || now-activity.observedAt>=branchFreshFor) return
  const pulls=activity.branchEvidence ? [...activity.pulls,...activity.branchEvidence.pulls] : activity.pulls
  const repository=project.repository.toLowerCase()
  const matches=branch ? pulls.filter(p=>!p.merged && p.headRepository===repository && p.headRefName===branch) : []
  const pr=matches.length===1 && matches[0].branchIssue &&
    (!issue || issue===matches[0].branchIssue && matches[0].issues.includes(issue)) ? matches[0] : undefined
  const stage=matches.length===1 ? (pr ? '' : 'Observed ')+branchStage(matches[0],activity.base,pulls,repository) :
    matches.length ? 'Open PRs '+matches.map(p=>'#'+p.number).join(', ') : undefined
  issue ??= pr?.branchIssue
  if (!issue) {
    if (matches.length===1 && matches[0].goalLinkMissing) {
      const observed=matches[0]
      return {stage,pull:observed.number,mergeWindow:observed.prMergeForecast,timingHint:observed.base!==activity.base ?
        'PR merge timing depends on the base branch.' : 'PR merge ETA needs more comparable history.'}
    }
    if (stage) return {stage}
    return
  }
  const row=activity.issues.find(item=>item.number===issue) ?? activity.branchEvidence?.issues.find(item=>item.number===issue)
  const closed=activity.closedIssues?.find(item=>item.number===issue)
  if (closed) return row || pr ? undefined : {issue,closed:true,completedGoal:closed.completedGoal}
  const counts=row?.subIssues ?? pr?.goalChecklist
  const checklist=counts && Number.isSafeInteger(counts.total) && Number.isSafeInteger(counts.completed) &&
    counts.total>0 && counts.completed>=0 && counts.completed<=counts.total ? counts : undefined
  if (!stage && !checklist) return row ? {issue,timingHint:'Issue #'+issue+' has no measured completion estimate.'} : undefined
  const task=project.tasks.find(t=>t.issue==='#'+issue)
  const gated=(checklist && checklist.completed===checklist.total) || task && (project.policy?.mode!=='automatic' ||
    !assignmentRoles.has(task.state) || task.effortState || task.dependencies.length>0)
  const estimate=pr?.goalForecast
  const forecast=!gated && estimate && Number.isSafeInteger(estimate.percentComplete) &&
    estimate.percentComplete>=0 && estimate.percentComplete<100 && Number.isSafeInteger(estimate.samples) && estimate.samples>=3 &&
    Number.isSafeInteger(estimate.eta) && estimate.eta>now && estimate.eta-now<=7*86400_000 ? estimate : undefined
  const window=!gated && !forecast ? pr?.goalForecastRange : undefined
  const timingHint=pr && pr.base!==activity.base ? 'ETA depends on the base branch merging.' :
    pr?.baseStatus==='conflict' ? 'Resolve the merge conflict for an ETA.' :
    pr?.checks==='FAILURE' ? 'Completion timing depends on the failing checks.' :
    pr?.checks==='PENDING' ? 'Completion timing depends on pending checks.' :
    pr?.review==='CHANGES_REQUESTED' ? 'Completion timing depends on review changes.' :
    pr?.goalEligible && !checklist ? 'Too few comparable issue completions for an ETA.' : undefined
  return {issue,checklist,stage,window,timingHint,forecastRemaining:forecast ? 100-forecast.percentComplete : undefined, samples:forecast?.samples,
    eta:gated ? undefined : forecast?.eta ?? (checklist && (!stage || pr?.goalEligible) ? row?.goalEta : undefined)}
}

export function compactTeamRoster(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string) {
  // The overview transports one activity window per canonical origin, even for several checkouts.
  const origins=new Map<string,NonNullable<Project['repositoryActivity']>>()
  for (const project of projects) {
    const data=project.repositoryActivity, origin=project.repository.toLowerCase()
    if (data && data.repository.toLowerCase()===origin && project.repositoryActivityStatus!=='unavailable' &&
        data.observedAt>(origins.get(origin)?.observedAt ?? 0)) origins.set(origin,data)
  }
  const scoped=projects.map(p=>({...p,repositoryActivity:origins.get(p.repository.toLowerCase())}))
  return branchRoster(stations,scoped,inventory,pausedProject)
}

export function projectActiveBranches(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    projectId:string, pausedProject?:string) {
  return <Stack gap="sm"><Heading level={2}>Branch progress</Heading>
    {branchRoster(stations,projects.filter(p=>p.projectId===projectId),inventory,pausedProject,projectId)}
  </Stack>
}

function branchRoster(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string, projectId?:string) {
  const now=Date.now()
  const rows:BranchRow[]=[]
  const visibleProjects=new Set(inventory?.projects.filter(p=>p.local && !p.hidden && p.kind==='git' &&
    (projectId===undefined || p.id===projectId)).map(p=>p.id))
  const localSessions=(inventory?.nativeSessions ?? []).filter(s=>s.local===true && visibleProjects.has(s.projectId))
  const projectNames=new Map(inventory?.projects.map(p=>[p.id,p.name]))
  const byProject=new Map(projects.filter(p=>p.repository).map(p=>[p.projectId,p]))
  const stationByKey=new Map(stations.filter(s=>s.state==='Connected' && s.title.trim() &&
    (s.observedAt===undefined || (s.observedAt<=now && now-s.observedAt<30*60_000))).map(s=>[s.key,s]))
  const selected=inventory?.projects.find(p=>p.id===projectId)
  const locallyIdle=selected?.working===0 && !selected.partial && !!inventory?.nativeSessions && !inventory.nativeSessionsPartial &&
    !inventory.directoryPartial
  const selectedName=selected?.name || projects[0]?.repository || projectId
  const sessionKey=(project:string,workspace:string,terminal:string)=>JSON.stringify([project,workspace,terminal])
  const linked=new Set<string>()
  const sessionIndex=new Map(localSessions.flatMap(s=>s.terminalId ?
    [[sessionKey(s.projectId,s.workspaceId,s.terminalId),s] as const] : []))
  for (const {project,claim,task} of issueObservations(projects.filter(p=>p.repository)).values()) {
    if (!task) continue
    const native=task.journal && task.nativeSession
    const key=native && sessionKey(project.projectId,native.workspace,native.terminal)
    const session=key ? sessionIndex.get(key) : undefined
    // A reused terminal can belong to a different agent entirely.
    if (task.journal && (!session || session.state==='done' || providerName(session.provider)!==providerName(task.agent))) continue
    if (session?.linkedIssue && (session.linkedIssue.repository.toLowerCase()!==project.repository.toLowerCase() ||
        session.linkedIssue.number!==claim?.issue)) continue
    // The local review or author checkout can differ from the published claim branch.
    const receiptBranch=task.nativeSession?.branch
    if (session && (!session.branch || (receiptBranch && session.branch!==receiptBranch) ||
        (!receiptBranch && !session.linkedIssue && session.branch!==claim?.branch))) continue
    const paused=(project.projectId===pausedProject && claim?.installation===project.localInstallation) || task.state.startsWith('Paused / ')
    if (key && (!claim || task.execution===claim.execution) && (paused || (claim && claim.expiresAt<=now))) linked.add(key)
    const phase=task.state.replace(/^Paused \/ /,'')
    const goal=issueProgress(project,claim?.issue,now,session?.branch || claim?.branch)
    if (goal?.closed) continue
    if (paused && !goal) continue
    const suspended=paused ? 'paused' : task.effortState
    if (suspended && (!projectId || !goal)) { if (key && claim?.execution===task.execution) linked.add(key); continue }
    const role=phase==='REVIEWING' ? 'reviewer' : 'author'
    if (!assignmentRoles.has(phase) || task.role!==role || (!suspended && task.stage!==(role==='reviewer'?'review':'active')) ||
        !claim || claim.expiresAt<=now || claim.heartbeatAt>now || !task.execution || task.execution!==claim.execution ||
          project.sources.claims!=='current' || (!task.journal && project.sources.tasks!=='current')) continue
    const local=claim.installation===project.localInstallation
    // An explicit suspended report is valid only for the selected project.
    const station=local?'local':claim.installation
    const witness=stationByKey.get(station)?.branchReports?.find(b=>b.projectId===project.projectId &&
      b.branch===claim.branch && b.issue===claim.issue && providerName(b.provider)===providerName(task.agent) &&
      b.state && b.at!==undefined && b.at>=claim.heartbeatAt && b.at<=now && now-b.at<branchFreshFor)
    const proof=stationByKey.get(station)?.counts?.get(project.repository.toLowerCase())
    const empty=!!proof?.empty && proof.at>=claim.heartbeatAt && now-proof.at<branchFreshFor
    if ((witness || empty) && (!projectId || !goal)) continue
    if (task.journal) {
      if (!local) continue
      if (!suspended && session?.state!=='working' && !(projectId && goal && (session?.state==='waiting' || session?.state==='blocked'))) continue
    } else {
      // Shared role reports are read from the claim's exact heartbeat, generation and execution.
      const report=stationByKey.get(station)
      const scoped=report?.counts?.get(project.repository.toLowerCase())
      const idleAfterClaim=(scoped?.assigned ?? report?.assigned)===0 && (scoped?.at ?? report?.observedAt ?? now)>=claim.heartbeatAt
      if (now-claim.heartbeatAt>=15*60_000 || ((!empty && !witness && !suspended) && (idleAfterClaim || (local && locallyIdle)))) continue
    }
    const branch=session?.branch || claim.branch
    if (branch) {
      if (key) linked.add(key)
      rows.push({station,branch,projectId:project.projectId,project:projectNames.get(project.projectId) || project.repository,
        provider:session?.provider || task.agent,task,claimed:!session?.branch,evidence:{
          goal,state:suspended ?? witness?.state ?? (empty ? 'last-known' : session?.state==='waiting' || session?.state==='blocked' ? session.state : undefined)}})
    }
  }
  for (const session of localSessions) {
    if (!session.branch || session.state==='done') continue
    const project=byProject.get(session.projectId)
    const issue=session.linkedIssue
    const linkedTask=issue && issue.repository.toLowerCase()===project?.repository.toLowerCase()
    const goal=issueProgress(project,linkedTask ? issue.number : undefined,now,session.branch) ??
      (linkedTask ? {issue:issue.number} : undefined)
    if (goal?.closed || (!goal?.stage && !linkedTask && !session.dispatchedTask)) continue
    if (session.state!=='working' && !(projectId && (goal?.issue || goal?.stage))) continue
    if (session.terminalId && linked.has(sessionKey(session.projectId,session.workspaceId,session.terminalId))) continue
    rows.push({station:'local',branch:session.branch,projectId:session.projectId,project:projectNames.get(session.projectId) ||
      project?.repository || 'Unknown project',provider:session.provider,claimed:false,sessionKey:JSON.stringify([session.workspaceId,session.terminalId]),
      evidence:{goal,...(session.state==='working' ? {} : {state:session.state})}})
  }
  const localIds=new Set(projects.map(p=>p.localInstallation))
  const reportKey=(station:string,repository:string,branch:string,provider?:string)=>
    JSON.stringify([station,repository.toLowerCase(),branch,providerName(provider)?.toLowerCase()])
  const reported=new Set(rows.map(r=>reportKey(r.station,byProject.get(r.projectId)?.repository || '',r.branch,r.provider)))
  for (const station of stationByKey.values()) {
    if (station.key==='local' || localIds.has(station.key)) continue
    for (const report of station.branchReports ?? []) {
      const project=byProject.get(report.projectId)
      if (!project || (inventory && !visibleProjects.has(report.projectId))) continue
      const at=report.at ?? station.observedAt
      if (at===undefined || at>now || now-at>=branchFreshFor) continue
      const goal=issueProgress(project,report.issue,now,report.branch) ?? (report.issue ? {issue:report.issue} : undefined)
      if (goal?.closed || (!report.issue && !goal?.stage && !report.dispatchedTask)) continue
      if (report.state && !(projectId && (goal?.issue || goal?.stage))) continue
      const key=reportKey(station.key,project.repository,report.branch,report.provider)
      if (reported.has(key)) continue
      reported.add(key)
      rows.push({station:station.key,projectId:report.projectId,project:projectNames.get(report.projectId) || project.repository,
        branch:report.branch,provider:report.provider,claimed:false,evidence:{goal,state:report.state}})
    }
  }
  rows.sort((a,b)=>Number(b.station==='local')-Number(a.station==='local') ||
    a.station.localeCompare(b.station) || a.project.localeCompare(b.project) || a.branch.localeCompare(b.branch))
  const byBranch=new Map<string,BranchRow[]>()
  for (const row of rows) {
    if (projectId===undefined && !stationByKey.has(row.station)) continue
    const key=projectId===undefined ? JSON.stringify([row.station,row.projectId,row.branch]) : row.branch
    const members=byBranch.get(key)
    if (members) members.push(row)
    else byBranch.set(key,[row])
  }
  // Partition before paging, preserving workstation, project and branch order within each tier.
  const pullRequests:BranchRow[][]=[], measured:BranchRow[][]=[], other:BranchRow[][]=[]
  for (const members of byBranch.values()) {
    const activeBar=members.some(({evidence})=>evidence && !evidence.state && !evidence.goal?.closed &&
      branchProgress(evidence,now).remaining!==undefined)
    if (members.some(row=>row.evidence?.goal?.stage)) pullRequests.push(members)
    else if (activeBar) measured.push(members)
    else other.push(members)
  }
  const branches=pullRequests.concat(measured,other)
  const scope=JSON.stringify([projectId ?? null,projects.map(p=>[p.projectId,p.repository.toLowerCase()]).sort()])
  read(branchPageVersion)
  const pages=Math.ceil(branches.length/branchesPerPage)
  const page=branchPage.scope===scope ? Math.min(branchPage.page,Math.max(0,pages-1)) : 0
  // Remember the displayed page even if the branch feed shrinks and subsequently grows.
  branchPage={scope,page}
  const changePage=(next:number)=>{
    branchPage={scope,page:next}
    set(branchPageVersion,read(branchPageVersion)+1)
  }
  const start=page*branchesPerPage
  return <Stack gap="xs">
    {pagedSection(page,pages,changePage,branches.slice(start,start+branchesPerPage).map((members,i)=>{
      const row=members[0]
      const unmanaged=new Map<string,Map<string,number>>()
      const individual=(m:BranchRow)=>!!(m.task || m.evidence?.goal?.issue || m.evidence?.goal?.stage || m.evidence?.state)
      for (const member of members) if (!individual(member)) {
        const providers=unmanaged.get(member.station) ?? new Map<string,number>()
        const name=providerName(member.provider) || 'Unknown agent'
        providers.set(name,(providers.get(name) ?? 0)+1)
        unmanaged.set(member.station,providers)
      }
      return <Box key={JSON.stringify([row.station,row.projectId,row.branch])} gap="xs" minWidth={0}>
      {projectId===undefined && (i===0 || branches[start+i-1][0].station!==row.station) &&
        <Row gap="xs" align="center"><Box width={16} height={16} shrink={false}>
          <Image src="assets/workstation.png" size="full" fit="contain" alt=""/></Box>
          <Text weight="semibold" size="sm" truncate>{stationByKey.get(row.station)?.title}</Text></Row>}
      <Text size="sm" weight="medium" truncate>{projectId===undefined && row.claimed && row.task?.role==='reviewer'?'Under review · '+row.branch:row.branch}</Text>
      {members.map((member,index)=>{
        if (!individual(member)) return null
        const provider=providerName(member.provider)
        const task=member.task
        const issue=task?.issue ?? (member.evidence?.goal?.issue ? '#'+member.evidence.goal.issue : undefined)
        const detail=projectId===undefined ? [row.project,provider,issue] :
          [issue,provider,task && assignmentRoles.get(task.state),stationByKey.get(member.station)?.title]
        return <Box key={task?.id ?? JSON.stringify([member.station,member.sessionKey,provider,index])}>
          {compactEffort(detail.filter(Boolean).join(' · '),projectId!==undefined,member.evidence,now)}</Box>
      })}
      {[...unmanaged].map(([station,providers])=><Box key={station}>{compactEffort([projectId===undefined && row.project,
        [...providers].map(([name,count])=>count===1?name:name+' ×'+count).join(', '),
        projectId!==undefined && stationByKey.get(station)?.title].filter(Boolean).join(' · '),projectId!==undefined,
        members.find(member=>member.station===station && !individual(member))?.evidence,now)}</Box>)}
    </Box>}),{height:212,gap:'xs'})}
    {branches.length===0 && <Text muted size="sm">{projectId===undefined ? 'No active branches reported.' : locallyIdle ?
      'No local agents are working on a branch in '+selectedName+'.' : 'No active branches reported for '+selectedName+'.'}</Text>}
    {inventory?.nativeSessionsPartial && <Text muted size="xs">Orca session inventory is incomplete.</Text>}
  </Stack>
}
