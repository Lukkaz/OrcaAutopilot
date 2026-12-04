import {
  atom, Badge, Box, Button, Card, Code, Collapsible, env, Grid, Heading, IconButton, Image, Input, Textarea, Link, List, ListItem, plugin, read, Row, Select, Separator, set,
  Progress, RelativeTime, Spinner, Stack, Text, type PanelContext, type Tone
} from 'orca'
import type { Overview, OverviewProject, ProjectInventory, IssuePreview, TaskRepository, AutomationMode, DashboardAction, DashboardSnapshot, DashboardTask } from './protocol'

import type { RepositoryActivity } from './repository-activity'
import { contributors } from './contributors'
import { collectRepositoryWork, linkedPulls, repositoryWork, resetRepositoryView, type RepositorySource, type RepositoryWork } from './repository-work'

type RepositoryRead = {projectId:string; activity?:RepositoryActivity; failure?:string; loading:boolean}
const repositoryRead = atom<RepositoryRead | null>(null)
let repositoryVersion = 0
let lastRepositoryRead = 0
function eligibleRepository(p:Project | undefined) { return !!p && p.local && !p.hidden && p.kind==='git' }
async function refreshRepository(id:string|null) {
  const version=++repositoryVersion
  const project=read(inventory)?.projects.find(p=>p.id===id)
  if (!id || !eligibleRepository(project)) { set(repositoryRead,null); return }
  lastRepositoryRead=Date.now()
  set(repositoryRead,{projectId:id,loading:true})
  try {
    const result=await plugin.request('dashboard.repositoryActivity',{projectId:id})
    if (version===repositoryVersion && read(selectedProject)===id) set(repositoryRead,{projectId:id,activity:result,loading:false})
  } catch (cause) {
    if (version===repositoryVersion && read(selectedProject)===id) {
      lastRepositoryRead=Date.now()
      set(repositoryRead,{projectId:id,loading:false,failure:cause instanceof Error?cause.message:String(cause)})
    }
  }
}

const inventory = atom<ProjectInventory | null>(null)
const inventoryError = atom('')
const inventoryLoading = atom(false)
const selectedProject = atom<string | null>(null)
const projectMenu = atom<{query:string; page:number} | null>(null)
const projectPage = atom(0)
const overview = atom<Overview | null>(null)
const overviewError = atom('')
const overviewLoading = atom(false)
let lastOverviewRequest = 0
const directoryOpen = atom(false)
const teamPage = atom(0)
const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])
const idleRefreshMs = 5 * 60_000
function overviewRefreshDue(now:number) {
  const report=read(overview)
  const eligible=report && !read(overviewError) && now-report.observedAt<idleRefreshMs
  const active=eligible && (report.projects.some(project=>project.repositoryActivity?.pulls.some(pr=>!pr.merged)) ||
    !report.partial && (read(snapshot)?.status==='Running' ||
      report.projects.some(project=>project.sources.tasks==='current' && project.tasks.some(task=>assignmentRoles.has(task.state)))))
  return !read(overviewLoading) && now-lastOverviewRequest >= (active ? 30_000 : idleRefreshMs)
}
async function refreshOverview() {
  if (read(overviewLoading)) return
  lastOverviewRequest=Date.now()
  set(overviewLoading,true)
  try {
    const result = await plugin.request('dashboard.overview')
    const selected=read(selectedProject)
    const before=read(overview)?.projects.find(p=>p.projectId===selected)
    const after=result.projects.find(p=>p.projectId===selected)
    set(overview,result)
    if (selected && before?.repository!==after?.repository) void refreshRepository(selected)
    set(overviewError,'')
    if (result.partial) lastOverviewRequest=Date.now()
  } catch (cause) {
    lastOverviewRequest=Date.now()
    set(overviewError,cause instanceof Error ? cause.message : String(cause))
  }
  finally { set(overviewLoading,false) }
}
let inventoryVersion = 0
function inventoryUpdate(value: ProjectInventory) {
  inventoryVersion++
  const selected=read(selectedProject)
  const before=read(inventory)?.projects.find(p=>p.id===selected)
  set(inventory,value)
  set(inventoryError,'')
  const after=value.projects.find(p=>p.id===selected)
  if (selected && eligibleRepository(before)!==eligibleRepository(after)) void refreshRepository(selected)
}
async function refreshInventory() {
  if (read(inventoryLoading)) return
  const version = inventoryVersion
  set(inventoryLoading,true)
  try {
    const value = await plugin.request('dashboard.inventory')
    if (version === inventoryVersion) inventoryUpdate(value)
  } catch (cause) {
    if (version === inventoryVersion) set(inventoryError,cause instanceof Error ? cause.message : String(cause))
  } finally { set(inventoryLoading,false) }
}
const snapshot = atom<DashboardSnapshot | null>(null)
const error = atom('')
const busy = atom(false)
const stopping = atom(false)
const draft = atom<{ key: string; title: string; body: string } | null>(null)
const issueTemplate = '## Outcome\n\n\n## Acceptance criteria\n\n- \n\n## Scope and constraints\n\n'
const intake = atom<{ key:string; number:string; preview?:IssuePreview; confirmed?:boolean } | null>(null)
const receipt = atom<{ key: string; number: number } | null>(null)
function scope(repo: TaskRepository) { return JSON.stringify([repo.projectId, repo.fullName, repo.nodeId]) }
function githubLink(repo: TaskRepository, kind: 'issues' | 'pull', number: string) {
  if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo.fullName) || !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number))) return undefined
  return 'https://github.com/' + repo.fullName + '/' + kind + '/' + number
}
function sameTarget(repository: TaskRepository) {
  const current=read(snapshot)
  const target=current?.issueRepository
  return read(selectedProject) === repository.projectId && !!target && !newerRepository(current,read(overview)) && scope(target) === scope(repository)
}
async function issueSubmit(repository: TaskRepository) {
  const current = read(draft)
  if (!sameTarget(repository) || !current?.title.trim() || current.key !== scope(repository) || read(busy)) return
  set(busy, true)
  set(error, '')
  try {
    const result = await plugin.request('dashboard.createIssue', { repository, title: current.title, body: current.body })
    set(receipt, { key: current.key, number: result.number })
    set(draft, null)
  } catch (cause) { set(error, cause instanceof Error ? cause.message : String(cause)) }
  finally { set(busy, false) }
}
async function openWorkspace(repository: TaskRepository, taskId: string) {
  if (!sameTarget(repository)) return
  try { await plugin.request('dashboard.openWorkspace', { repository, taskId }) }
  catch (cause) { set(error, cause instanceof Error ? cause.message : String(cause)) }
}
function creationForm(repo: TaskRepository, pending: boolean) {
  const key = scope(repo)
  const current = read(draft)
  const value = current?.key === key ? current : { key, title: '', body: issueTemplate }
  const created = read(receipt)
  return <Card title="Create task"><Stack gap="xs">
    <Text muted>Creates an issue in {repo.fullName}. Preview the issue to designate it ready.</Text>
    <Input label="Issue title" value={value.title} maxLength={256} disabled={pending}
      onChange={title => set(draft, { ...value, title })} />
    <Textarea rows={8} label="Description" value={value.body} maxLength={8000} disabled={pending}
      onChange={body => set(draft, { ...value, body })} />
    <Button disabled={pending || !value.title.trim()} onPress={() => issueSubmit(repo)}>Create issue</Button>
    {created?.key === key && <Link href={githubLink(repo, 'issues', String(created.number))}>{'Open created issue #' + created.number}</Link>}
  </Stack></Card>
}
function intakeForm(repo: TaskRepository, pending: boolean) {
  const key = scope(repo)
  const current = read(intake)
  const form = current?.key === key ? current : {key, number:''}
  const preview = form.preview
  async function submit(confirm: boolean) {
    if (!sameTarget(repo) || read(busy) || read(stopping)) return
    const issueNumber = Number(form.number)
    if (!/^[1-9]\d*$/.test(form.number) || !Number.isSafeInteger(issueNumber)) return
    set(busy,true)
    set(error,'')
    set(intake,{key,number:form.number})
    try {
      if (confirm && preview) {
        await plugin.request('dashboard.confirmReady',{repository:repo,issueNumber,digest:preview.digest})
        set(intake,{key,number:form.number,confirmed:true})
      } else {
        const result = await plugin.request('dashboard.previewIssue',{repository:repo,issueNumber})
        set(intake,{key,number:form.number,preview:result})
      }
    } catch (cause) { set(error,cause instanceof Error ? cause.message : String(cause)) }
    finally { set(busy,false) }
  }
  return <Card title="Designate an issue ready"><Stack gap="xs">
    <Input label="Open issue number" value={form.number} maxLength={16} disabled={pending}
      onChange={number => set(intake,{key,number})}/>
    <Button disabled={pending || !/^[1-9]\d*$/.test(form.number)} onPress={() => submit(false)}>Preview issue</Button>
    {preview && <Stack gap="xs">
      <Text>{repo.fullName} #{preview.issueNumber}</Text>
      <Text weight="semibold">Full title</Text><Code block>{preview.title}</Code>
      <Text weight="semibold">Full description</Text>{preview.body ? <Code block>{preview.body}</Code> : <Text muted>Empty description</Text>}
      <Text>Revision SHA-256</Text><Code block>{preview.digest}</Code>
      {preview.alreadyDesignated ? <Text>Already designated ready.</Text> : <Stack gap="xs">
        <Text>Confirming records this revision and applies {preview.readyLabel} as {preview.maintainer}.</Text>
        <Button disabled={pending} onPress={() => submit(true)}>Confirm ready designation</Button>
      </Stack>}
    </Stack>}
    {form.confirmed && <Text>{'Ready designation confirmed for #' + form.number}</Text>}
  </Stack></Card>
}
const modeLabels: Record<AutomationMode, string> = { observe: 'Manual', assisted: 'Supervised', automatic: 'Autonomous' }
const controlLabels = {
  finishOnboarding: 'Finish setup', start: 'Start', pause: 'Pause', emergencyStop: 'Emergency stop'
}

