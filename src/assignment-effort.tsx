import { Box, Progress, Row, Stack, Text } from 'orca'
import { relativeEta, roughDuration } from './forecast-display'
import type {GoalForecastRange} from './pull-goal'
import type {PullMergeEstimate} from './pr-merge-forecast'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

export type BranchGoal = {
  window?:GoalForecastRange
  mergeWindow?:PullMergeEstimate
  pull?:number
  steps?:import('./pr-milestones').Steps
  stage?:string
  prior?:import('./pre-pr-estimate').PrePrDisplay
  interval?:{etaLow?:number;etaHigh?:number}
  timingHint?:string
  issue?:number
  completedGoal?:true
  closed?:boolean
  forecastRemaining?:number
  samples?:number
  hasPull?:boolean
  checklist?:{completed:number;total:number}
  eta?:number
}

export type BranchEvidence = {
  goal?:BranchGoal
  state?:'waiting'|'blocked'|'last-known'|'paused'
}

export function branchProgress({goal,state}:BranchEvidence={},now:number) {
  const model=goal?.issue ? goal.window : goal?.pull ? goal.mergeWindow : undefined
  let modeledRemaining:number|undefined, modeledEta:number|undefined
  if (model && !state && !goal?.closed) {
    const start='issueStartedAt' in model ? model.issueStartedAt : model.prOpenedAt
    const {eta,samples}=model
    if ([start,eta,samples].every(Number.isSafeInteger) && samples>=3 &&
        start>0 && start<=now && eta>now && eta-now<=7*86400_000) {
      modeledEta=eta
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
  return {remaining,modeledEta}
}

function timingText(message:string) {
  if (message.length<=24) return <Text size="xs" muted>{message}</Text>
  // SDK Text aligns wrapped lines to the start. Wrap phrases in the row, keeping each duration unit together.
  const phrases=message.includes(' hr ') ? message.split(/(?<= hr )/) : message.match(/(?:\S+\s*){1,2}/g) ?? [message]
  return <Row gap="xs" wrap justify="end">
    {phrases.map((phrase,index)=><Text key={index} size="xs" muted>{phrase}</Text>)}
  </Row>
}

export function compactEffort(heading:string|undefined, detail:string, wrapDetail:boolean, evidence:BranchEvidence|undefined, now:number) {
  const {goal,state}=evidence ?? {}
  const {remaining,modeledEta}=branchProgress(evidence,now)
  const counts=goal?.checklist
  const prMerge=!!goal?.pull && !goal.issue
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const directEta=relativeEta(goal?.eta,now)
  const timing=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed' :
    state ? paused[state]+' · ETA paused' : directEta!=='ETA unavailable' ? directEta :
    modeledEta ? (prMerge ? 'PR merge ' : '')+relativeEta(modeledEta,now) : 'ETA unavailable'
  const prior=goal?.prior
  const carried=timing==='ETA unavailable' && prior && (!goal?.hasPull || prior.eta>now)
  const priorLabel=goal?.hasPull ? 'Earlier issue estimate' : prior?.revised ? 'Updated issue estimate' :
    prior?.basis==='initial' ? 'Planning default' : 'Issue estimate'
  const timingLabel=carried ? priorLabel+' · '+roughDuration(prior.eta-now)+(prior.eta>now ? ' left' : ' overdue') : timing
  const interval=goal?.interval
  const historical=!state && (modeledEta || directEta!=='ETA unavailable') && interval?.etaLow && interval.etaHigh &&
    interval.etaLow>now && interval.etaHigh>=interval.etaLow ?
    'Prior finishes: '+roughDuration(interval.etaLow-now)+'–'+roughDuration(interval.etaHigh-now)+' left' : undefined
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
  if (milestoneBar) label='#'+goal?.issue+' PR milestones, '+value+'% complete, '+(
    steps.basis==='history' ? 'weighted by prior issue closure times' : 'based on completed required steps')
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
        {timingText(timingLabel)}
        {historical && timingText(historical)}
        {!carried && timing==='ETA unavailable' && goal?.timingHint && timingText(goal.timingHint)}
        {modeledEta && goal?.window?.cohort==='green-head' && <Text size="xs" muted>If this commit merges</Text>}
      </Box>
    </Row>
  </Stack>
}
