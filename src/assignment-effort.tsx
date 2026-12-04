import { Box, Progress, RelativeTime, Row, Stack, Text } from 'orca'
import type { DashboardTask } from './protocol'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

function effortLabel(issue:string,role:string,estimate:NonNullable<DashboardTask['effort']>) {
  const units=estimate.remainingUnits+' of '+(estimate.completedUnits+estimate.remainingUnits)+' planned units'
  return issue+' estimated '+role.toLowerCase()+' effort remaining, '+units
}

export function compactEffort(detail:string,task?:DashboardTask) {
  const estimate=task?.effort
  const now=Date.now()
  const role=task && assignmentRoles.get(task.state)
  const fresh=!!role && !!estimate && estimate.observedAt<=now && now-estimate.observedAt<15*60_000
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate>{detail}</Text></Box>
      <Box shrink={false}><Text size="xs" muted>{fresh ? estimate.percentRemaining+'% remaining' : 'Estimating…'}</Text></Box>
    </Row>
    {fresh && <Progress label={effortLabel(task.issue,role,estimate)} labelHidden value={estimate.percentRemaining}/>}
  </Stack>
}

export function assignmentEffort(task:DashboardTask, coordinatorPaused=false) {
  const state=task.state.replace(/^Paused \/ /,'')
  const role=assignmentRoles.get(state)
  if (!role) return null
  const estimate=task.effort
  const paused=task.state!==state || (coordinatorPaused && task.journal)
  if (!estimate) return <Text muted size="xs">{paused ? 'Paused · No estimate reported' : 'Awaiting agent estimate'}</Text>
  const outdated=Date.now()-estimate.observedAt>=15*60_000
  const label=effortLabel(task.issue,role,estimate)
  return <Box gap="xs">
    <Row justify="between" align="center" gap="sm">
      <Row gap="xs"><Text size="xs" muted>{paused ? 'Paused · Last agent estimate' : outdated ? 'Last agent estimate · Stale' : 'Agent estimate'}</Text>
        <RelativeTime at={estimate.observedAt} format="short"/></Row>
      <Text size="sm" weight="semibold" tone={outdated||paused?'neutral':'success'}>{estimate.percentRemaining+'% remaining'}</Text>
    </Row>
    {!paused && !outdated && <Progress label={label} labelHidden value={estimate.percentRemaining}/>}
  </Box>
}
