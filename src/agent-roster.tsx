import { atom, Badge, Box, Button, Image, read, RelativeTime, Row, set, Stack, Text, type Tone } from 'orca'
import { assignmentEffort, assignmentRoles, compactEffort } from './assignment-effort'
import type { DashboardTask, OverviewProject, Ownership, ProjectInventory } from './protocol'

export type RosterStation = { key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number }
type Project = Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'>
type Assignment = {key:string; title:string; detail:string; repository?:string; task?:DashboardTask; paused?:boolean; uncertain?:boolean}
type Group = {station:RosterStation; items:Assignment[]}
const navigation = atom({scope:'', page:0, station:'', offset:0})
const unlocated = 'unlocated:activity'

function stageName(state:string) {
  const words=state.toLowerCase().replaceAll('_',' ')
  return words.charAt(0).toUpperCase()+words.slice(1)
}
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

function rosterGroups(stations:readonly RosterStation[],projects:readonly Project[],inventory:ProjectInventory|null,
    selected:string|null,pausedProject?:string) {
  const now=Date.now()
  const groups=new Map<string,Group>()
  function group(station:RosterStation) {
    const existing=groups.get(station.key)
    if (existing) return existing
    const result:Group={station,items:[]}
    groups.set(station.key,result)
    return result
  }
  for (const station of stations) group(station)
  function locationUnknown() {
    return group({key:unlocated,title:'Workstation unconfirmed',state:'Unlocated',tone:'neutral',detail:''})
  }
  function local() {
    return group({key:'local',title:'This workstation',state:'Connected',tone:'success',detail:''})
  }
  const scoped=projects.filter(p=>p.repository && (!selected || p.projectId===selected))
  const sessions=(inventory?.nativeSessions ?? []).filter(s=>s.state!=='done' && (!selected || s.projectId===selected))
  const projectNames=new Map(inventory?.projects.map(p=>[p.id,p.name]))
  const linked=new Set<string>()
  const terminalKey=(project:string,workspace:string,terminal:string)=>JSON.stringify([project,workspace,terminal])
  const verifiedStations=new Set<string>()
  for (const [key,{project,task,claim}] of issueObservations(scoped)) {
    const state=task?.state.replace(/^Paused \/ /,'') ?? ''
    const role=assignmentRoles.get(state)
    const expired=!!claim && claim.expiresAt<=now
    const owner=claim && !expired && project.sources.claims==='current' ? claim : undefined
    const localOwner=owner && owner.installation===project.localInstallation
    const stationKey=localOwner?'local':owner?.installation
    if (stationKey) verifiedStations.add(stationKey)
    if ((!owner && !role) || task?.stage==='complete' || ['CANCELLED','MERGED','CLEANUP_PENDING'].includes(state)) continue
    const destination=localOwner ? local() : owner ? group({key:owner.installation,
      title:owner.developer || 'Workstation '+owner.installation.slice(0,8),state:'Lease active',tone:'neutral',detail:''}) : locationUnknown()
    const issue=task?.issue ?? '#'+owner!.issue
    // A journal may outlive ownership after a handoff. Its role and effort belong to the old execution.
    const replaced=!!owner && (task?.execution!==owner.execution || (!!task?.journal && !localOwner))
    const uncertain=!owner || (!task?.journal && project.sources.tasks!=='current')
    const currentTask=role && !replaced ? task : undefined
    const native=currentTask?.nativeSession
    if (localOwner && currentTask?.journal && native) {
      const match=sessions.find(s=>s.local===true && s.projectId===project.projectId &&
        s.workspaceId===native.workspace && s.terminalId===native.terminal)
      if (match) linked.add(terminalKey(match.projectId,match.workspaceId,native.terminal))
    }
    const detail=[providerName(currentTask?.agent),role && !replaced ? stageName(state) : owner?'Claimed':undefined].filter(Boolean).join(' · ')
    destination.items.push({key,title:issue+' '+(task?.title || 'Claimed issue'),detail,
      repository:project.repository,task:currentTask,paused:project.projectId===pausedProject && !!currentTask?.journal,uncertain})
  }
  const seen=new Set<string>()
  for (const [index,session] of sessions.entries()) {
    // The inventory already deduplicated chat session IDs before removing them from the panel payload.
    const key=session.terminalId ? terminalKey(session.projectId,session.workspaceId,session.terminalId)
      : JSON.stringify([session.projectId,session.workspaceId,null,index])
    if (seen.has(key) || linked.has(key)) continue
    seen.add(key)
    const destination=session.local===true ? local() : locationUnknown()
    destination.items.push({key,title:session.title || session.workspaceName,
      detail:[providerName(session.provider),projectNames.get(session.projectId) ?? session.projectId,stageName(session.state)].join(' · ')})
  }
  for (const result of groups.values()) {
    const {station}=result
    if (station.key!=='local' && station.state==='Lease active' && !verifiedStations.has(station.key))
      result.station={...station,state:'Last observed',tone:'neutral',detail:''}
  }
  return [...groups.values()].sort((a,b)=>Number(b.station.key==='local')-Number(a.station.key==='local') ||
    Number(b.items.length>0)-Number(a.items.length>0))
}

