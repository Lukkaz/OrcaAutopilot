import { atom, Box, Button, Heading, Image, read, Row, set, Stack, Text, type Tone } from 'orca'
import { assignmentRoles, compactEffort } from './assignment-effort'
import type { DashboardTask, OverviewProject, Ownership, ProjectInventory } from './protocol'

export type RosterStation = { key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number; assigned?:number;
  branchReports?:{projectId:string; branch:string; provider:string}[] }
type Project = Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'>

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

const branchPage = atom(0)
const projectBranchPage = atom({projectId:'',page:0})
const branchesPerPage = 3
type BranchRow = {station:string; branch:string; projectId:string; project:string; provider?:string; task?:DashboardTask; claimed:boolean}

export function compactTeamRoster(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string) {
  return branchRoster(stations,projects,inventory,pausedProject)
}

export function projectActiveBranches(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    projectId:string, pausedProject?:string) {
  return <Stack gap="sm"><Heading level={2}>Active branches</Heading>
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
    if (session && providerName(session.provider)!==providerName(task.agent)) continue
    const paused=project.projectId===pausedProject || task.state.startsWith('Paused / ')
    if (key && (!claim || task.execution===claim.execution) && (paused || (claim && claim.expiresAt<=now))) linked.add(key)
    const role=task.state==='REVIEWING' ? 'reviewer' : 'author'
    if (!assignmentRoles.has(task.state) || task.role!==role || task.stage!==(role==='reviewer'?'review':'active') ||
        !claim || claim.expiresAt<=now || claim.heartbeatAt>now || !task.execution || task.execution!==claim.execution ||
          project.sources.claims!=='current' || (!task.journal && project.sources.tasks!=='current')) continue
    const local=claim.installation===project.localInstallation
    if (local && project.projectId===pausedProject) continue
    const station=local?'local':claim.installation
    if (task.journal) {
      if (!local || session?.state!=='working') continue
    } else {
      // Shared role reports are read from the claim's exact heartbeat, generation and execution.
      const report=stationByKey.get(station)
      const idleAfterClaim=report?.assigned===0 && (report.observedAt ?? now)>=claim.heartbeatAt
      if (now-claim.heartbeatAt>=15*60_000 || idleAfterClaim || (local && locallyIdle)) continue
    }
    const branch=session?.branch || claim.branch
    if (branch) {
      if (key) linked.add(key)
      rows.push({station,branch,projectId:project.projectId,project:projectNames.get(project.projectId) || project.repository,
        provider:session?.provider || task.agent,task,claimed:!session?.branch})
    }
  }
  for (const session of localSessions) {
    if (session.state!=='working' || !session.branch) continue
    if (session.terminalId && linked.has(sessionKey(session.projectId,session.workspaceId,session.terminalId))) continue
    rows.push({station:'local',branch:session.branch,projectId:session.projectId,project:projectNames.get(session.projectId) ||
      projects.find(p=>p.projectId===session.projectId)?.repository || 'Unknown project',provider:session.provider,claimed:false})
  }
  const byProject=new Map(projects.filter(p=>p.repository).map(p=>[p.projectId,p]))
  const localIds=new Set(projects.map(p=>p.localInstallation))
  const reportKey=(station:string,repository:string,branch:string,provider?:string)=>
    JSON.stringify([station,repository.toLowerCase(),branch,providerName(provider)?.toLowerCase()])
  const reported=new Set(rows.map(r=>reportKey(r.station,byProject.get(r.projectId)?.repository || '',r.branch,r.provider)))
  for (const station of stationByKey.values()) {
    if (station.key==='local' || localIds.has(station.key)) continue
    for (const report of station.branchReports ?? []) {
      const project=byProject.get(report.projectId)
      if (!project || (inventory && !visibleProjects.has(report.projectId))) continue
      const key=reportKey(station.key,project.repository,report.branch,report.provider)
      if (reported.has(key)) continue
      reported.add(key)
      rows.push({station:station.key,projectId:report.projectId,project:projectNames.get(report.projectId) || project.repository,
        branch:report.branch,provider:report.provider,claimed:false})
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
  const branches=[...byBranch.values()]
  const saved=read(projectBranchPage)
  const current=projectId===undefined ? read(branchPage) : saved.projectId===projectId ? saved.page : 0
  const page=Math.min(current,Math.max(0,Math.ceil(branches.length/branchesPerPage)-1))
  const changePage=(next:number)=>projectId===undefined ? set(branchPage,next) : set(projectBranchPage,{projectId,page:next})
  const start=page*branchesPerPage
  return <Stack gap="xs">
    {branches.slice(start,start+branchesPerPage).map((members,i)=>{
      const row=members[0]
      const unmanaged=new Map<string,Map<string,number>>()
      for (const member of members) if (!member.task) {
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
      {members.map(member=>{
        if (!member.task) return null
        const provider=providerName(member.provider)
        const detail=projectId===undefined ? [row.project,provider,members.length>1?member.task.issue:undefined] :
          [member.task.issue,provider,assignmentRoles.get(member.task.state),stationByKey.get(member.station)?.title]
        return <Box key={member.task.id}>{compactEffort(detail.filter(Boolean).join(' · '),member.task,projectId!==undefined)}</Box>
      })}
      {[...unmanaged].map(([station,providers])=><Box key={station}>{compactEffort([projectId===undefined && row.project,
        [...providers].map(([name,count])=>count===1?name:name+' ×'+count).join(', '),
        projectId!==undefined && stationByKey.get(station)?.title].filter(Boolean).join(' · '),undefined,projectId!==undefined)}</Box>)}
    </Box>})}
    {branches.length===0 && <Text muted size="sm">{projectId===undefined ? 'No active branches reported.' : locallyIdle ?
      'No local agents are working on a branch in '+selectedName+'.' : 'No active branches reported for '+selectedName+'.'}</Text>}
    {branches.length>branchesPerPage && <Row gap="xs" align="center">
      {page>0 && <Button size="xs" variant="ghost" onPress={()=>changePage(page-1)}>Previous branches</Button>}
      <Text muted size="xs">{start+1}–{Math.min(start+branchesPerPage,branches.length)} of {branches.length}</Text>
      {start+branchesPerPage<branches.length && <Button size="xs" variant="ghost" onPress={()=>changePage(page+1)}>Next branches</Button>}
    </Row>}
    {inventory?.nativeSessionsPartial && <Text muted size="xs">Orca session inventory is incomplete.</Text>}
  </Stack>
}
