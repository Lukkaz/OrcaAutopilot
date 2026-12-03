import {
  atom, Badge, Button, Card, Code, Heading, Input, Textarea, Link, plugin, read, Row, Select, set,
  Spinner, Stack, Text, type PanelContext
} from 'orca'
import type { IssuePreview, TaskRepository, AutomationMode, DashboardAction, DashboardSnapshot, DashboardTask, TaskStage } from './protocol'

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
async function issueSubmit(repository: TaskRepository) {
  const current = read(draft)
  if (!current?.title.trim() || current.key !== scope(repository) || read(busy)) return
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
    if (read(busy) || read(stopping)) return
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
const labels = {
  queue: 'Queue', active: 'Active agents', review: 'Review', ci: 'CI',
  merge: 'Merge', blocked: 'Blocked', complete: 'Complete'
} satisfies Record<TaskStage, string>
const modeLabels: Record<AutomationMode, string> = { observe: 'Manual', assisted: 'Supervised', automatic: 'Autonomous' }
const controlLabels = {
  finishOnboarding: 'Finish setup', start: 'Start', pause: 'Pause', emergencyStop: 'Emergency stop'
}

function receive(next: DashboardSnapshot) {
  const current = read(snapshot)
  if (!current || next.revision >= current.revision) set(snapshot, next)
}

async function request(action?: DashboardAction | 'tick') {
  const isStop = typeof action === 'object' && action.type === 'emergencyStop'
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
  ctx.subscriptions.push(plugin.on('dashboard.changed', receive))
  void request()
}

function taskCard(task: DashboardTask, pending: boolean, repo?: TaskRepository, canOpenWorkspace?: boolean) {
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
            if (repo && task.head) return request({ type: 'task', action, taskId: task.id, expectedHead: task.head, repository: repo })
          } else return request({ type: 'task', action, taskId: task.id })
        }}>
        {action === 'queue' ? 'Resume' : action[0].toUpperCase() + action.slice(1)}
      </Button>)}</Row>
    </Stack>
  </Card>
}

export default function Panel() {
  const data = read(snapshot)
  const stopPending = read(stopping)
  const pending = read(busy) || stopPending
  const failure = read(error)
  return <Stack gap="md">
    <Row justify="between"><Heading>Autopilot</Heading>{data && <Badge>{data.status}</Badge>}</Row>
    {failure && <Card title="Request failed"><Text>{failure}</Text></Card>}
    {!data && pending && <Spinner label="Loading dashboard" />}
    <Button variant="ghost" disabled={pending} onPress={() => request()}>Refresh</Button>
    {data?.status === 'Running' && <Button disabled={pending} onPress={() => request('tick')}>Sync now</Button>}
    {data && <Stack gap="md">
      {!data.onboarded && <Card title="Set up Autopilot"><Text>Choose a repository, check its permissions, then finish setup.</Text></Card>}
      <Select label="Orca repository" placeholder="Choose a repository" value={data.repositoryId ?? ''}
        disabled={pending || !data.repositories.length}
        options={data.repositories.map(repo => ({ value: repo.id, label: repo.name }))}
        onChange={repositoryId => request({ type: 'selectRepository', repositoryId })} />
      <Card title="Readiness and permissions"><Stack gap="xs">
        {!data.readiness.length && <Text>Readiness has not been reported.</Text>}
        {data.readiness.map((item, i) => <Text key={i}>{item.label} · {item.ready ? 'Ready' : 'Blocked'} · {item.detail}</Text>)}
        {!data.permissions.length && <Text>Permissions have not been reported.</Text>}
        {data.permissions.map((item, i) => <Text key={i}>{item.label} · {item.granted ? 'Granted' : 'Unavailable'} · {item.detail}</Text>)}
      </Stack></Card>
      <Select label="Automation mode" value={data.mode} disabled={pending || !data.modes.length}
        options={(Object.keys(modeLabels) as AutomationMode[]).map(mode => ({ value: mode, label: modeLabels[mode], disabled: !data.modes.includes(mode) }))}
        onChange={value => { const mode = data.modes.find(item => item === value); if (mode) return request({ type: 'setMode', mode }) }} />
      <Select label="Local concurrency limit" value={String(data.maxConcurrency)} disabled={pending || !data.settingsEditable}
        options={Array.from({ length: 30 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))}
        onChange={value => request({ type: 'setConcurrency', maxConcurrency: Number(value) })} />
      <Row wrap>{data.controls.map(type => {
        if (type === 'emergencyStop') {
          const projectId = data.repositoryId
          return projectId && <Button key={type} disabled={stopPending}
            onPress={() => request({ type, projectId })}>{stopPending ? 'Stopping...' : controlLabels[type]}</Button>
        }
        return <Button key={type} disabled={pending} onPress={() => request({ type })}>{controlLabels[type]}</Button>
      })}</Row>
      {data.issueRepository && creationForm(data.issueRepository, pending)}
      {data.issueRepository && intakeForm(data.issueRepository, pending)}
      {(Object.keys(labels) as TaskStage[]).map(stage => {
        const tasks = data.tasks.filter(task => task.stage === stage)
        return <Stack key={stage} gap="xs">
          <Row justify="between"><Heading level={2}>{labels[stage]}</Heading><Badge>{tasks.length}</Badge></Row>
          {tasks.map(task => taskCard(task, pending, data.issueRepository, data.canOpenWorkspace))}
        </Stack>
      })}
      {!!data.omittedTasks && <Text muted>{data.omittedTasks} additional tasks omitted from this view.</Text>}
      {data.resources && <Card title="Local resources"><Stack gap="xs">
        <Text>Assigned agent roles · {data.resources.assigned} · Local concurrency limit · {data.maxConcurrency}</Text>
        <Text>Host memory used · {data.resources.memoryPercent === undefined ? 'Unknown' : data.resources.memoryPercent + '%'}</Text>
        <Text>CLI agents on PATH · {data.resources.cliAgents?.join(', ') || (data.resources.cliAgents ? 'None found' : 'Unknown')}</Text>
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
  </Stack>
}