export function agentRoster(stations:readonly RosterStation[],projects:readonly Project[],inventory:ProjectInventory|null,
    selected:string|null,coordinatorPausedProject?:string) {
  const groups=rosterGroups(stations,projects,inventory,selected,coordinatorPausedProject)
  const repositories=new Set(projects.filter(p=>p.repository).map(p=>p.repository.toLowerCase()))
  const showRepository=!selected && repositories.size>1
  const scope=JSON.stringify(selected)
  const stored=read(navigation)
  const nav=stored.scope===scope ? stored : {scope,page:0,station:'',offset:0}
  const page=Math.min(nav.page,Math.max(0,Math.ceil(groups.length/3)-1))
  return <Stack gap="md">
    {groups.length===0 && <Text muted size="sm">No workstation activity reported.</Text>}
    {groups.slice(page*3,page*3+3).map(({station,items})=>{
      const offset=nav.station===station.key ? Math.min(nav.offset,Math.max(0,Math.ceil(items.length/2)-1)) : 0
      const repeatedCount=items.length===1 && !items[0].uncertain && !inventory?.nativeSessionsPartial &&
        !['Last observed','Lease expired'].includes(station.state) &&
        /^1 (?:working|active claim|claimed|agents? assigned|Autopilot roles? assigned)$/i.test(station.detail)
      const stationDetail=repeatedCount?'':station.detail
      return <Stack key={station.key} gap="xs">
        <Row gap="sm" align="center">
          <Box width={18} height={18} shrink={false}><Image src="assets/workstation.png" size="full" fit="contain" alt=""/></Box>
          <Box grow minWidth={0}><Text weight="semibold" truncate>{station.title}</Text></Box>
          <Badge tone={station.tone}>{station.state}</Badge>
        </Row>
        {!!(stationDetail || station.observedAt) && <Text muted size="xs">{stationDetail}
          {stationDetail && station.observedAt ? ' · ' : ''}{!!station.observedAt && <RelativeTime at={station.observedAt} format="short"/>}</Text>}
        {items.slice(offset*2,offset*2+2).map(item=><Box key={item.key} gap="xs">
          <Text size="sm" weight="medium">{item.title}</Text>
          {!!item.detail && <Text muted size="xs">{[item.detail,showRepository && item.repository].filter(Boolean).join(' · ')}</Text>}
          {item.uncertain ? <Text size="xs" muted>Last observed assignment</Text> :
            item.task && assignmentEffort(item.task,item.paused)}
        </Box>)}
        {items.length>2 && <Row gap="xs" align="center">
          {offset>0 && <Button size="xs" variant="ghost" onPress={()=>set(navigation,{scope,page,station:station.key,offset:offset-1})}>Previous assignments</Button>}
          <Text size="xs" muted>{(offset*2+1)+'–'+Math.min(items.length,offset*2+2)+' of '+items.length}</Text>
          {offset*2+2<items.length && <Button size="xs" variant="ghost" onPress={()=>set(navigation,{scope,page,station:station.key,offset:offset+1})}>Next assignments</Button>}
        </Row>}
      </Stack>
    })}
    {groups.length>3 && <Row gap="xs" align="center">
      {page>0 && <Button size="xs" variant="ghost" onPress={()=>set(navigation,{scope,page:page-1,station:'',offset:0})}>Previous workstations</Button>}
      <Text size="xs" muted>{(page*3+1)+'–'+Math.min(page*3+3,groups.length)+' of '+groups.length}</Text>
      {page*3+3<groups.length && <Button size="xs" variant="ghost" onPress={()=>set(navigation,{scope,page:page+1,station:'',offset:0})}>Next workstations</Button>}
    </Row>}
    {inventory?.nativeSessionsPartial && <Text muted size="xs">Orca session inventory is incomplete.</Text>}
  </Stack>
}

const branchPage = atom(0)
const branchesPerPage = 3
type BranchRow = {station:string; branch:string; projectId:string; project:string; provider?:string; task?:DashboardTask; claimed:boolean}

