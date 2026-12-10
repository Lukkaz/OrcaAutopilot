import { Box, Row, Stack, Text } from 'orca'
import { branchHover } from './branch-hover'
import { estimatedTimeRemaining, etaStatus, freshForecast, relativeEta, roughDuration, turnPercentRemaining } from './forecast-display'
import type {NativeSession, TurnForecast} from './protocol'
import type {GoalForecastRange} from './pull-goal'
import type {PullMergeEstimate} from './pr-merge-forecast'

export const assignmentRoles = new Map([['IMPLEMENTING','Implementation'],['REMEDIATING','Remediation'],['REVIEWING','Review']])

type EtaInterval = {etaLow?:number;etaHigh?:number}

export type BranchGoal = {
  window?:GoalForecastRange
  mergeWindow?:PullMergeEstimate & EtaInterval
  mergeHint?:string
  mergeDependency?:string
  firstPr?:{eta:number;samples:number;startedAt?:number} & EtaInterval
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

function displayedTurn({goal,state,turn}:BranchEvidence,now:number) {
  if (state || goal?.closed || goal?.turnTimingPaused) return
  const targets=[goal?.eta ?? goal?.window?.eta,goal?.mergeWindow?.eta,goal?.firstPr?.eta]
  if (!targets.some(eta=>etaStatus(eta,now)==='current')) return freshForecast(turn,now)
}

type BranchProgress = {remaining:number; basis:'complete'|'checklist'|'milestones'|'issue'|'merge'|'First PR'|'Current turn'}

export function branchProgress(evidence:BranchEvidence={},now:number):BranchProgress|undefined {
  const {goal,state}=evidence
  if (goal?.completedGoal) return {remaining:0,basis:'complete'}
  const counts=goal?.checklist
  // Closing every child leaves parent acceptance outstanding until GitHub confirms completion.
  if (counts && !goal?.closed && counts.completed<counts.total) {
    const share=100*(counts.total-counts.completed)/counts.total
    return {remaining:counts.completed===0 ? 100 : Math.max(1,Math.min(99,Math.round(share))),basis:'checklist'}
  }
  if (goal?.steps?.remaining!==undefined && !goal.closed && state!=='last-known') return {remaining:goal.steps.remaining,basis:'milestones'}
  if (state || goal?.closed || goal?.turnTimingPaused) return
  if (goal?.forecastRemaining!==undefined) return {remaining:goal.forecastRemaining,basis:'issue'}
  const issue=goal?.window
  if (issue) {
    const remaining=estimatedTimeRemaining(issue.issueStartedAt,issue.eta,issue.samples,now)
    if (remaining!==undefined) return {remaining,basis:'issue'}
  }
  const merge=goal?.mergeWindow
  if (merge) {
    const remaining=estimatedTimeRemaining(merge.prOpenedAt,merge.eta,merge.samples,now)
    if (remaining!==undefined) return {remaining,basis:'merge'}
  }
  const first=goal?.firstPr
  if (first) {
    const remaining=estimatedTimeRemaining(first.startedAt,first.eta,first.samples,now)
    if (remaining!==undefined) return {remaining,basis:'First PR'}
  }
  const turn=displayedTurn(evidence,now)
  if (turn) return {remaining:turnPercentRemaining(turn,now),basis:'Current turn'}
}

function rangeText(label:string, interval:EtaInterval|undefined, now:number) {
  const {etaLow,etaHigh}=interval ?? {}
  if (etaLow && etaHigh && Number.isSafeInteger(etaLow) && Number.isSafeInteger(etaHigh) && etaHigh>now && etaHigh>=etaLow)
    return label+' '+roughDuration(Math.max(0,etaLow-now))+'–'+roughDuration(etaHigh-now)+' left'
}

function describeBar(progress:BranchProgress,goal?:BranchGoal) {
  const {remaining,basis}=progress
  const completed=100-remaining
  switch (basis) {
    case 'complete':
      return {value:100,percentage:'100%',label:'#'+goal?.issue+' issue complete'}
    case 'milestones': {
      const merge=goal?.pull && (!goal.issue || goal.mergeSteps)
      const target=merge ? 'PR #'+goal.pull : '#'+goal?.issue+' PR'
      const method=goal?.steps?.basis==='history' ? 'weighted by prior '+(merge ? 'PR merge' : 'issue closure')+' times' :
        'based on completed required steps'
      return {value:completed,percentage:completed+'%',label:target+' milestones, '+completed+'% complete, '+method}
    }
    case 'Current turn':
    case 'First PR':
      return {value:completed,percentage:completed+'%',label:basis+', '+completed+'% of estimated time elapsed'}
    case 'merge':
      return {value:remaining,percentage:remaining+'% left',label:'PR #'+goal?.pull+' time to merge, estimated '+remaining+'% remaining'}
    default: {
      const counts=goal?.checklist
      const samples=goal?.samples ?? goal?.window?.samples
      let label='#'+goal?.issue+' whole issue, '+remaining+'% remaining'
      if (basis==='checklist' && counts) label+=', '+counts.completed+' of '+counts.total+' sub-issues closed'
      else if (samples) label+=', estimated calendar time from issue creation to closure, based on '+samples+' completed issues'
      return {value:remaining,percentage:remaining+'% left',label}
    }
  }
}

export function compactEffort(heading:string|undefined, detail:string, wrapDetail:boolean, evidence:BranchEvidence|undefined, now:number) {
  const {goal,state,turnUnavailable}=evidence ?? {}
  const progress=branchProgress(evidence,now)
  const bar=progress && describeBar(progress,goal)
  const paused={blocked:'Blocked',waiting:'Waiting',paused:'Paused','last-known':'Last reported'}
  const timingPaused=state || goal?.closed || goal?.turnTimingPaused
  const status=goal?.completedGoal ? 'Complete' : goal?.closed ? 'Closed' : state ? paused[state]+' · ETA paused' :
    goal?.issueTimingPaused ? 'Issue estimate paused' : undefined
  const steps=goal?.steps
  const stepText={passed:'passed',waiting:'pending',rework:'needs rework',unknown:'unknown'}
  const gates=steps && [steps.ci && ((steps.requiredCI ? 'Required CI ' : 'Observed CI ')+stepText[steps.ci]+(steps.requiredCI && steps.totalChecks ? ' ('+steps.passedChecks+'/'+steps.totalChecks+')' : '')),
    steps.review && ((steps.requiredReview ? 'Required review ' : 'Observed review ')+stepText[steps.review])].filter(Boolean).join(' · ')
  const estimates=[
    {target:'Issue closure',eta:goal?.eta ?? goal?.window?.eta,interval:goal?.interval,samples:goal?.samples ?? goal?.window?.samples,
      hint:goal?.window?.cohort==='green-head' ? 'If this commit merges' : undefined},
    {target:'PR merge',eta:goal?.mergeWindow?.eta,interval:goal?.mergeWindow,
      samples:goal?.mergeWindow?.samples,hint:'If the PR merges'},
    {target:'First PR',eta:goal?.firstPr?.eta,interval:goal?.firstPr,samples:goal?.firstPr?.samples},
  ]
  const lines:(string|undefined)[]=[status,gates || undefined,!state ? goal?.stage : undefined]
  if (goal?.checklist && progress?.basis!=='checklist')
    lines.push(goal.checklist.completed+' of '+goal.checklist.total+' sub-issues closed')
  const current=new Map<string,string>()
  let expired:string|undefined
  let priorText:string|undefined
  let next:string|undefined
  let mergeHint:string|undefined
  let issueHint:string|undefined
  if (!timingPaused) {
    for (const {target,eta,interval,samples,hint} of estimates) {
      const freshness=etaStatus(eta,now)
      if (eta!==undefined && freshness==='current') {
        const caption=target+' ETA '+relativeEta(eta,now)
        current.set(target,caption)
        lines.push(caption,rangeText('Range',interval,now),
          samples ? 'Based on '+samples+(target==='First PR' ? ' observed branches' : ' comparable completions') : undefined,hint)
      } else if (freshness==='expired' || freshness==='beyond') {
        const caption=target+(freshness==='expired' ? ' estimate expired' : ' estimate beyond 7 days')
        expired ??= caption
        lines.push(caption)
      }
    }
    const prior=goal?.prior
    if (!goal?.issueTimingPaused && prior && etaStatus(prior.eta,now)!=='missing' && !current.has('Issue closure')) {
      const label=goal?.hasPull ? 'Earlier issue closure estimate' : prior.revised ? 'Updated issue closure estimate' :
        prior.basis==='initial' ? 'Issue closure planning default' : 'Issue closure estimate'
      priorText=label+' · '+(etaStatus(prior.eta,now)==='beyond' ? 'beyond 7 days' :
        prior.eta<=now ? 'expired' : roughDuration(prior.eta-now)+' left')
      lines.push(priorText)
    }
    const turn=evidence && displayedTurn(evidence,now)
    if (turn) {
      const caption='Current turn ≈ '+relativeEta(turn.finishAt,now)
      current.set('Current turn',caption)
      lines.push(caption,rangeText('Observed turn range',evidence?.turnRange,now),'Based on '+turn.samples+' comparable turns')
    }
    mergeHint=goal?.mergeHint
    if (!goal?.issueTimingPaused && !current.has('Issue closure')) issueHint=goal?.timingHint
    lines.push(mergeHint,issueHint)
    if (!goal?.issueTimingPaused && !current.size && !priorText && !expired) {
      if (!goal?.issue && !goal?.pull) next='Current turn · Waiting for agent to finish'
      else if (goal.issue && !issueHint && !mergeHint) next='Waiting for issue closure evidence'
      lines.push(next,turnUnavailable==='insufficient-tail' ? 'Few comparable turns lasted this long' :
        turnUnavailable ? 'Limited current-turn history' : undefined)
    }
  }
  const target=progress?.basis==='merge' || progress?.basis==='milestones' && goal?.mergeSteps ? 'PR merge' :
    progress?.basis==='Current turn' || progress?.basis==='First PR' ? progress.basis : 'Issue closure'
  const waiting=!timingPaused && goal?.mergeDependency ? 'Waiting for '+goal.mergeDependency : undefined
  const issueStatus=progress?.basis==='checklist' && current.size>0 ? issueHint : undefined
  const primary=current.get(target) ?? issueStatus ?? current.values().next().value ?? status ?? expired ?? priorText ??
    (waiting ? 'Waiting on base' : mergeHint) ?? issueHint ?? next ?? goal?.stage
  const caption=primary?.replace(/^Current turn (?:· )?/, '')
  const barLabel=bar?.label ?? waiting
  const details=[...new Set(lines.filter((line):line is string=>!!line))]
  return <Stack gap="xs">
    <Row gap="xs" align="center" wrap>
      {heading && <Box grow minWidth={0} maxWidth="100%"><Text size="sm" weight="medium" truncate>{heading}</Text></Box>}
      {(bar || caption) && <Box direction="row" align="center" gap="sm" maxWidth="100%">
        {bar && <Box shrink={false}><Text size="xs" muted>{bar.percentage}</Text></Box>}
        {primary && caption && <Box minWidth={0}>{barLabel ? <Text size="xs" muted>{caption}</Text> :
          branchHover(primary,details,undefined,caption)}</Box>}
      </Box>}
    </Row>
    {barLabel && branchHover(barLabel,details,bar?.value)}
    <Text size="xs" muted truncate={!wrapDetail}>{detail}</Text>
  </Stack>
}
