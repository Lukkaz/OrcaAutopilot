import { Box, Progress, Row, Stack, Text } from 'orca'
import { relativeEta } from './forecast-display'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

export type BranchGoal = {
  issue:number
  completedGoal?:true
  closed?:boolean
  checklist?:{completed:number;total:number}
  eta?:number
}

export type BranchEvidence = {
  goal?:BranchGoal
  state?:'waiting'|'blocked'|'last-known'|'paused'
}

export function compactEffort(detail:string, wrapDetail=false, {goal,state}:BranchEvidence={}) {
  const counts=goal?.checklist
  // Closing every child leaves parent acceptance outstanding until GitHub confirms completion.
  const remaining=goal?.completedGoal ? 0 : counts && !goal?.closed && counts.completed<counts.total ?
    (counts.completed===0 ? 100 : Math.max(1,Math.min(99,Math.round(100*(counts.total-counts.completed)/counts.total)))) : undefined
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const timing=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed · ETA unavailable' :
    state ? paused[state]+' · ETA paused' : relativeEta(goal?.eta,Date.now())
  const label=goal && ('#'+goal.issue+' whole issue, '+remaining+'% remaining'+
    (counts && !goal.completedGoal ? ', '+counts.completed+' of '+counts.total+' sub-issues closed' : ''))
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text></Box>
      {remaining!==undefined && <Box shrink={false}><Text size="xs" muted>{remaining+'%'}</Text></Box>}
    </Row>
    {remaining!==undefined && label && <Progress label={label} labelHidden value={remaining}/>}
    <Text size="xs" muted>{timing}</Text>
  </Stack>
}
