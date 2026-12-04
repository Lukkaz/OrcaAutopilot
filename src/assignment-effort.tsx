import { Box, Progress, Row, Stack, Text } from 'orca'
import { parseReportedEffort, validatedEta } from './effort'
import {finishTime, freshForecast} from './forecast-display'
import type {DashboardTask,TurnForecast} from './protocol'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

function effortLabel(issue:string,role:string,estimate:NonNullable<DashboardTask['effort']>) {
  const units=estimate.remainingUnits+' of '+(estimate.completedUnits+estimate.remainingUnits)+' planned units'
  return issue+' estimated '+role.toLowerCase()+' effort remaining, '+units
}

export type BranchEvidence = {
  forecast?:TurnForecast
  unavailable?:'insufficient-history'|'insufficient-tail'
  checklist?:{issue:number;completed:number;total:number;eta?:number}
  state?:'waiting'|'blocked'|'last-known'
}

export function compactEffort(detail:string,task?:DashboardTask,wrapDetail=false,evidence:BranchEvidence={}) {
  const estimate=parseReportedEffort(task?.effort)
  const now=Date.now()
  const role=task && assignmentRoles.get(task.state.replace(/^Paused \/ /,''))
  const fresh=!!role && !!estimate && estimate.observedAt<=now && now-estimate.observedAt<15*60_000
  const measured=fresh ? estimate : undefined
  const checklist=evidence.checklist
  const suspended=evidence.state ?? task?.effortState
  const forecast=suspended ? undefined : freshForecast(evidence.forecast,now)
  const eta=measured && !suspended ? validatedEta(task?.eta,measured,now) : undefined
  const checklistRemaining=checklist && (checklist.completed===0 ? 100 : checklist.completed===checklist.total ? 0 :
    Math.max(1,Math.min(99,Math.round(100*(checklist.total-checklist.completed)/checklist.total))))
  const remaining=measured?.percentRemaining ?? checklistRemaining
  const issueEta=!suspended && !measured && checklist && checklist.completed<checklist.total &&
    typeof checklist.eta==='number' && Number.isSafeInteger(checklist.eta) && checklist.eta>now ? checklist.eta : undefined
  const value=remaining ?? forecast?.percentRemaining
  const label=remaining!==undefined ? remaining+'% remaining' : forecast ? forecast.percentRemaining+'% of turn remaining (est.)' :
    evidence.state==='blocked' ? 'Blocked' : evidence.state==='waiting' ? 'Waiting for input' : task ? 'Awaiting work report' :
    evidence.unavailable==='insufficient-tail' ? 'Longer than comparable turns' :
    evidence.unavailable==='insufficient-history' ? 'Needs 3 comparable turns' : 'No turn estimate reported'
  const progressLabel=measured && role && task ? effortLabel(task.issue,role,measured) :
    checklist ? 'Remaining sub-issues on #'+checklist.issue : 'Estimated time remaining in this agent turn'
  const source=!measured && checklist ? '#'+checklist.issue+' · '+checklist.completed+' of '+checklist.total+' sub-issues closed' : undefined
  const statuses={blocked:'Blocked',waiting:'Waiting for input',paused:'Paused','last-known':'Last reported'}
  const timing=suspended ? (value!==undefined ? statuses[suspended]+' · ETA paused' : undefined) :
    eta ? 'Assignment ETA '+finishTime(eta,now) : issueEta ? 'Issue ETA '+finishTime(issueEta,now)+' · sub-issue pace' :
    forecast && !measured ? 'Turn ETA '+finishTime(forecast.finishAt,now)+' · '+forecast.samples+' prior turns' :
    measured?.remainingUnits===0 ? 'Reported work finished' : measured ? 'ETA needs a recent work rate' : undefined
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text></Box>
      <Box shrink={false}><Text size="xs" muted>{label}</Text></Box>
    </Row>
    {value!==undefined && <Progress label={progressLabel} labelHidden value={value}/>}
    {(source || timing) && <Text size="xs" muted>{[source,timing].filter(Boolean).join(' · ')}</Text>}
  </Stack>
}
