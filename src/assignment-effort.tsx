import { Box, Progress, Row, Stack, Text } from 'orca'
import { parseReportedEffort } from './effort'
import type { DashboardTask } from './protocol'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

function effortLabel(issue:string,role:string,estimate:NonNullable<DashboardTask['effort']>) {
  const units=estimate.remainingUnits+' of '+(estimate.completedUnits+estimate.remainingUnits)+' planned units'
  return issue+' estimated '+role.toLowerCase()+' effort remaining, '+units
}

export function compactEffort(detail:string,task?:DashboardTask,wrapDetail=false) {
  const estimate=parseReportedEffort(task?.effort)
  const now=Date.now()
  const role=task && assignmentRoles.get(task.state)
  const fresh=!!role && !!estimate && estimate.observedAt<=now && now-estimate.observedAt<15*60_000
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text></Box>
      <Box shrink={false}><Text size="xs" muted>{fresh ? estimate.percentRemaining+'% remaining' : 'Estimating…'}</Text></Box>
    </Row>
    {fresh && <Progress label={effortLabel(task.issue,role,estimate)} labelHidden value={estimate.percentRemaining}/>}
  </Stack>
}
