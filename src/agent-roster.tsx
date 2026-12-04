import { atom, Badge, Box, Button, Image, read, RelativeTime, Row, set, Stack, Text, type Tone } from 'orca'
import { assignmentEffort, assignmentRoles } from './assignment-effort'
import type { DashboardTask, OverviewProject, Ownership, ProjectInventory } from './protocol'

export type RosterStation = { key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number }
type Project = Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'>
type Assignment = {key:string; title:string; detail:string; repository?:string; task?:DashboardTask; paused?:boolean; uncertain?:boolean}
type Group = {station:RosterStation; items:Assignment[]}
const navigation = atom({scope:'', page:0, station:'', offset:0})
const unlocated = 'unlocated:activity'
const workspaceKey = (project:string,workspace:string) => JSON.stringify([project,workspace])

function stageName(state:string) {
  const words=state.toLowerCase().replaceAll('_',' ')
  return words.charAt(0).toUpperCase()+words.slice(1)
}
function providerName(name?:string) {
  if (/^codex$/i.test(name ?? '')) return 'Codex'
  if (/^claude(?:[ -]code)?$/i.test(name ?? '')) return 'Claude Code'
  return name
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
  const sessionKey=(s:(typeof sessions)[number])=>JSON.stringify([workspaceKey(s.projectId,s.workspaceId),
    s.terminalId ?? [s.provider,s.title,s.state]])
  const verifiedStations=new Set<string>()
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
  for (const [key,{project,task,claim}] of observed) {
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
    const replaced=!!task?.journal && !!owner && !localOwner
    const uncertain=expired || (!!claim && !owner) || (!task?.journal && (project.sources.tasks!=='current' || !owner))
    const currentTask=role && !replaced ? task : undefined
    if (currentTask?.workspace && currentTask.agent && (localOwner || currentTask.journal)) {
      const matches=sessions.filter(s=>s.local===true && s.projectId===project.projectId &&
        s.workspaceId===currentTask.workspace && s.provider.toLowerCase()===currentTask.agent!.toLowerCase() &&
        (currentTask.role!=='reviewer' || s.title===currentTask.title))
      const identities=new Set(matches.map(sessionKey))
      if (identities.size===1) for (const id of identities) linked.add(id)
    }
    const detail=[providerName(currentTask?.agent),role && !replaced ? stageName(state) : owner?'Claimed':undefined].filter(Boolean).join(' · ')
    destination.items.push({key,title:issue+' '+(task?.title || 'Claimed issue'),detail,
      repository:project.repository,task:currentTask,paused:project.projectId===pausedProject && !!currentTask?.journal,uncertain})
  }
  const seen=new Set<string>()
  for (const session of sessions) {
    const key=sessionKey(session)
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