function receive(next: DashboardSnapshot) {
  const current = read(snapshot)
  if (!current || next.revision >= current.revision) {
    set(snapshot, next)
    if (current && current.repositoryId===next.repositoryId && next.repositoryId===read(selectedProject) &&
        repositoryOf(current)!==repositoryOf(next)) void refreshRepository(next.repositoryId)
  }
}

async function request(action?: DashboardAction | 'tick', expectedProject?: string | null) {
  const isStop = typeof action === 'object' && action.type === 'emergencyStop'
  if (isStop && action.projectId !== read(snapshot)?.repositoryId) return
  if (action && !isStop && !(typeof action === 'object' && action.type === 'selectRepository') &&
      (!expectedProject || expectedProject !== read(selectedProject) || expectedProject !== read(snapshot)?.repositoryId ||
        newerRepository(read(snapshot),read(overview)))) return
  const pending = isStop ? stopping : busy
  if (read(pending) || (!isStop && read(stopping))) return
  set(pending, true)
  set(error, '')
  try {
    const answer = action === 'tick' ? await plugin.request('dashboard.tick')
      : action ? await plugin.request('dashboard.action', action) : await plugin.request('dashboard.get')
    receive(answer)
  } catch (cause) {
    set(error, cause instanceof Error ? cause.message : String(cause))
  } finally {
    set(pending, false)
  }
}

export function setup(ctx: PanelContext) {
  set(selectedProject,null)
  repositoryVersion++
  set(repositoryRead,null)
  resetRepositoryView()
  set(projectMenu,null)
  ctx.subscriptions.push(plugin.on('dashboard.changed', receive), plugin.on('dashboard.inventoryChanged',value=>{
    inventoryUpdate(value)
    if (overviewRefreshDue(Date.now())) void refreshOverview()
    const selected=read(selectedProject)
    const latest=read(repositoryRead)
    if (selected && latest?.projectId===selected && !latest.loading &&
        Date.now()-lastRepositoryRead >= (latest.failure ? idleRefreshMs : 30_000)) void refreshRepository(selected)
  }))
  set(directoryOpen,false)
  set(taskPage,0)
  set(teamPage,0)
  void refreshOverview()
  void refreshInventory()
  void request()
}

