import { Box, Progress, Row, Stack, Text } from 'orca'
import { etaStatus, freshForecast, relativeEta, roughDuration } from './forecast-display'
import type {NativeSession, TurnForecast} from './protocol'
import type {GoalForecastRange} from './pull-goal'
import type {PullMergeEstimate} from './pr-merge-forecast'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

type EtaInterval = {etaLow?:number;etaHigh?:number}

export type BranchGoal = {
  window?:GoalForecastRange
  mergeWindow?:PullMergeEstimate & EtaInterval
  mergeHint?:string
  firstPr?:{eta:number;samples:number} & EtaInterval
  pull?:number
  mergeSteps?:boolean
  steps?:import('./pr-milestones').Steps
  stage?:string
  prior?:import('./pre-pr-estimate').PrePrDisplay
  interval?:EtaInterval
  timingHint?:string
  issue?:number
  completedGoal?:true
  closed?:boolean
  forecastRemaining?:number
  samples?:number
  hasPull?:boolean
  checklist?:{completed:number;total:number}
  eta?:number
  issueTimingPaused?:boolean
  turnTimingPaused?:boolean
}

export type BranchEvidence = {
  goal?:BranchGoal
  state?:'waiting'|'blocked'|'last-known'|'paused'
  turn?:TurnForecast
  turnRange?:NativeSession['forecastRange']
  turnUnavailable?:NativeSession['forecastUnavailable']
}

export function branchProgress({goal,state}:BranchEvidence={},now:number) {
  const model=goal?.issue ? goal.window : goal?.pull ? goal.mergeWindow : undefined
  let modeledRemaining:number|undefined
  if (model && !state && !goal?.closed) {
    const start='issueStartedAt' in model ? model.issueStartedAt : model.prOpenedAt
    const {eta,samples}=model
    if ([start,eta,samples].every(Number.isSafeInteger) && samples>=3 &&
        start>0 && start<=now && eta>now && eta-now<=7*86400_000) {
      modeledRemaining=Math.max(1,Math.min(100,Math.round(100*(eta-now)/(eta-start))))
    }
  }
  const counts=goal?.checklist
  // Closing every child leaves parent acceptance outstanding until GitHub confirms completion.
  let remaining=goal?.steps && state!=='last-known' ? goal.steps.remaining :
    state ? undefined : goal?.forecastRemaining ?? modeledRemaining
  if (goal?.completedGoal) remaining=0
  else if (counts && !goal?.closed && counts.completed<counts.total) {
    const share=100*(counts.total-counts.completed)/counts.total
    remaining=counts.completed===0 ? 100 : Math.max(1,Math.min(99,Math.round(share)))
  }
  return {remaining}
}

function timingText(message:string) {
  return <Text size="xs" muted>{message}</Text>
}

function rangeText(label:string, interval:EtaInterval|undefined, now:number) {
  const {etaLow,etaHigh}=interval ?? {}
  if (etaLow && etaHigh && Number.isSafeInteger(etaLow) && Number.isSafeInteger(etaHigh) && etaHigh>now && etaHigh>=etaLow)
    return timingText(label+' '+roughDuration(Math.max(0,etaLow-now))+'–'+roughDuration(etaHigh-now)+' left')
}

