import {
  atom, Badge, Button, Card, Heading, plugin, read, Row, Select, set,
  Spinner, Stack, Text, type PanelContext
} from 'orca'
import type { DashboardAction, DashboardSnapshot, DashboardTask, TaskStage } from './protocol'

const snapshot = atom<DashboardSnapshot | null>(null)
const error = atom('')
const busy = atom(false)
const labels = {
  queue: 'Queue', active: 'Active agents', review: 'Review', ci: 'CI',
  merge: 'Merge', blocked: 'Blocked', complete: 'Complete'
} satisfies Record<TaskStage, string>
const controlLabels = {
  finishOnboarding: 'Finish setup', start: 'Start', pause: 'Pause', emergencyStop: 'Emergency stop'
}

function receive(next: DashboardSnapshot) {
  const current = read(snapshot)
  if (!current || next.revision >= current.revision) set(snapshot, next)
}

async function request(action?: DashboardAction) {
  if (read(busy)) return
  set(busy, true)
  set(error, '')
  try {
    receive(action ? await plugin.request('dashboard.action', action) : await plugin.request('dashboard.get'))
  } catch (cause) {
    set(error, cause instanceof Error ? cause.message : String(cause))
  } finally {
    set(busy, false)
  }
}

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('dashboard.changed', receive))
  void request()
}

function taskCard(task: DashboardTask, pending: boolean) {
  return <Card key={task.id} title={task.title} description={[task.issue, task.state].filter(Boolean).join(' · ')}>
    <Stack gap="xs">
      {task.agent && <Text>Agent · {task.agent}</Text>}
      {task.workspace && <Text>Workspace · {task.workspace}</Text>}
      {task.pr && <Text>Pull request · {task.pr}</Text>}
      <Text>Dependencies · {task.dependencies.join(', ') || 'None'}</Text>
      <Text>Validation · {task.validation}</Text>
      <Text>Retries · {task.retries}</Text>
      {task.activity.map((item, i) => <Text key={i} muted>{item}</Text>)}
      <Row wrap>{task.actions.map(action => <Button key={action} disabled={pending}
        onPress={() => request({ type: 'task', action, taskId: task.id })}>
        {action[0].toUpperCase() + action.slice(1)}
      </Button>)}</Row>
    </Stack>
  </Card>
}

export default function Panel() {
  const data = read(snapshot)
  const pending = read(busy)
  const failure = read(error)
  return <Stack gap="md">
    <Row justify="between"><Heading>Autopilot</Heading>{data && <Badge>{data.status}</Badge>}</Row>
    {failure && <Card title="Request failed"><Text>{failure}</Text></Card>}
    {!data && pending && <Spinner label="Loading dashboard" />}
    <Button variant="ghost" disabled={pending} onPress={() => request()}>Refresh</Button>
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
        options={Array.from(new Set([data.mode, ...data.modes])).map(mode => ({ value: mode, label: mode, disabled: !data.modes.includes(mode) }))}
        onChange={value => { const mode = data.modes.find(item => item === value); if (mode) return request({ type: 'setMode', mode }) }} />
      <Row wrap>{data.controls.map(type => <Button key={type} disabled={pending}
        onPress={() => request({ type })}>{controlLabels[type]}</Button>)}</Row>
      {(Object.keys(labels) as TaskStage[]).map(stage => {
        const tasks = data.tasks.filter(task => task.stage === stage)
        return <Stack key={stage} gap="xs">
          <Row justify="between"><Heading level={2}>{labels[stage]}</Heading><Badge>{tasks.length}</Badge></Row>
          {tasks.map(task => taskCard(task, pending))}
        </Stack>
      })}
      <Card title="Team activity"><Stack gap="xs">{data.activity.length ? data.activity.map((item, i) => <Text key={i}>{item}</Text>) : <Text muted>No activity recorded.</Text>}</Stack></Card>
      <Card title="Audit log"><Stack gap="xs">{data.audit.length ? data.audit.map((item, i) => <Text key={i}>{item}</Text>) : <Text muted>No audit entries.</Text>}</Stack></Card>
    </Stack>}
  </Stack>
}