function taskCard(project: string | null, task: DashboardTask, pending: boolean, repo?: TaskRepository, canOpenWorkspace?: boolean) {
  const issueLink = repo && githubLink(repo, 'issues', task.issue.replace(/^#/, ''))
  const prNumber = task.pr?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/i)
  const prLink = repo && prNumber?.[1].toLowerCase() === repo.fullName.toLowerCase() && githubLink(repo, 'pull', prNumber[2])
  return <Stack key={task.id} gap="xs">
      {task.role && <Text>Assigned role · {task.role}</Text>}
      {task.agent && <Text>Agent · {task.agent}</Text>}
      {task.workspace && <Text>Workspace · {task.workspace}</Text>}
      {task.pr && !prLink && <Text>Pull request · {task.pr}</Text>}
      <Text>Dependencies · {task.dependencies.join(', ') || 'None'}</Text>
      <Text>Validation · {task.validation}</Text>
      <Text>Retries · {task.retries}</Text>
      {task.activity.map((item, i) => <Text key={i} muted>{item}</Text>)}
      <Row wrap>
        {issueLink && <Link href={issueLink}>Open issue</Link>}
        {prLink && <Link href={prLink}>Open pull request</Link>}
        {repo && canOpenWorkspace && task.workspace && <Button disabled={pending} onPress={() => openWorkspace(repo, task.id)}>Open workspace</Button>}
      </Row>
      {task.actions.includes('approve') && task.head && <Text>Commit for approval · {task.head}</Text>}
      <Row wrap>{task.actions.map(action => <Button key={action} disabled={pending || (action === 'approve' && (!repo || !task.head))}
        onPress={() => {
          if (action === 'approve') {
            if (repo && task.head) return request({ type: 'task', action, taskId: task.id, expectedHead: task.head, repository: repo },project)
          } else return request({ type: 'task', action, taskId: task.id },project)
        }}>
        {action === 'queue' ? 'Resume' : action[0].toUpperCase() + action.slice(1)}
      </Button>)}</Row>
  </Stack>
}

const expandedTask = atom<string | null>(null)
const drawer = atom<'settings' | 'issues' | 'activity' | null>(null)
const taskPage = atom(0)
const studioReport = atom<{key:string; report:import('./studio').StudioReport} | null>(null)

function studioReadiness(repo: TaskRepository, pending: boolean) {
  const key = scope(repo)
  const result = read(studioReport)
  async function inspect() {
    if (!sameTarget(repo) || read(busy) || read(stopping)) return
    set(busy,true)
    set(error,'')
    set(studioReport,null)
    try { set(studioReport,{key,report:await plugin.request('dashboard.studioReadiness',repo)}) }
    catch (cause) { set(error,cause instanceof Error ? cause.message : String(cause)) }
    finally { set(busy,false) }
  }
  return <Card title="Supervised rollout"><Stack gap="sm">
    <Button size="sm" disabled={pending} onPress={inspect}>Inspect studio readiness</Button>
    {result?.key === key && <Stack gap="sm">
      <Text muted>{result.report.repository} · {result.report.base} · {result.report.commit.slice(0,12)} · {result.report.viewer}</Text>
      {result.report.findings.map(f => <Stack key={f.label} gap="xs">
        <Row justify="between"><Text>{f.label}</Text><Badge tone={f.status === 'observed' ? 'success' : 'warning'}>{f.status}</Badge></Row>
        <Text muted>{f.detail}</Text>
      </Stack>)}
      {result.report.proposedConfig && <Stack gap="xs">
        <Text weight="semibold">Proposed .autopilot/config.json</Text>
        <Text muted>Add your actual required CI job names and submit this file through a reviewed pull request.</Text>
        <Code block>{result.report.proposedConfig}</Code>
      </Stack>}
      <Link href={'https://github.com/' + result.report.repository + '/labels'}>Manage {result.report.readyLabel} on GitHub</Link>
    </Stack>}
  </Stack></Card>
}

function glyph(src: string, size: number) {
  return <Box width={size} height={size} shrink={false}><Image src={src} size="full" fit="contain" alt=""/></Box>
}

function metricStrip(tasks:DashboardTask[], work:RepositoryWork, complete:boolean, visible:boolean) {
  const totals=taskTotals(tasks)
  const partial=!complete || work.partial || !!work.unavailable || work.loading
  return <Grid columns={4} gap="none">{(Object.keys(totals) as (keyof typeof totals)[]).map((name,i)=>{
    const count=totals[name]+work.totals[name]
    const value=!visible ? '—' : partial ? count ? count+'+' : '—' : String(count)
    return <Box key={name} direction="row" align="stretch" gap="sm" minWidth={0}>
      {i>0 && <Separator orientation="vertical"/>}
      <Stack gap="none"><Heading>{value}</Heading><Text size="xs" muted>{name}</Text></Stack>
    </Box>
  })}</Grid>
}

function assignmentEffort(task:DashboardTask, detailed:boolean, coordinatorPaused=false) {
  const state=task.state.replace(/^Paused \/ /,'')
  const role=assignmentRoles.get(state)
  if (!role) return null
  const estimate=task.effort
  const paused=task.state!==state || (coordinatorPaused && task.journal)
  if (!estimate) return <Text muted size="xs">{paused ? 'Paused · No agent estimate reported' : role+' · Awaiting agent estimate'}</Text>
  const outdated=Date.now()-estimate.observedAt>=15*60_000
  const name=role+' effort remaining'
  return <Box gap="xs">
    <Row justify="between" align="center" wrap>
      <Text size="xs" weight="semibold">{role+' effort'}</Text>
      <Text size="sm" weight="semibold" tone={paused || outdated?'neutral':'accent'}>{estimate.percentRemaining+'% remaining'}</Text>
    </Row>
    {!paused && !outdated && <Progress label={task.issue+' estimated '+name.toLowerCase()} labelHidden value={estimate.percentRemaining}/>}
    <Row gap="xs" align="center" wrap>
      <Text muted size="xs">{paused ? 'Paused · Last agent estimate' : outdated ? 'Last agent estimate · Stale' : 'Agent estimate'}</Text>
      <RelativeTime at={estimate.observedAt} format="short"/>
    </Row>
    {detailed && <Text muted size="xs">{estimate.remainingUnits+' of '+(estimate.completedUnits+estimate.remainingUnits)+' planned effort units remaining'}</Text>}
  </Box>
}

const stageTones:Record<DashboardTask['stage'],Tone> = {
  queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',complete:'success',blocked:'danger'
}

function workstationRows(data:DashboardSnapshot, stations:OverviewProject['stations']) {
  const rows:FeedRow[]=[{key:'local',title:'This workstation',state:'Connected',tone:'success',
    detail:data.resources ? data.resources.assigned+' agents assigned' : ''}]
  const claims=new Map<string,OverviewProject['claims']>()
  for (const claim of data.ledger?.claims ?? []) {
    const list=claims.get(claim.installation) ?? []
    list.push(claim)
    claims.set(claim.installation,list)
  }
  const reports=new Map(stations.map(station=>[station.id,station]))
  for (const id of new Set([...reports.keys(),...claims.keys()])) {
    if (id===data.localInstallation) continue
    const station=reports.get(id)
    const leases=claims.get(id) ?? []
    const fresh=station && Date.now()-station.at<30*60_000
    const active=leases.filter(c=>c.expiresAt>Date.now())
    const owner=(active[0] ?? leases[0])?.developer
    const state=station ? fresh ? station.assigned?'Active':'Idle' : 'Last observed' :
      data.ledger?.status!=='current'?'Last observed':active.length?'Lease active':'Lease expired'
    rows.push({key:id,title:owner || 'Workstation '+id.slice(0,8),state,tone:fresh?'success':'neutral',observedAt:station?.at,
      detail:[station && (fresh?station.assigned+' agents assigned':'Offline or sharing stopped'),active.length?active.length+' claimed':''].filter(Boolean).join(' · ')})
  }
  return <Stack gap="sm"><Heading level={2}>Connected development team</Heading>{feed(rows,teamPage,'workstations')}</Stack>
}

function presenceSettings(data:DashboardSnapshot) {
  const presence=data.presence
  if (!presence) return null
  return <Stack gap="xs"><Heading level={3}>Workstation presence</Heading>
    <Text muted size="xs">Share a random workstation ID, timestamp and agent activity, including idle time, through GitHub commits on autopilot/presence. Commits show your GitHub identity and stay in history.</Text>
    <Button size="xs" disabled={read(busy) || read(stopping)} onPress={()=>request({type:'setPresence',repository:presence.target,enabled:!presence.enabled},data.repositoryId)}>
      {presence.enabled?'Stop sharing presence':'Share workstation presence'}</Button>
    {presence.enabled && presence.status==='waiting' && <Text muted>Waiting for first presence report</Text>}
    {presence.status==='unavailable' && <Text muted>Presence update unavailable. Retrying.</Text>}
    {presence.rows.map(station=><Text key={station.id} size="xs" muted>{'Workstation '+station.id.slice(0,8)+' · '+new Date(station.at).toLocaleString()}</Text>)}
  </Stack>
}

function repositoryOf(data:DashboardSnapshot) {
  return data.onboarded ? data.observedRepository ?? data.issueRepository?.fullName : undefined
}
function matchesProject(data:DashboardSnapshot,project:OverviewProject) {
  return project.projectId===data.repositoryId && project.repository.toLowerCase()===repositoryOf(data)?.toLowerCase()
}
function newerRepository(data:DashboardSnapshot|null,report:Overview|null) {
  return data && report && report.projects.some(p=>p.projectId===data.repositoryId && (p.repository
    ? report.observedAt>data.revision && !matchesProject(data,p) && Object.values(p.sources).some(status=>status!=='unavailable')
    : report.observedAt>(data.discoveryAt ?? data.revision)))
}
function newerOverview(data:DashboardSnapshot,at:number) {
  return at > (data.discoveryAt ?? data.ledger?.observedAt ?? (data.observedRepository ? 0 : data.revision))
}
function completeRows(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  if (shared && shared.sources.tasks!=='unavailable' && newerOverview(data,at))
    return shared.sources.tasks==='current' && !read(overviewError)
  return !!data.totals && !data.omittedTasks
}
function observedTeam(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  const ledger=shared && shared.sources.claims!=='unavailable' && at>(data.ledger?.observedAt ?? 0)
    ? {claims:shared.claims,status:shared.sources.claims,observedAt:at} : data.ledger
  const stations=new Map(shared?.stations.map(station=>[station.id,station]))
  for (const station of data.presence?.rows ?? [])
    if ((shared?.sources.stations!=='current' || stations.has(station.id) || station.at>at) &&
        station.at>(stations.get(station.id)?.at ?? 0)) stations.set(station.id,station)
  return {ledger,stations:[...stations.values()]}
}
function projectTasks(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  if (!shared || shared.sources.tasks==='unavailable') return data.tasks
  const newer = newerOverview(data,at)
  const remaining = new Map(shared.tasks.map(task=>[task.issue,task]))
  const rows:DashboardTask[]=[]
  for (const task of data.tasks) {
    const other=remaining.get(task.issue)
    remaining.delete(task.issue)
    if (!other) {
      if (!newer || shared.sources.tasks!=='current' || (task.journal && data.revision>=at)) rows.push(task)
      continue
    }
    if (!newer || (task.journal && task.id===other.id && data.revision>=at)) rows.push(task)
    else if (task.journal && task.id===other.id && task.state===other.state && task.head===other.head && task.workspace===other.workspace)
      rows.push({...other,journal:true,actions:task.actions})
    else rows.push({...other,actions:[]})
  }
  if (newer || !data.totals || data.omittedTasks) {
    for (const task of remaining.values()) rows.push({...task,actions:[]})
  }
  return rows
}
function taskHeading(task:DashboardTask, key:string, inspectLabel:string, state:string, tone:Tone, owner?:string, repository?:string) {
  const assigned=assignmentRoles.has(task.state.replace(/^Paused \/ /,''))
  const detail=[repository,owner,assigned?task.agent:undefined].filter(Boolean).join(' · ')
  const badge=<Box shrink={false}><Badge tone={tone}>{state}</Badge></Box>
  return <Stack gap="xs">
    <Row gap="sm" align="center">
      <Box shrink={false}><Text muted>{task.issue}</Text></Box>
      <Box grow minWidth={0}><Text weight="semibold">{task.title}</Text>
        {!assigned && detail && <Text size="xs" muted>{detail}</Text>}</Box>
      {!assigned && badge}
      <IconButton icon={read(expandedTask)===key?'collapse':'expand'} label={inspectLabel} tooltip={task.title}
        variant="ghost" size="xs" onPress={()=>set(expandedTask,read(expandedTask)===key?null:key)}/>
    </Row>
    {assigned && <Row justify="between" gap="sm" align="center"><Box grow minWidth={0}><Text size="xs" muted>{detail}</Text></Box>{badge}</Row>}
  </Stack>
}
function pipeline(data: DashboardSnapshot, pending: boolean, allTasks:DashboardTask[], claims:OverviewProject['claims'],work:RepositoryWork) {
  const selected = read(expandedTask)
  const pages = Math.max(1, Math.ceil(allTasks.length / 4))
  const page = Math.min(read(taskPage), pages - 1)
  const tasks = allTasks.slice(page * 4, (page + 1) * 4)
  const short: Record<string,string> = {COMPLETE:'Merged', REVIEWING:'Reviewing', IMPLEMENTING:'Implementing', CI_PENDING:'CI pending',
    READY_TO_MERGE:'Ready to merge', CLEANUP_PENDING:'Cleanup pending'}
  return <Stack gap="sm">
    <Heading level={2}>Live task pipeline</Heading>
    {work.open.length>0 && repositoryWork(work,!!allTasks.length)}
    {!tasks.length && !work.sources.length && !work.loading && !work.unavailable && <Text muted>No tasks reported for this project.</Text>}
    {tasks.map(task => <Stack key={task.id} gap="xs">
      {taskHeading(task,task.id,'Inspect '+task.issue,
        short[task.state] ?? (task.state.includes('_') ? task.state.toLowerCase().replace(/_/g,' ') : task.state),
        stageTones[task.stage],claims.find(c=>'#'+c.issue===task.issue && c.expiresAt>Date.now())?.developer)}
      {linkedPulls(work,task,selected===task.id)}
      {assignmentEffort(task,selected===task.id,data.status==='Paused')}
      {selected === task.id && taskCard(data.repositoryId,task,pending,data.issueRepository,data.tasks.some(t=>t.id===task.id && t.workspace===task.workspace) && data.canOpenWorkspace)}
    </Stack>)}
    {pages > 1 && <Row gap="sm" align="center">
      <Button variant="ghost" size="xs" disabled={page === 0} onPress={() => set(taskPage,page - 1)}>Previous</Button>
      <Text muted>{page + 1} / {pages}</Text>
      <Button variant="ghost" size="xs" disabled={page + 1 >= pages} onPress={() => set(taskPage,page + 1)}>Next</Button>
    </Row>}
    {!!data.omittedTasks && <Text muted>{data.omittedTasks} additional tasks omitted from this view.</Text>}
    {!work.open.length && repositoryWork(work,!!allTasks.length)}
  </Stack>
}

function policyRow(icon: string, label: string, value: string, tone: Tone) {
  return <Row justify="between" gap="sm">
    <Row gap="sm">{glyph(icon,13)}<Text muted size="xs">{label}</Text></Row><Text tone={tone} size="xs">{value}</Text>
  </Row>
}

type Project = ProjectInventory['projects'][number]
function canSelect(p: Project, coordinator: DashboardSnapshot | null) {
  return p.local && !p.hidden && p.kind === 'git' && !!coordinator && !['Running','Paused','Blocked'].includes(coordinator.status)
}
async function selectProject(id: string | null) {
  set(projectMenu,null)
  set(selectedProject,id)
  set(expandedTask,null)
  set(drawer,null)
  set(taskPage,0)
  set(projectPage,0)
  set(teamPage,0)
  set(sessionPage,0)
  set(error,'')
  resetRepositoryView()
  void refreshRepository(id)
  if (!id) return
  const project = read(inventory)?.projects.find(p=>p.id===id)
  const coordinator = read(snapshot)
  if (coordinator?.repositoryId===id && newerRepository(coordinator,read(overview))) {
    await request()
    return
  }
  if (project && coordinator?.repositoryId !== id && canSelect(project,coordinator))
    await request({type:'selectRepository',repositoryId:id})
}
const counts = [['Workspaces','workspaces'],['Working agents','working'],['Waiting agents','waiting']] as const
function projectDetails(p: Project) {
  return <Stack gap="xs">
    <Text muted>{[p.kind === 'git' ? 'Git repository' : 'Folder',p.local ? 'Local' : 'Remote',p.hidden ? 'Hidden' : ''].filter(Boolean).join(' \u00b7 ')}</Text>
    {counts.map(([label,key])=><Row key={key} justify="between"><Text>{label}</Text><Text>{p[key] ?? 'Unknown'}</Text></Row>)}
    {p.partial && <Text muted>Partial project inventory</Text>}
  </Stack>
}
function inventoryOverview(value: ProjectInventory) {
  const pages = Math.max(1,Math.ceil(value.projects.length/8))
  const page = Math.min(read(projectPage),pages-1)
  const metrics = [['Projects',value.directoryPartial ? (value.projects.length ? value.projects.length+'+' : 'Unknown') : String(value.projects.length)]]
  for (const [label,key] of counts) {
    const known = value.projects.flatMap(p=>p[key] === null ? [] : [p[key]!])
    const incomplete = value.directoryPartial || known.length !== value.projects.length ||
      (value.partial && !value.projects.some(p=>p.partial))
    const total = known.reduce((a,b)=>a+b,0)
    metrics.push([label,incomplete ? total ? total+'+' : 'Unknown' : String(total)])
  }
  return <Stack gap="md">
    <Grid columns={2} gap="sm">{metrics.map(([label,count]) => <Stack key={label} gap="none">
      <Text size="xs" muted>{label}</Text><Heading>{count}</Heading></Stack>)}</Grid>
    {value.partial && <Text muted>Partial inventory. Some projects or counts may be missing.</Text>}
    {!value.projects.length && !value.partial && <Text muted>No Orca projects found.</Text>}
    {value.projects.slice(page*8,(page+1)*8).map(p=><Stack key={p.id} gap="none">
      <Row justify="between"><Button size="sm" variant="ghost" onPress={()=>selectProject(p.id)}>{p.name}</Button>
        <Text size="xs" muted>{[p.kind==='git'?'Git':'Folder',p.local?'Local':'Remote',p.hidden?'Hidden':''].filter(Boolean).join(' / ')}</Text></Row>
      <Text size="xs" muted>{'Workspaces '+(p.workspaces ?? 'unknown')+'  |  Working '+(p.working ?? 'unknown')+
        '  |  Waiting '+(p.waiting ?? 'unknown')+(p.partial?'  |  Partial':'')}</Text>
    </Stack>)}
    {pages > 1 && <Row justify="between"><Button disabled={!page} onPress={()=>set(projectPage,page-1)}>Previous projects</Button>
      <Text>{page+1} / {pages}</Text><Button disabled={page+1>=pages} onPress={()=>set(projectPage,page+1)}>Next projects</Button></Row>}
  </Stack>
}

type FeedRow = {key:string; title:string; detail:string; state:string; tone:Tone; observedAt?:number; issue?:string; owner?:string; priority?:number; task?:DashboardTask; projectId?:string; repository?:string; coordinatorPaused?:boolean}
function pageControls(page:number, pages:number, change:(page:number)=>void, group:string) {
  return pages > 1 && <Row gap="sm" align="center">
    <Button size="xs" disabled={!page} onPress={()=>change(page-1)}>{'Previous '+group}</Button>
    <Text muted>{page+1} / {pages}</Text>
    <Button size="xs" disabled={page+1>=pages} onPress={()=>change(page+1)}>{'Next '+group}</Button>
  </Row>
}
function feed(rows:FeedRow[],pageAtom:typeof taskPage,group:string,work?:RepositoryWork) {
  const pageSize=group==='workstations'?2:group==='sessions'?3:4
  const pages=Math.max(1,Math.ceil(rows.length/pageSize))
  const page=Math.min(read(pageAtom),pages-1)
  const visible=rows.slice(page*pageSize,(page+1)*pageSize)
  const repositories=new Set(visible.map(row=>row.repository))
  const commonRepository=group==='issues' && repositories.size===1 ? visible[0]?.repository : undefined
  return <Stack gap="sm">
    {commonRepository && !(work?.sources.length===1 && work.open.length && work.sources[0].activity.repository===commonRepository) && <Text size="xs" muted>{commonRepository}</Text>}
    {visible.map((row,index)=><Stack key={row.key} gap="xs">
      {group==='issues' && index>0 && <Separator/>}
      {row.task ? taskHeading(row.task,row.key,'Inspect '+row.detail,row.state,row.tone,row.owner,commonRepository?undefined:row.repository) :
      <Row gap="sm" align="center">
      {group==='workstations' && glyph('assets/workstation.png',19)}
      {row.issue && <Box shrink={false}><Text muted>{row.issue}</Text></Box>}
      <Box grow minWidth={0}><Text weight="semibold">{row.title}</Text>
        {row.issue ? ((!commonRepository || row.owner) && <Text muted size="xs">{[commonRepository?'':row.repository,row.owner].filter(Boolean).join(' \u00b7 ')}</Text>) :
          (row.detail || row.observedAt) && <Text muted size="xs">{row.detail}{row.detail && row.observedAt ? ' · ' : ''}{!!row.observedAt && <RelativeTime at={row.observedAt} format="short" muted/>}</Text>}</Box>
      <Badge tone={row.tone}>{row.state}</Badge>
    </Row>}
    {work && row.task && linkedPulls(work,row.task,read(expandedTask)===row.key)}
    {row.task && assignmentEffort(row.task,read(expandedTask)===row.key,row.coordinatorPaused)}
    {row.task && read(expandedTask)===row.key && <Stack gap="xs">
      {row.task.agent && <Text>{'Agent · '+row.task.agent}</Text>}
      <Text>{row.task.validation}</Text>
      {row.task.activity.map((item,i)=><Text key={i} muted>{item}</Text>)}
      <Row wrap gap="xs">
        {row.repository && /^#[1-9]\d*$/.test(row.task.issue) && <Link href={'https://github.com/'+row.repository+'/issues/'+row.task.issue.slice(1)}>Open issue</Link>}
        {row.task.pr && row.task.pr.startsWith('https://github.com/'+row.repository+'/pull/') && /\/pull\/[1-9]\d*$/.test(row.task.pr) && <Link href={row.task.pr}>Open pull request</Link>}
        {row.projectId && read(inventory)?.projects.some(p=>p.id===row.projectId) && <Button size="xs" onPress={()=>selectProject(row.projectId!)}>Open project</Button>}
      </Row>
    </Stack>}
    </Stack>)}
    {pageControls(page,pages,n=>set(pageAtom,n),group)}
  </Stack>
}
function sessionRows(all:ProjectInventory|null,selected:string|null, linked=new Set<string>()):FeedRow[] {
  const names=new Map(all?.projects.map(p=>[p.id,p.name]))
  return (all?.nativeSessions ?? []).filter(s=>(!selected || s.projectId===selected) && !linked.has(JSON.stringify([s.projectId,s.workspaceId]))).map((s,index)=>({
    key:'session:'+index,title:s.title || s.workspaceName,detail:['Orca session',names.get(s.projectId) ?? s.projectId,s.provider].join(' · '),
    priority:s.state==='blocked'?0:s.state==='waiting'?1:s.state==='done'?4:2,
    state:s.state[0].toUpperCase()+s.state.slice(1),tone:s.state==='working'?'accent':s.state==='blocked'?'warning':'neutral'
  }))
}
const sessionPage=atom(0)
function sessionList(rows:FeedRow[],partial?:boolean) {
  if (!rows.length && !partial) return null
  return <Stack gap="sm"><Separator/><Heading level={3}>Orca sessions</Heading>
    {partial && <Text muted>Session inventory is incomplete.</Text>}
    {feed(rows,sessionPage,'sessions')}</Stack>
}
function nativeProjectSessions(all:ProjectInventory|null,selected:string,tasks:DashboardTask[]) {
  const linked=new Set(tasks.filter(t=>t.workspace).map(t=>JSON.stringify([selected,t.workspace])))
  return sessionList(sessionRows(all,selected,linked),all?.nativeSessionsPartial)
}
function isMerged(task:DashboardTask) {
  return task.stage==='complete' || ['CLEANUP_PENDING','MERGED'].includes(task.state)
}
function taskTotals(tasks:DashboardTask[]) {
  const totals={Queued:0,Active:0,Review:0,Merged:0}
  for (const task of tasks) {
    if (isMerged(task)) totals.Merged++
    else if (task.stage==='active') totals.Active++
    else if (task.stage==='review') totals.Review++
    else if (task.stage==='queue') totals.Queued++
  }
  return totals
}
function policySummary(values:(string|undefined)[],partial:boolean) {
  const known=new Set(values.filter(Boolean))
  if (known.size>1) return 'Mixed'
  if (!known.size) return 'Unknown'
  if (partial || values.some(value=>!value)) return 'Partial'
  return values[0]!
}
function aggregatePolicies(projects:Overview['projects'],partial:boolean) {
  const protection=policySummary(projects.map(p=>p.policy?.branchProtection==='enabled'?'Enabled':
    p.policy?.branchProtection==='disabled'?'Disabled':undefined),partial)
  const observed=projects.some(p=>p.sources.claims!=='unavailable')
  const ownership=!observed?'Unknown':partial || projects.some(p=>p.sources.claims!=='current')?'Partial':'Observed'
  const mode=policySummary(projects.map(p=>p.policy && modeLabels[p.policy.mode]),partial)
  return <Stack gap="xs"><Separator/>
    {policyRow('assets/shield.png','Protected default branch',protection,protection==='Enabled'?'success':'neutral')}
    {policyRow('assets/lock.png','Distributed task ownership',ownership,ownership==='Observed'?'success':'neutral')}
    {policyRow('assets/merge.png','Merge policy',mode,'neutral')}
  </Stack>
}
function aggregateDashboard(all:ProjectInventory|null,coordinator:DashboardSnapshot|null,selected:string|null,project:Project|undefined) {
  const report=read(overview)
  const projects=(read(overviewError)?[]:report?.projects ?? []).filter(p=>(!selected || p.projectId===selected) &&
    (!all || eligibleRepository(all.projects.find(local=>local.id===p.projectId))) &&
    (p.projectId!==coordinator?.repositoryId || matchesProject(coordinator,p)))
  const repo=coordinator && repositoryOf(coordinator)
  if (coordinator?.repositoryId && repo && (!selected || coordinator.repositoryId===selected) &&
      (!all || eligibleRepository(all.projects.find(p=>p.id===coordinator.repositoryId)))) {
    const index=projects.findIndex(p=>matchesProject(coordinator,p))
    const shared=projects[index]
    const at=report?.observedAt ?? 0
    const {ledger,stations}=observedTeam(coordinator,shared,at)
    const current:OverviewProject={projectId:coordinator.repositoryId,repository:repo,localInstallation:coordinator.localInstallation,policy:shared?.policy,
      repositoryActivity:shared?.repositoryActivity,repositoryActivityStatus:shared?.repositoryActivityStatus,
      tasks:projectTasks(coordinator,shared,at),
      claims:ledger?.claims ?? [],stations,
      sources:{tasks:completeRows(coordinator,shared,at)?'current':'partial',
        claims:ledger?.status==='current'?'current':ledger?.observedAt?'partial':'unavailable',
        stations:shared?.sources.stations ?? 'unavailable'}}
    if (index<0) projects.push(current)
    else projects[index]=current
  }
  const pipelineRows:FeedRow[]=[]
  const workstations=new Map<string,{at:number;assigned?:number;developer?:string;claims:number}>()
  const issues=new Set<string>()
  const claimedIssues=new Set<string>()
  const knownTasks=new Set(projects.flatMap(p=>p.tasks.map(t=>p.repository.toLowerCase()+'/'+t.issue)))
  const linked=new Set<string>()
  const reportedTasks:DashboardTask[]=[]
  const observedByRepository=new Map<string,DashboardTask[]>()
  for (const project of projects) {
    const repository=project.repository.toLowerCase()
    const observed=observedByRepository.get(repository) ?? []
    observedByRepository.set(repository,observed)
    for (const task of project.tasks) {
      const key=project.repository.toLowerCase()+'/'+task.issue
      if (task.workspace) linked.add(JSON.stringify([project.projectId,task.workspace]))
      if (issues.has(key)) continue
      issues.add(key)
      reportedTasks.push(task)
      observed.push(task)
      const merged=isMerged(task)
      const owner=project.claims.find(c=>'#'+c.issue===task.issue && c.expiresAt>Date.now())?.developer
      pipelineRows.push({key,title:task.title,issue:task.issue,owner,task,projectId:project.projectId,repository:project.repository,
        detail:['Autopilot',project.repository+' '+task.issue,owner].filter(Boolean).join(' \u00b7 '),
        priority:merged?4:task.stage==='blocked' || /fail|blocked/i.test(task.state)?0:task.stage==='review' || /approval/i.test(task.state)?1:2,
        coordinatorPaused:coordinator?.status==='Paused' && project.projectId===coordinator.repositoryId,
        state:task.state.charAt(0).toUpperCase()+task.state.slice(1).toLowerCase().replace(/_/g,' '),tone:merged?'success':stageTones[task.stage]})
    }
    for (const claim of project.claims) {
      const key=project.repository.toLowerCase()+'/#'+claim.issue
      if (claim.expiresAt<=Date.now() || claimedIssues.has(key)) continue
      claimedIssues.add(key)
      const station=workstations.get(claim.installation) ?? {at:0,claims:0}
      station.developer=claim.developer
      station.claims++
      workstations.set(claim.installation,station)
      if (!knownTasks.has(key)) {
        const issue='#'+claim.issue
        const title=project.repositoryActivity?.issues.find(item=>item.number===claim.issue)?.title || 'Claimed issue'
        const task:DashboardTask={id:key,issue,title,stage:'active',state:'Claimed',validation:'Active claim held by '+claim.developer,
          actions:[],activity:[],dependencies:[],retries:0}
        observed.push(task)
        reportedTasks.push(task)
        pipelineRows.push({key,title,issue,task,projectId:project.projectId,repository:project.repository,owner:claim.developer,
          detail:'Autopilot · '+project.repository+' '+issue+' · '+claim.developer,state:'Claimed',tone:'accent'})
      }
    }
    for (const row of project.stations) {
      const station=workstations.get(row.id) ?? {at:0,claims:0}
      if (row.at>=station.at) { station.at=row.at; station.assigned=row.assigned }
      workstations.set(row.id,station)
    }
  }
  const sessions=sessionRows(all,selected,linked)
  const localSessions=all?.nativeSessions?.filter(s=>s.local===true && (!selected || s.projectId===selected))
  const localActivity=localSessions?.length ? ['working','waiting','blocked'].flatMap(state=>{
    const count=localSessions.filter(s=>s.state===state).length
    return count ? [count+(all?.nativeSessionsPartial?'+':'')+' '+state] : []
  }).join(' \u00b7 ') : ''
  const team:FeedRow[]=[]
  if (coordinator || all) team.push({key:'local',title:'This workstation',detail:localActivity || (coordinator?.resources && (!selected || coordinator.repositoryId===selected) ?
    coordinator.resources.assigned+' Autopilot roles assigned' : ''),state:'Connected',tone:'success'})
  for (const [id,station] of workstations) {
    if (id===coordinator?.localInstallation || projects.some(p=>p.localInstallation===id)) continue
    const fresh=station.at>0 && Date.now()-station.at<30*60_000
    team.push({key:id,title:station.developer ?? 'Workstation '+id.slice(0,8),
      observedAt:station.at || undefined,detail:station.claims ? station.claims+(station.claims===1?' active claim':' active claims') : '',
      state:fresh ? station.assigned ? 'Active' : 'Idle' : station.claims ? 'Lease active' : 'Last observed',tone:fresh?'success':'neutral'})
  }
  const partial=report?.partial || projects.some(p=>p.sources.tasks!=='current') || !!read(overviewError)
  const rows=pipelineRows.sort((a,b)=>(a.priority ?? 2)-(b.priority ?? 2))
  const sources=new Map<string,RepositorySource>()
  for (const p of projects) {
    const activity=p.repositoryActivity
    if (!activity || read(overviewError) || activity.repository.toLowerCase()!==p.repository.toLowerCase()) continue
    const key=activity.repository.toLowerCase()
    const earlier=sources.get(key)
    sources.set(key,{activity:earlier && earlier.activity.observedAt>activity.observedAt?earlier.activity:activity,
      tasks:observedByRepository.get(key) ?? []})
  }
  const selection=selected && project && eligibleRepository(project)
  const unavailable=projects.filter(p=>p.repositoryActivityStatus==='unavailable' || !p.repositoryActivity && p.repositoryActivityStatus==='partial')
  const work=selection ? selectedWork(project,projects.map(p=>({repository:p.repository,tasks:observedByRepository.get(p.repository.toLowerCase()) ?? []}))) : collectRepositoryWork([...sources.values()],
    unavailable.length?'Activity unavailable for '+unavailable.map(p=>p.repository).join(', '):undefined)
  return <Stack gap="md">
    {metricStrip(reportedTasks,work,!partial || !!selection && !projects.length,projects.length>0 || !!work.sources.length)}
    <Separator/><Stack gap="sm"><Heading level={2}>Connected development team</Heading>
    {feed(team,teamPage,'workstations')}
    {contributors(work.sources.map(source=>source.activity))}
    </Stack>
    <Separator/><Stack gap="sm"><Heading level={2}>Live task pipeline</Heading>
    {read(overviewLoading) && <Spinner label="Loading task activity"/>}
    {read(overviewError) && <Text muted>{'Workflow overview unavailable · '+read(overviewError)}</Text>}
    {partial && report && <Text muted>Workflow activity is incomplete.</Text>}
    {!rows.length && !work.sources.length && !work.unavailable && !work.loading && !read(overviewLoading) && <Text muted>No issue activity reported.</Text>}
    {work.open.length>0 && repositoryWork(work,!!rows.length)}
    {rows.length>0 && feed(rows,taskPage,'issues',work)}
    {!work.open.length && repositoryWork(work,!!rows.length)}
    {!selected && coordinator?.repositoryId && ['Running','Paused','Blocked'].includes(coordinator.status) && all?.projects.some(p=>p.id===coordinator.repositoryId) &&
      <Button size="sm" onPress={()=>selectProject(coordinator.repositoryId)}>Open coordinator project</Button>}
    </Stack>
    <Collapsible title="Workflow policies">{aggregatePolicies(projects,!report || report.partial || !!read(overviewError))}</Collapsible>
    {sessionList(sessions,all?.nativeSessionsPartial)}
  </Stack>
}

function selectedWork(project:Project|undefined, workflows:{repository?:string;tasks:DashboardTask[]}[]) {
  if (!project || !eligibleRepository(project)) return collectRepositoryWork([])
  const result=read(repositoryRead)
  if (!result || result.projectId!==project.id) return collectRepositoryWork([])
  const activity=result.activity
  const report=read(overview)
  const invalidated=report?.projects.some(p=>p.projectId===project.id && !p.repository)
  if (invalidated && activity && report!.observedAt>=activity.observedAt)
    return collectRepositoryWork([],'Repository identity changed. Refresh to read current work.')
  if (activity && workflows.some(p=>p.repository) && !workflows.some(p=>p.repository?.toLowerCase()===activity.repository.toLowerCase()))
    return collectRepositoryWork([],'Repository identity changed. Refresh to read current work.')
  const workflow=workflows.find(p=>p.repository?.toLowerCase()===activity?.repository.toLowerCase())
  return collectRepositoryWork(activity?[{activity,tasks:workflow?.tasks ?? []}]:[],result.failure && 'Repository work unavailable · '+result.failure,result.loading)
}

function projectOptions(projects: Project[]) {
  const names = new Intl.Collator(env.locale, { sensitivity:'base', numeric:true })
  const ordered = [...projects].sort((a,b) => names.compare(a.name,b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return [{value:'all',label:'All'}, ...ordered.map((p,i) => {
    const ambiguous = names.compare(p.name,'All') === 0 ||
      (i > 0 && names.compare(p.name,ordered[i-1].name) === 0) ||
      (i+1 < ordered.length && names.compare(p.name,ordered[i+1].name) === 0)
    const label = ambiguous ? p.name+' ('+(p.local?'local':'remote')+', '+p.kind+', '+p.id+')' : p.name
    return {value:'project:'+p.id,label}
  })]
}

function projectPicker(projects: Project[], selected: string | null) {
  const options = projectOptions(projects)
  const current = selected ? 'project:'+selected : 'all'
  const menu = read(projectMenu)
  const choose = (value:string) => {
    if (value === 'all') return selectProject(null)
    const project = read(inventory)?.projects.find(item=>'project:'+item.id===value)
    if (project) return selectProject(project.id)
  }
  if (!menu) {
    const search = {value:'search',label:'Search all projects…'}
    // Orca accepts 500 Select options, including All and the search action.
    const overflow = options.length > 499
    const visible = options.slice(0,499)
    const committed = options.find(option=>option.value===current)
    if (overflow && committed && !visible.includes(committed)) visible[visible.length-1] = committed
    if (overflow) visible.splice(1,0,search)
    else visible.push(search)
    return <Select label="Orca project" labelHidden value={current} placeholder="Project unavailable" options={visible}
      onChange={value=>value==='search' ? set(projectMenu,{query:'',page:0}) : choose(value)}/>
  }
  const query = menu.query
  const normalize = (text:string) => text.trim().toLocaleLowerCase(env.locale).normalize('NFD').replace(/\p{M}/gu,'')
  const matchesFor = (text:string) => {
    const term = normalize(text)
    if (!term) return options
    const words = term.split(/\s+/)
    return options.flatMap(option=>{
      const name = normalize(option.label)
      if (!words.every(word=>name.includes(word))) return []
      const rank = name === term ? 0 : name.startsWith(term) ? 1 : 2
      return [{option,rank}]
    }).sort((a,b)=>a.rank-b.rank).map(hit=>hit.option)
  }
  const matches = matchesFor(query)
  const pageSize = 12
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const page = Math.min(menu.page, pages-1)
  const edit = (text:string) => set(projectMenu,{query:text,page:0})
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Input type="search" label="Search all projects" labelHidden value={query}
        placeholder="Search all projects…" onChange={edit} onSubmit={text=>{
          if (!text.trim()) return
          const first = matchesFor(text)[0]
          if (first) return choose(first.value)
        }}/></Box>
      <IconButton icon="close" label="Close project search" variant="ghost" size="sm" onPress={()=>set(projectMenu,null)}/>
    </Row>
    <Box border radius="md" background="card">
      {matches.length ? <Box maxHeight={220} scroll="y"><List label="Matching projects">
        {matches.slice(page*pageSize,(page+1)*pageSize).map(option=>
          <ListItem key={option.value} title={option.label} current={option.value===current} onPress={()=>choose(option.value)}/>)}
      </List></Box> : <Box padding="sm"><Text muted>No matching projects.</Text></Box>}
      {pages>1 && pageControls(page,pages,next=>set(projectMenu,{query,page:next}),'projects')}
    </Box>
  </Stack>
}

export default function Panel() {
  const coordinator = read(snapshot)
  const report=read(overview)
  const current=coordinator && !newerRepository(coordinator,report) ? coordinator : null
  const all = read(inventory)
  const selected = read(selectedProject)
  const project = all?.projects.find(item=>item.id===selected)
  const data = project && current?.repositoryId === project.id && project.local && !project.hidden && project.kind === 'git' ? current : null
  const stopPending = read(stopping)
  const pending = read(busy) || stopPending
  const failure = read(error)
  const tab = read(drawer)
  const protection = data?.readiness.find(item => item.label === 'Branch protection')
  const stale = data?.readiness.some(item => item.label === 'Discovery' && !item.ready)
  const protectedBranch = !stale && protection?.detail === 'Enabled'
  const queue = data?.guardedQueueEligible === true && data?.mode === 'automatic'
  const shared=data && report?.projects.find(p=>matchesProject(data,p))
  const at=report?.observedAt ?? 0
  const tasks=data?projectTasks(data,shared ?? undefined,at):[]
  const work=selectedWork(project,[{repository:data ? repositoryOf(data):undefined,tasks}])
  const measured=!!data && completeRows(data,shared ?? undefined,at)
  const team=data && observedTeam(data,shared ?? undefined,at)
  return <Box gap="md">
    <Stack gap="sm">
    <Row justify="between" align="center">
      <Row gap="sm" align="center">{glyph('assets/autopilot.png',28)}<Heading>Autopilot</Heading></Row>
      <Row gap="xs"><IconButton icon="refresh" label="Refresh" variant="ghost" size="sm" disabled={read(inventoryLoading)}
        onPress={async () => { await Promise.all([refreshInventory(),refreshOverview(),refreshRepository(read(selectedProject)),request()]) }}/>
      <Badge tone={data?.status === 'Running' ? 'success' : data?.status === 'Blocked' ? 'warning' : 'neutral'}>{data?.status ?? (selected ? 'Project' : 'All projects')}</Badge></Row>
    </Row>
    {failure && <Card title="Request failed"><Text>{failure}</Text></Card>}
    {projectPicker(all?.projects ?? [],selected)}
    </Stack>
    {read(inventoryError) && <Card title="Inventory unavailable"><Text>{read(inventoryError)}</Text></Card>}
    {!all && read(inventoryLoading) && <Spinner label="Loading project inventory"/>}
    {!data && aggregateDashboard(all,current,selected,project)}
    {all && !selected && <Stack gap="xs"><Button size="sm" variant="ghost" onPress={()=>set(directoryOpen,!read(directoryOpen))}>
      {read(directoryOpen) ? 'Hide project directory' : 'Project directory'}</Button>
      {read(directoryOpen) && inventoryOverview(all)}</Stack>}
    {project && !data && projectDetails(project)}
    {selected && !project && all && <Text muted>The current inventory does not include this project.</Text>}
    {project && !data && <Text muted>{canSelect(project,coordinator) ? 'Connecting to project workflow.' : 'Read-only project view.'}</Text>}
    {project && !data && canSelect(project,coordinator) && !pending &&
      <Button onPress={() => selectProject(project.id)}>Connect project workflow</Button>}
    {!data && coordinator?.repositoryId && coordinator.controls.includes('emergencyStop') &&
      <Button disabled={stopPending} onPress={() => request({type:'emergencyStop',projectId:coordinator.repositoryId!})}>
        {'Emergency stop \u00b7 ' + (all?.projects.find(p=>p.id===coordinator.repositoryId)?.name ?? coordinator.repositoryId)}</Button>}
    {data && <Stack gap="md">
      {metricStrip(tasks,work,measured || !data.onboarded,true)}
      <Separator/>
      <Stack gap="sm">{team && workstationRows({...data,ledger:team.ledger},team.stations)}
        {contributors(work.sources.map(source=>source.activity))}
      </Stack>
      <Separator/>
      {pipeline(data,pending,tasks,team?.ledger?.status==='current'?team.ledger.claims:[],work)}
      <Collapsible title="Workflow policies"><Stack gap="xs">
        {policyRow('assets/shield.png','Protected default branch', protectedBranch ? 'Enabled' : stale ? 'Unknown' : protection?.detail === 'Disabled' ? 'Disabled' : 'Unknown', protectedBranch ? 'success' : 'neutral')}
        {policyRow('assets/lock.png','Distributed task ownership',team?.ledger?.status === 'current' ? 'Observed' : team?.ledger?.status === 'stale' ? 'Stale' : team?.ledger?.status === 'partial' ? 'Partial' : data.repositoryId ? 'Unknown' : 'Awaiting project',team?.ledger?.status === 'current' ? 'success' : 'neutral')}
        {policyRow('assets/merge.png','Quality-gated merging',queue && !stale ? 'Automatic' : data.mode === 'automatic' ? 'Unavailable' : modeLabels[data.mode],queue && !stale ? 'success' : 'neutral')}
      </Stack></Collapsible>
      {(data.controls.includes('finishOnboarding') || data.controls.includes('start')) &&
        <Text size="xs" muted>{data.readiness.find(item => item.label === (data.onboarded ? 'Automation' : 'Read-only onboarding'))?.detail}</Text>}
      {!!data.controls.length && <Row wrap>{data.controls.map(type => {
        if (type === 'emergencyStop') {
          const projectId = data.repositoryId
          return projectId && <Button key={type} disabled={stopPending}
            onPress={() => request({ type, projectId })}>{stopPending ? 'Stopping...' : controlLabels[type]}</Button>
        }
        return <Button key={type} disabled={pending} onPress={() => request({ type },data.repositoryId)}>{controlLabels[type]}</Button>
      })}</Row>}

      <Row wrap gap="xs">
        <Button variant="ghost" size="sm" icon="settings" onPress={() => set(drawer,tab === 'settings' ? null : 'settings')}>Settings</Button>
        {data.issueRepository && <Button variant="ghost" size="sm" icon="add" onPress={() => set(drawer,tab === 'issues' ? null : 'issues')}>Tasks</Button>}
        <Button variant="ghost" size="sm" icon="activity" onPress={() => set(drawer,tab === 'activity' ? null : 'activity')}>Activity</Button>
        {data.status === 'Running' && <Button size="sm" disabled={pending} onPress={() => request('tick',data.repositoryId)}>Sync now</Button>}

      </Row>
      {nativeProjectSessions(all,project!.id,tasks)}
      {tab === 'settings' && <Stack gap="sm">
      {presenceSettings(data)}
      {project && <Card title="Project inventory">{projectDetails(project)}</Card>}
      {data.issueRepository && studioReadiness(data.issueRepository,pending)}
      <Card title="Readiness and permissions"><Stack gap="xs">
        {!data.readiness.length && <Text>Readiness has not been reported.</Text>}
        {data.readiness.map((item, i) => <Text key={i}>{item.label} · {item.ready ? 'Ready' : 'Blocked'} · {item.detail}</Text>)}
        {!data.permissions.length && <Text>Permissions have not been reported.</Text>}
        {data.permissions.map((item, i) => <Text key={i}>{item.label} · {item.granted ? 'Granted' : 'Unavailable'} · {item.detail}</Text>)}
      </Stack></Card>
      <Select label="Automation mode" value={data.mode} disabled={pending || !data.modes.length}
        options={(Object.keys(modeLabels) as AutomationMode[]).map(mode => ({ value: mode, label: modeLabels[mode], disabled: !data.modes.includes(mode) }))}
        onChange={value => { const mode = data.modes.find(item => item === value); if (mode) return request({ type: 'setMode', mode },data.repositoryId) }} />
      </Stack>}
      {tab === 'issues' && <Stack gap="sm">
      {data.issueRepository && creationForm(data.issueRepository, pending)}
      {data.issueRepository && intakeForm(data.issueRepository, pending)}
      </Stack>}
      {tab === 'activity' && <Stack gap="sm">
      {data.resources && <Card title="Local resources"><Stack gap="xs">
        <Text>Assigned agent roles {data.resources.assigned}</Text>
        <Text>Host memory used · {data.resources.memoryPercent === undefined ? 'Unknown' : data.resources.memoryPercent + '%'}</Text>
        <Text>Agents enabled in Orca · {data.resources.cliAgents?.join(', ') || (data.resources.cliAgents ? 'None found' : 'Unknown')}</Text>
        {data.resources.roleAgents && Object.entries(data.resources.roleAgents).map(([role,agent]) => <Text key={role}>{role} preference · {agent}</Text>)}
        <Text>Configured agent · {data.resources.preferredAgent || 'Unknown'}</Text>
      </Stack></Card>}
      {data.ledger && <Card title="Team ownership"><Stack gap="xs">
        <Text>Ledger · {data.ledger.status}{data.ledger.observedAt ? ' · ' + new Date(data.ledger.observedAt).toLocaleString() : ''}</Text>
        {data.ledger.status === 'current' && !data.ledger.claims.length && <Text muted>No active claims observed.</Text>}
        {data.ledger.claims.map(claim => <Stack gap="xs" key={claim.issue}>
          <Text weight="semibold">#{claim.issue} · {claim.developer}</Text>
          <Text>Machine installation · {claim.installation}</Text>
          <Text>Execution · {claim.execution}</Text>
          <Text>Heartbeat · {new Date(claim.heartbeatAt).toLocaleString()}</Text>
          <Text>Lease {claim.expiresAt <= Date.now() ? 'expired' : 'expires'} · {new Date(claim.expiresAt).toLocaleString()}</Text>
        </Stack>)}
      </Stack></Card>}
      <Card title="Team activity"><Stack gap="xs">{data.activity.length ? data.activity.map((item, i) => <Text key={i}>{item}</Text>) : <Text muted>No activity recorded.</Text>}</Stack></Card>
      <Card title="Audit log"><Stack gap="xs">{data.audit.length ? data.audit.map((item, i) => <Text key={i}>{item}</Text>) : <Text muted>No audit entries.</Text>}</Stack></Card>
      </Stack>}
    </Stack>}

  </Box>
}