export function compactEffort(heading:string|undefined, detail:string, wrapDetail:boolean, evidence:BranchEvidence|undefined, now:number) {
  const {goal,state,turn,turnUnavailable}=evidence ?? {}
  const {remaining}=branchProgress(evidence,now)
  const counts=goal?.checklist
  const prMerge=!!goal?.pull && (!goal.issue || goal.mergeSteps)
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const prior=goal?.prior
  const issueEta=goal?.eta ?? goal?.window?.eta
  const estimates=[
    {target:'Issue closure',eta:issueEta,interval:goal?.interval,samples:goal?.samples ?? goal?.window?.samples,
      hint:goal?.window?.cohort==='green-head' ? 'If this commit merges' : undefined},
    {target:'PR merge',eta:goal?.mergeWindow?.eta,interval:goal?.mergeWindow,
      samples:goal?.mergeWindow?.samples,hint:'If the PR merges'},
    {target:'First PR',eta:goal?.firstPr?.eta,interval:goal?.firstPr,samples:goal?.firstPr?.samples},
  ]
  const timingPaused=state || goal?.closed || goal?.turnTimingPaused
  const current=timingPaused ? [] : estimates.flatMap(estimate=>
    estimate.eta!==undefined && etaStatus(estimate.eta,now)==='current' ? [{...estimate,eta:estimate.eta}] : [])
  const approximate=!timingPaused && current.length===0 ? freshForecast(turn,now) : undefined
  const priorLabel=goal?.hasPull ? 'Earlier issue closure estimate' : prior?.revised ? 'Updated issue closure estimate' :
    prior?.basis==='initial' ? 'Issue closure planning default' : 'Issue closure estimate'
  const hasIssueEta=current.some(({target})=>target==='Issue closure')
  const showPrior=!timingPaused && !goal?.issueTimingPaused && prior &&
    etaStatus(prior.eta,now)!=='missing' && !hasIssueEta
  const older=timingPaused ? [] : estimates.filter(({eta})=>['expired','beyond'].includes(etaStatus(eta,now)))
  const timingLabel=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed' : state ? paused[state]+' · ETA paused' :
    goal?.issueTimingPaused ? 'Issue estimate paused' : undefined
  const showNext=!timingPaused && !goal?.issueTimingPaused && !current.length && !older.length && !showPrior
  const samples=goal?.samples ?? goal?.window?.samples
  let label='#'+goal?.issue+' whole issue, '+remaining+'% remaining'
  if (prMerge) label='PR #'+goal?.pull+' time to merge, estimated '+remaining+'% remaining'
  else if (counts && !goal?.completedGoal) label+=', '+counts.completed+' of '+counts.total+' sub-issues closed'
  else if (goal?.steps) label+=', PR milestones through issue closure'
  else if (samples) label+=', estimated calendar time from issue creation to closure, based on '+samples+' completed issues'
  const steps=goal?.steps
  const stepText={passed:'passed',waiting:'pending',rework:'needs rework',unknown:'unknown'}
  const gates=steps && [steps.ci && ((steps.requiredCI ? 'Required CI ' : 'Observed CI ')+stepText[steps.ci]+(steps.requiredCI && steps.totalChecks ? ' ('+steps.passedChecks+'/'+steps.totalChecks+')' : '')),
    steps.review && ((steps.requiredReview ? 'Required review ' : 'Observed review ')+stepText[steps.review])].filter(Boolean).join(' · ')
  const milestoneBar=steps?.remaining!==undefined && !counts && !goal?.closed && state!=='last-known'
  const completionBar=milestoneBar || !!goal?.completedGoal
  const value=completionBar && remaining!==undefined ? 100-remaining : remaining
  if (milestoneBar) label=(prMerge ? 'PR #'+goal?.pull : '#'+goal?.issue+' PR')+' milestones, '+value+'% complete, '+(
    steps.basis==='history' ? 'weighted by prior '+(prMerge ? 'PR merge' : 'issue closure')+' times' : 'based on completed required steps')
  if (goal?.completedGoal) label='#'+goal.issue+' issue complete'
  return <Stack gap="xs">
    {(heading || remaining!==undefined) && <Row gap="xs" align="center" justify={heading ? 'between' : 'end'}>
      {heading && <Box grow minWidth={0}><Text size="sm" weight="medium" truncate>{heading}</Text></Box>}
      {remaining!==undefined && <Box shrink={false}><Text size="xs" muted>{value+(completionBar ? '% complete' : '%')}</Text></Box>}
    </Row>}
    {remaining!==undefined && <Progress label={label} labelHidden value={value}/>}
    <Row gap="sm" align="start" justify="between">
      <Box grow minWidth={0}><Stack gap="xs"><Text size="xs" muted truncate={!wrapDetail}>{detail}</Text>{(gates || !state && goal?.stage) && <Text size="xs" muted>{gates || goal?.stage}</Text>}</Stack></Box>
      <Box align="end" shrink={false} maxWidth="60%">
        {timingLabel && timingText(timingLabel)}
        {current.map(({target,eta,interval,samples,hint})=><Stack key={target} gap="xs">
          {timingText(target+' ETA '+relativeEta(eta,now))}
          {rangeText('Range',interval,now)}
          {samples && timingText('Based on '+samples+(target==='First PR' ? ' observed branches' : ' comparable completions'))}
          {hint && timingText(hint)}
        </Stack>)}
        {older.map(({target,eta})=><Text key={target} size="xs" muted>{target+' '+(etaStatus(eta,now)==='expired' ? 'estimate expired' : 'estimate beyond 7 days')}</Text>)}
        {showPrior && timingText(priorLabel+' · '+(etaStatus(prior.eta,now)==='beyond' ? 'beyond 7 days' :
          prior.eta<=now ? 'expired' : roughDuration(prior.eta-now)+' left'))}
        {approximate && timingText('Current turn ≈ '+relativeEta(approximate.finishAt,now))}
        {approximate && rangeText('Observed turn range',evidence?.turnRange,now)}
        {approximate && timingText('Based on '+approximate.samples+' comparable turns')}
        {!timingPaused && goal?.mergeHint && timingText(goal.mergeHint)}
        {!timingPaused && !goal?.issueTimingPaused && goal?.timingHint && !hasIssueEta && timingText(goal.timingHint)}
        {showNext && !approximate && !goal?.issue && !goal?.pull && timingText('Current turn · Waiting for agent to finish')}
        {showNext && !approximate && goal?.issue && !goal?.timingHint && !goal?.mergeHint && timingText('Waiting for issue closure evidence')}
        {showNext && !approximate && turnUnavailable && timingText(turnUnavailable==='insufficient-tail' ?
          'Few comparable turns lasted this long' : 'Limited current-turn history')}
      </Box>
    </Row>
  </Stack>
}
