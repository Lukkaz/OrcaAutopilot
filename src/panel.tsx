import {
  atom, Badge, Box, Button, Card, Code, Grid, Heading, IconButton, Image, Input, Textarea, Link, plugin, read, Row, Select, Separator, set,
  Spinner, Stack, Text, type PanelContext, type Tone
} from 'orca'
import type { ProjectInventory, IssuePreview, TaskRepository, AutomationMode, DashboardAction, DashboardSnapshot, DashboardTask } from './protocol'

const inventory = atom<ProjectInventory | null>(null)
const inventoryError = atom('')
const inventoryLoading = atom(false)
const selectedProject = atom<string | null>(null)
const projectPage = atom(0)
let inventoryVersion = 0
function inventoryUpdate(value: ProjectInventory) {
  inventoryVersion++
  set(inventory,value)
  set(inventoryError,'')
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
  const target = read(snapshot)?.issueRepository
  return read(selectedProject) === repository.projectId && !!target && scope(target) === scope(repository)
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
  if (!current || next.revision >= current.revision) set(snapshot, next)
}

async function request(action?: DashboardAction | 'tick', expectedProject?: string | null) {
  const isStop = typeof action === 'object' && action.type === 'emergencyStop'
  if (isStop && action.projectId !== read(snapshot)?.repositoryId) return
  if (action && !isStop && !(typeof action === 'object' && action.type === 'selectRepository') &&
      (!expectedProject || expectedProject !== read(selectedProject) || expectedProject !== read(snapshot)?.repositoryId)) return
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
  ctx.subscriptions.push(plugin.on('dashboard.changed', receive), plugin.on('dashboard.inventoryChanged',inventoryUpdate))
  void refreshInventory()
  void request()
}