export function compactTeamRoster(stations:readonly RosterStation[], projects:readonly Project[], inventory:ProjectInventory|null,
    pausedProject?:string) {
  const now=Date.now()
  const rows:BranchRow[]=[]
  const visibleProjects=new Set(inventory?.projects.filter(p=>p.local && !p.hidden && p.kind==='git').map(p=>p.id))
  const localSessions=(inventory?.nativeSessions ?? []).filter(s=>s.local===true && visibleProjects.has(s.projectId))
  const projectNames=new Map(inventory?.projects.map(p=>[p.id,p.name]))
  const stationByKey=new Map(stations.map(s=>[s.key,s]))
  const sessionKey=(project:string,workspace:string,terminal:string)=>JSON.stringify([project,workspace,terminal])
  const linked=new Set<string>()
  const sessionIndex=new Map(localSessions.flatMap(s=>s.terminalId ?
    [[sessionKey(s.projectId,s.workspaceId,s.terminalId),s] as const] : []))
  for (const {project,claim,task} of issueObservations(projects.filter(p=>p.repository)).values()) {
    if (!task) continue
    const native=task.journal && task.nativeSession
    const key=native && sessionKey(project.projectId,native.workspace,native.terminal)
    const session=key ? sessionIndex.get(key) : undefined
    const paused=project.projectId===pausedProject || task.state.startsWith('Paused / ')
    if (key && (paused || (claim && claim.expiresAt<=now))) linked.add(key)
    const role=task.state==='REVIEWING' ? 'reviewer' : 'author'
    if (!assignmentRoles.has(task.state) || task.role!==role || !['active','review'].includes(task.stage) ||
        !claim || claim.expiresAt<=now || claim.heartbeatAt>now || task.execution!==claim.execution ||
          project.sources.claims!=='current' || (!task.journal && project.sources.tasks!=='current')) continue
    const local=claim.installation===project.localInstallation
    if (local && project.projectId===pausedProject) continue
    const station=local?'local':claim.installation
    if (task.journal) {
      if (!local || session?.state!=='working') continue
    } else {
      // Shared role reports are read from the claim's exact heartbeat, generation and execution.
      if (now-claim.heartbeatAt>=15*60_000 || stationByKey.get(station)?.state==='Idle') continue
    }
    const branch=session?.branch || claim.branch
    // A terminal may be reused by a different provider while the old journal is still present.
    const providerMatches=!session || providerName(session.provider)===providerName(task.agent)
    if (branch) {
      if (key) linked.add(key)
      rows.push({station,branch,projectId:project.projectId,project:projectNames.get(project.projectId) || project.repository,
        provider:session?.provider || task.agent,task:providerMatches ? task : undefined,claimed:!session?.branch})
    }
  }
  for (const session of localSessions) {
    if (session.state!=='working' || !session.branch) continue
    if (session.terminalId && linked.has(sessionKey(session.projectId,session.workspaceId,session.terminalId))) continue
    rows.push({station:'local',branch:session.branch,projectId:session.projectId,project:projectNames.get(session.projectId) ||
      projects.find(p=>p.projectId===session.projectId)?.repository || 'Unknown project',provider:session.provider,claimed:false})
  }
  rows.sort((a,b)=>Number(b.station==='local')-Number(a.station==='local') ||
    a.station.localeCompare(b.station) || a.project.localeCompare(b.project) || a.branch.localeCompare(b.branch))
  const byBranch=new Map<string,BranchRow[]>()
  for (const row of rows) {
    const key=JSON.stringify([row.station,row.projectId,row.branch])
    const members=byBranch.get(key)
    if (members) members.push(row)
    else byBranch.set(key,[row])
  }
  const branches=[...byBranch.values()]
  const page=Math.min(read(branchPage),Math.max(0,Math.ceil(branches.length/branchesPerPage)-1))
  const start=page*branchesPerPage
  return <Stack gap="xs">
    {branches.slice(start,start+branchesPerPage).map((members,i)=>{
      const row=members[0]
      const unmanaged=new Map<string,number>()
      for (const member of members) if (!member.task) {
        const name=providerName(member.provider) || 'Unknown agent'
        unmanaged.set(name,(unmanaged.get(name) ?? 0)+1)
      }
      return <Box key={JSON.stringify([row.station,row.projectId,row.branch])} gap="xs" minWidth={0}>
      {(i===0 || branches[start+i-1][0].station!==row.station) &&
        <Row gap="xs" align="center"><Box width={16} height={16} shrink={false}>
          <Image src="assets/workstation.png" size="full" fit="contain" alt=""/></Box>
          <Text weight="semibold" size="sm" truncate>{stationByKey.get(row.station)?.title ||
            (row.station==='local'?'This workstation':'Workstation '+row.station.slice(0,8))}</Text></Row>}
      <Text size="sm" weight="medium" truncate>{row.claimed && row.task?.role==='reviewer'?'Under review · '+row.branch:row.branch}</Text>
      {members.filter(member=>member.task).map(member=><Box key={member.task!.id}>{compactEffort(
        [row.project,providerName(member.provider),members.length>1?member.task?.issue:undefined].filter(Boolean).join(' · '),member.task)}</Box>)}
      {unmanaged.size>0 && compactEffort(row.project+' · '+[...unmanaged].map(([name,count])=>count===1?name:name+' ×'+count).join(', '))}
    </Box>})}
    {branches.length===0 && <Text muted size="sm">No active branches reported.</Text>}
    {branches.length>branchesPerPage && <Row gap="xs" align="center">
      {page>0 && <Button size="xs" variant="ghost" onPress={()=>set(branchPage,page-1)}>Previous branches</Button>}
      <Text muted size="xs">{start+1}–{Math.min(start+branchesPerPage,branches.length)} of {branches.length}</Text>
      {start+branchesPerPage<branches.length && <Button size="xs" variant="ghost" onPress={()=>set(branchPage,page+1)}>Next branches</Button>}
    </Row>}
    {inventory?.nativeSessionsPartial && <Text muted size="xs">Orca session inventory is incomplete.</Text>}
  </Stack>
}
