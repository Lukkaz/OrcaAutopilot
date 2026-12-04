import { Box, Progress, Row, Stack, Text } from 'orca'
import { relativeEta } from './forecast-display'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

export type CompletionWindow = {
  issueStartedAt:number
  etaLow:number
  etaHigh:number
  samples:number
  cohort:'green-head'|'similar-intake'
}

export type BranchGoal = {
  window?:CompletionWindow
  timingHint?:string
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

function displayWindow(window:CompletionWindow,now:number) {
  const {issueStartedAt,etaLow,etaHigh,samples,cohort}=window
  if (![issueStartedAt,etaLow,etaHigh,samples].every(Number.isSafeInteger) || samples<3 ||
      (cohort!=='green-head' && cohort!=='similar-intake') || issueStartedAt<=0 || issueStartedAt>=now ||
      etaLow<=issueStartedAt || etaHigh<etaLow || etaHigh<=now || etaHigh-now>7*86400_000) return
  const minutes=(at:number)=>Math.max(0,Math.ceil((at-now)/60_000))
  const low=minutes(etaLow), high=minutes(etaHigh)
  const percent=(at:number)=>Math.max(1,Math.min(99,Math.round(100*(at-now)/(at-issueStartedAt))))
  const first=percent(etaLow), last=percent(etaHigh)
  const duration=(n:number)=>n<120 ? n+' min' : n<2880 ? Math.round(n/60)+' hr' : Math.round(n/1440)+' days'
  const time=low===0 ? 'up to '+duration(high) : low===high || duration(low)===duration(high) ? duration(high) :
    high<120 ? low+'–'+high+' min' : duration(low)+'–'+duration(high)
  return {percentage:first===last ? last+'%' : first+'–'+last+'%',upper:last,timing:'ETA '+time+' left',
    basis:cohort==='green-head' ? 'if this checked commit merges' : 'based on similar issue histories'}
}

export function compactEffort(detail:string, wrapDetail=false, {goal,state}:BranchEvidence={}) {
  const now=Date.now()
  const window=goal?.window && !state && !goal.closed ? displayWindow(goal.window,now) : undefined
  const counts=goal?.checklist
  // Closing every child leaves parent acceptance outstanding until GitHub confirms completion.
  let remaining=state ? undefined : goal?.forecastRemaining
  if (goal?.completedGoal) remaining=0
  else if (counts && !goal?.closed && counts.completed<counts.total) {
    const share=100*(counts.total-counts.completed)/counts.total
    remaining=counts.completed===0 ? 100 : Math.max(1,Math.min(99,Math.round(share)))
  }
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const timing=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed' :
    state ? paused[state]+' · ETA paused' : goal?.eta ? relativeEta(goal.eta,now) : window?.timing ?? goal?.timingHint ?? 'ETA unavailable'
  const useRange=window && remaining===undefined
  const percentage=remaining!==undefined ? remaining+'%' : useRange ? window.percentage : undefined
  const label=goal?.issue && ('#'+goal.issue+' whole issue, '+remaining+'% remaining'+
    (counts && !goal.completedGoal ? ', '+counts.completed+' of '+counts.total+' sub-issues closed' : goal.forecastRemaining!==undefined ? ', estimated calendar time from issue creation to closure, based on '+goal.samples+' completed issues'+
      (goal.range ? ', observed range '+goal.range+' minutes left' : '') : ''))
  return <Stack gap="xs">
    {goal?.stage && <Text size="xs" muted>{goal.stage}</Text>}
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text></Box>
      {percentage && <Box shrink={false}><Text size="xs" muted>{percentage}</Text></Box>}
    </Row>
    {remaining!==undefined && label && <Progress label={label} labelHidden value={remaining}/>}
    {useRange && <Progress label={'Issue #'+goal?.issue+', estimated '+window.percentage+' of total time remaining, '+window.basis+
      '. Bar shows the upper end of the observed range from '+goal?.window?.samples+' completed issues.'} labelHidden value={window.upper}/>}
    {useRange && goal?.window?.cohort==='green-head' && <Text size="xs" muted>Assumes this commit merges</Text>}
    <Text size="xs" muted>{timing}</Text>
  </Stack>
}