function taskCard(project: string | null, task: DashboardTask, pending: boolean, repo?: TaskRepository, canOpenWorkspace?: boolean) {
  const issueLink = repo && githubLink(repo, 'issues', task.issue.replace(/^#/, ''))
  const prNumber = task.pr?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/i)
  const prLink = repo && prNumber?.[1].toLowerCase() === repo.fullName.toLowerCase() && githubLink(repo, 'pull', prNumber[2])
  return <Card key={task.id} title={task.title} description={[task.issue, task.state].filter(Boolean).join(' · ')}>
    <Stack gap="xs">
      {task.role && <Text>Assigned role · {task.role}</Text>}
      {task.agent && <Text>Agent · {task.agent}</Text>}
      {task.workspace && <Text>Workspace · {task.workspace}</Text>}
      {task.pr && <Text>Pull request · {task.pr}</Text>}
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
  </Card>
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

function workstationRows(data: DashboardSnapshot) {
  const remote = new Map<string, {developer: string; count: number; expires: number}>()
  for (const claim of data.ledger?.claims ?? []) {
    if (claim.installation === data.localInstallation) continue
    const row = remote.get(claim.installation)
    remote.set(claim.installation, {developer: claim.developer, count: (row?.count ?? 0) + 1,
      expires: Math.max(row?.expires ?? 0, claim.expiresAt)})
  }
  const leaseOnly = Array.from(remote).filter(([id]) => !data.presence?.rows.some(row => row.id === id))
  const assigned = data.resources?.assigned
  return <Stack gap="md">
    <Heading level={2}>Connected development team</Heading>
    <Row align="center" gap="sm">
      {glyph('assets/workstation.png',19)}
      <Box grow minWidth={0} gap="xs">
        <Row justify="between"><Text weight="semibold">This workstation</Text><Badge tone="success">Connected</Badge></Row>
        <Text muted>{assigned === undefined ? 'Assigned agents unknown' : assigned + ' agents assigned'}</Text>
      </Box>
    </Row>
    {data.presence && <Stack gap="xs">
      <Text muted size="xs">Share a random workstation ID, timestamp and agent activity, including idle time, through GitHub commits on autopilot/presence. Commits show your GitHub identity and stay in history.</Text>
      <Button size="xs" disabled={read(busy) || read(stopping)} onPress={() => request({type:'setPresence',repository:data.presence!.target,enabled:!data.presence!.enabled},data.repositoryId)}>
        {data.presence.enabled ? 'Stop sharing presence' : 'Share workstation presence'}</Button>
      {data.presence.enabled && data.presence.status === 'waiting' && <Text muted>Waiting for first presence report</Text>}
      {data.presence.status === 'unavailable' && <Text muted>Presence update unavailable. Retrying.</Text>}
      {data.presence.rows.filter(row=>row.id !== data.localInstallation).map(row => {
        const fresh = Date.now() - row.at < 30 * 60_000
        return <Stack key={row.id} gap="xs"><Text weight="semibold">{'Workstation ' + row.id.slice(0,8)}</Text>
          <Text muted>{fresh ? (row.assigned ? 'Active' : 'Idle') + ' at last report \u00b7 ' + row.assigned + ' agents assigned' : 'Offline or sharing stopped'}</Text>
          {remote.has(row.id) && <Text muted>{remote.get(row.id)!.count} observed task claims</Text>}
          <Text muted size="xs">{'Last report \u00b7 ' + new Date(row.at).toLocaleString()}</Text></Stack>
      })}
    </Stack>}
    {leaseOnly.slice(0,5).map(([id, row]) => <Row key={id} align="center" gap="sm">
      {glyph('assets/workstation.png',19)}
      <Box grow minWidth={0} gap="xs">
        <Row justify="between" wrap><Text weight="semibold">{row.developer}</Text>
          <Badge tone={data.ledger?.status === 'current' && row.expires > Date.now() ? 'success' : 'neutral'}>
            {data.ledger?.status !== 'current' ? 'Last observed' : row.expires > Date.now() ? 'Lease active' : 'Lease expired'}</Badge></Row>
        <Text muted>{'Workstation ' + id.slice(0,8) + ' \u00b7 ' + row.count + (row.count === 1 ? ' task claim' : ' task claims')}</Text>
      </Box>
    </Row>)}
    {leaseOnly.length > 5 && <Text muted>{leaseOnly.length - 5} more workstations in Activity.</Text>}
    {data.onboarded && data.ledger?.status !== 'current' && <Text muted size="xs">{'Team ownership \u00b7 ' + (data.ledger?.status ?? 'unknown')}</Text>}
  </Stack>
}

function pipeline(data: DashboardSnapshot, pending: boolean) {
  const selected = read(expandedTask)
  const pages = Math.max(1, Math.ceil(data.tasks.length / 6))
  const page = Math.min(read(taskPage), pages - 1)
  const tasks = data.tasks.slice(page * 6, (page + 1) * 6)
  const tone = {queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',complete:'success',blocked:'neutral'} as const
  const short: Record<string,string> = {COMPLETE:'Merged', REVIEWING:'Reviewing', IMPLEMENTING:'Implementing', CI_PENDING:'CI pending',
    READY_TO_MERGE:'Ready to merge', CLEANUP_PENDING:'Cleanup pending'}
  return <Stack gap="sm">
    <Heading level={2}>Live task pipeline</Heading>
    {!tasks.length && <Text muted>{data.onboarded ? 'No tasks reported for this project.' : 'Select and connect a project to see its tasks.'}</Text>}
    {tasks.map(task => <Stack key={task.id} gap="xs">
      <Row gap="sm" align="center">
        <Box shrink={false}><Text muted>{task.issue}</Text></Box>
        <Box grow minWidth={0}><Text weight="semibold" truncate>{task.title}</Text></Box>
        <Box shrink={false}><Badge tone={tone[task.stage]}>{short[task.state] ?? (task.state.includes('_') ? task.state.toLowerCase().replace(/_/g,' ') : task.state)}</Badge></Box>
        <IconButton icon={selected === task.id ? 'collapse' : 'expand'} label={'Inspect ' + task.issue} tooltip={task.title}
          variant="ghost" size="xs" onPress={() => set(expandedTask,selected === task.id ? null : task.id)}/>
      </Row>
      {selected === task.id && taskCard(data.repositoryId,task,pending,data.issueRepository,data.canOpenWorkspace)}
    </Stack>)}
    {pages > 1 && <Row gap="sm" align="center">
      <Button variant="ghost" size="xs" disabled={page === 0} onPress={() => set(taskPage,page - 1)}>Previous</Button>
      <Text muted>{page + 1} / {pages}</Text>
      <Button variant="ghost" size="xs" disabled={page + 1 >= pages} onPress={() => set(taskPage,page + 1)}>Next</Button>
    </Row>}
    {!!data.omittedTasks && <Text muted>{data.omittedTasks} additional tasks omitted from this view.</Text>}
  </Stack>
}

function policyRow(icon: string, label: string, value: string, tone: Tone) {
  return <Row justify="between" gap="sm">
    <Row gap="sm">{glyph(icon,17)}<Text>{label}</Text></Row><Badge tone={tone}>{value}</Badge>
  </Row>
}

type Project = ProjectInventory['projects'][number]
function canSelect(p: Project, coordinator: DashboardSnapshot | null) {
  return p.local && !p.hidden && p.kind === 'git' && !!coordinator && !['Running','Paused','Blocked'].includes(coordinator.status)
}
async function selectProject(id: string | null) {
  set(selectedProject,id)
  set(expandedTask,null)
  set(drawer,null)
  set(taskPage,0)
  set(projectPage,0)
  set(error,'')
  if (!id) return
  const project = read(inventory)?.projects.find(p=>p.id===id)
  const coordinator = read(snapshot)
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

function projectOptions(projects: Project[]) {
  const names = new Set<string>(), duplicates = new Set<string>()
  for (const p of projects) {
    if (names.has(p.name)) duplicates.add(p.name)
    names.add(p.name)
  }
  return [{value:'all',label:'All'}, ...projects.map(p => ({value:'project:'+p.id,
    label:duplicates.has(p.name) || p.name==='All' ? p.name+' ('+(p.local?'local':'remote')+', '+p.kind+', '+p.id+')' : p.name}))]
}

export default function Panel() {
  const coordinator = read(snapshot)
  const all = read(inventory)
  const selected = read(selectedProject)
  const project = all?.projects.find(item=>item.id===selected)
  const data = project && coordinator?.repositoryId === project.id && project.local && !project.hidden && project.kind === 'git' ? coordinator : null
  const stopPending = read(stopping)
  const pending = read(busy) || stopPending
  const failure = read(error)
  const tab = read(drawer)
  const protection = data?.readiness.find(item => item.label === 'Branch protection')
  const stale = data?.readiness.some(item => item.label === 'Discovery' && !item.ready)
  const protectedBranch = !stale && protection?.detail === 'Enabled'
  const queue = data?.guardedQueueEligible === true && data?.mode === 'automatic'
  const metrics = [['Queued',data?.totals?.queued],['Active',data?.totals?.active],['Review',data?.totals?.review],['Merged',data?.totals?.merged]] as const
  return <Box border radius="lg" background="muted" padding="lg" gap="lg">
    <Row justify="between" align="center">
      <Row gap="sm" align="center">{glyph('assets/autopilot.png',27)}
        <Stack gap="none"><Heading>Autopilot</Heading><Text muted>Team dashboard</Text></Stack></Row>
      <Badge tone={data?.status === 'Running' ? 'success' : data?.status === 'Blocked' ? 'warning' : 'neutral'}>{data?.status ?? (selected ? 'Project' : 'All projects')}</Badge>
    </Row>
    {failure && <Card title="Request failed"><Text>{failure}</Text></Card>}
    <Select label="Orca project" value={selected ? 'project:' + selected : 'all'}
      options={projectOptions(all?.projects ?? [])}
      onChange={value => selectProject(value === 'all' ? null : value.slice(8))}/>
    <Row justify="between" align="center"><Heading level={2}>{selected ? project?.name ?? 'Project unavailable' : 'Project inventory'}</Heading>
      <IconButton icon="refresh" label="Refresh" variant="ghost" size="sm" disabled={read(inventoryLoading)}
        onPress={async () => { await Promise.all([refreshInventory(),request()]) }}/></Row>
    {read(inventoryError) && <Card title="Inventory unavailable"><Text>{read(inventoryError)}</Text></Card>}
    {!all && read(inventoryLoading) && <Spinner label="Loading project inventory"/>}
    {all && !selected && inventoryOverview(all)}
    {project && projectDetails(project)}
    {selected && !project && all && <Text muted>The current inventory does not include this project.</Text>}
    {project && !data && <Text muted>{canSelect(project,coordinator) ? 'Connecting to project workflow.' : 'Read-only project view.'}</Text>}
    {project && !data && canSelect(project,coordinator) && !pending &&
      <Button onPress={() => selectProject(project.id)}>Connect project workflow</Button>}
    {!data && coordinator?.repositoryId && coordinator.controls.includes('emergencyStop') &&
      <Button disabled={stopPending} onPress={() => request({type:'emergencyStop',projectId:coordinator.repositoryId!})}>
        {'Emergency stop \u00b7 ' + (all?.projects.find(p=>p.id===coordinator.repositoryId)?.name ?? coordinator.repositoryId)}</Button>}
    {data && <Stack gap="lg">
      <Grid columns={4} gap="sm">{metrics.map(([name,value]) => <Stack key={name} gap="xs">
        <Text muted>{name}</Text><Heading>{value === undefined ? '\u2014' : String(value)}</Heading>
      </Stack>)}</Grid>
      <Separator/>
      {workstationRows(data)}
      <Separator/>
      {pipeline(data,pending)}
      <Separator/>
      <Stack gap="md">
        {policyRow('assets/shield.png','Protected default branch', protectedBranch ? 'Enabled' : stale ? 'Unknown' : protection?.detail === 'Disabled' ? 'Disabled' : 'Unknown', protectedBranch ? 'success' : 'neutral')}
        {policyRow('assets/lock.png','Distributed task ownership',data.ledger?.status === 'current' ? 'Observed' : data.ledger?.status === 'stale' ? 'Stale' : data.ledger?.status === 'partial' ? 'Partial' : data.repositoryId ? 'Unknown' : 'Awaiting project',data.ledger?.status === 'current' ? 'success' : 'neutral')}
        {policyRow('assets/merge.png','Quality-gated merging',queue && !stale ? 'Automatic' : data.mode === 'automatic' ? 'Unavailable' : modeLabels[data.mode],queue && !stale ? 'success' : 'neutral')}
      </Stack>
      <Separator/>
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
      {tab === 'settings' && <Stack gap="sm">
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
