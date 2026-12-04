import { Box, Progress, Row, Stack, Text } from 'orca'
import { relativeEta } from './forecast-display'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

export type BranchGoal = {
  issue?:number
  completedGoal?:true
  closed?:boolean
  forecastRemaining?:number
  samples?:number
  range?:string
  stage?:string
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
  let remaining=state ? undefined : goal?.forecastRemaining
  if (goal?.completedGoal) remaining=0
  else if (counts && !goal?.closed && counts.completed<counts.total) {
    const share=100*(counts.total-counts.completed)/counts.total
    remaining=counts.completed===0 ? 100 : Math.max(1,Math.min(99,Math.round(share)))
  }
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const timing=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed · ETA unavailable' :
    state ? paused[state]+' · ETA paused' : relativeEta(goal?.eta,Date.now())
  const label=goal?.issue && ('#'+goal.issue+' whole issue, '+remaining+'% remaining'+
    (counts && !goal.completedGoal ? ', '+counts.completed+' of '+counts.total+' sub-issues closed' : goal.forecastRemaining!==undefined ? ', estimated calendar time from issue creation to closure, based on '+goal.samples+' completed issues'+
      (goal.range ? ', observed range '+goal.range+' minutes left' : '') : ''))
  return <Stack gap="xs">
    {goal?.stage && <Text size="xs" muted>{goal.stage}</Text>}
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text></Box>
      {remaining!==undefined && <Box shrink={false}><Text size="xs" muted>{remaining+'%'}</Text></Box>}
    </Row>
    {remaining!==undefined && label && <Progress label={label} labelHidden value={remaining}/>}
    <Text size="xs" muted>{timing}</Text>
  </Stack>
}
