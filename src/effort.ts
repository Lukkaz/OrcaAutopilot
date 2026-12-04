import type { PipelineTask } from './pipeline'

/** Agent-reported, relative effort for one implementation, remediation or review assignment. */
export interface EffortEstimate {
  assignment: string
  completedUnits: number
  remainingUnits: number
  percentRemaining: number
  observedAt: number
}

const assignmentId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

function record(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
}

function units(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
}

type ReportedEffort = Omit<EffortEstimate, 'assignment'>
export type EffortState = 'last-known' | 'paused'

export const effortFreshMs = 15 * 60_000
const stallMs = 5 * 60_000
const minIntervalMs = 30_000
const maxForecastMs = 24 * 60 * 60_000
const maxSamples = 8

/** Private, bounded history within one uninterrupted working turn and one workload. */
export interface EffortHistory {
  assignment: string
  activeSince: number
  total: number
  samples: {at:number; completed:number}[]
}

function validHistory(history:EffortHistory | undefined, estimate:EffortEstimate): history is EffortHistory {
  return !!history && history.assignment===estimate.assignment &&
    history.total===estimate.completedUnits+estimate.remainingUnits &&
    Number.isSafeInteger(history.activeSince) && history.activeSince>0 &&
    Array.isArray(history.samples) && history.samples.length>0 && history.samples.length<=maxSamples &&
    history.samples.every((s,i,samples)=>s && Number.isSafeInteger(s.at) && s.at>=history.activeSince &&
      units(s.completed) && s.completed<=history.total &&
      (i===0 || (s.at>samples[i-1].at && s.at-samples[i-1].at<=stallMs && s.completed>samples[i-1].completed)))
}

export function advanceEffort(history:EffortHistory | undefined, estimate:EffortEstimate, activeSince:number, now:number):EffortHistory|undefined {
  const {observedAt:at,completedUnits:completed}=estimate
  if (!Number.isSafeInteger(activeSince) || activeSince<=0 || at<activeSince || at>now || now-at>=stallMs) return
  const baseline={assignment:estimate.assignment,activeSince,total:completed+estimate.remainingUnits,samples:[{at,completed}]}
  if (!validHistory(history,estimate) || history.activeSince!==activeSince) return baseline
  const last=history.samples.at(-1)!
  if (at===last.at && completed===last.completed) return history // Same file read twice.
  if (at<=last.at || completed<=last.completed || at-last.at>stallMs) return baseline
  const samples=history.samples.filter(s=>at-s.at<=effortFreshMs)
  // Coalesce rapid writes between anchors so a burst cannot crowd out the measured interval.
  if (samples.length>=2 && last.at-samples[samples.length-2].at<minIntervalMs &&
      at-samples[samples.length-2].at<=stallMs) samples.pop()
  if (samples.length===maxSamples) samples.shift()
  return {...history,samples:[...samples,{at,completed}]}
}

export function validatedEta(eta:unknown, effort:ReportedEffort, now:number):number|undefined {
  if (effort.remainingUnits>0 && effort.completedUnits>0 && effort.observedAt<=now && now-effort.observedAt<stallMs &&
      typeof eta==='number' && Number.isSafeInteger(eta) && eta>now && eta-effort.observedAt<=maxForecastMs) return eta
}

export function forecastEffort(history:EffortHistory | undefined, estimate:EffortEstimate, now:number):number|undefined {
  if (!validHistory(history,estimate)) return
  const samples=history.samples, last=samples.at(-1)!
  if (last.at!==estimate.observedAt || last.completed!==estimate.completedUnits) return
  // Median time per unit across advancing pairs reduces sensitivity to a single burst.
  const times:number[]=[]
  for (const [i,s] of samples.entries()) {
    for (const later of samples.slice(i+1)) {
      const elapsed=later.at-s.at
      if (elapsed>=minIntervalMs) times.push(elapsed/(later.completed-s.completed))
    }
  }
  if (!times.length) return
  times.sort((a,b)=>a-b)
  const middle=Math.floor(times.length/2)
  const perUnit=(times[middle]+times[Math.floor((times.length-1)/2)])/2
  return validatedEta(last.at+Math.round(perUnit*estimate.remainingUnits),estimate,now)
}

function measure(raw: Record<string, unknown>, observedAt: unknown): ReportedEffort | undefined {
  const {completedUnits, remainingUnits} = raw
  if (!units(completedUnits) || !units(remainingUnits) || completedUnits + remainingUnits === 0 ||
      typeof observedAt !== 'number' || !Number.isSafeInteger(observedAt) || observedAt <= 0) return

  let percentRemaining = Math.round(100 * remainingUnits / (completedUnits + remainingUnits))
  // Reserve the endpoints for exactly zero remaining or completed effort.
  if (remainingUnits && completedUnits) percentRemaining = Math.max(1, Math.min(99, percentRemaining))
  return {completedUnits, remainingUnits, percentRemaining, observedAt}
}

/** Parses the small private file written by the agent. Its observation time comes from the filesystem. */
export function parseEffortReport(raw: unknown, assignment: string, observedAt: number): EffortEstimate | undefined {
  if (!record(raw) || raw.version !== 1 || Object.keys(raw).length !== 4 ||
      !assignmentId.test(assignment) || raw.assignment !== assignment) return
  const estimate = measure(raw, observedAt)
  if (estimate) return {...estimate, assignment}
}

/** Public observations intentionally omit the private completion receipt nonce. */
export function parseReportedEffort(raw: unknown): ReportedEffort | undefined {
  if (!record(raw) || Object.keys(raw).length !== 4) return
  const estimate = measure(raw, raw.observedAt)
  return estimate && raw.percentRemaining === estimate.percentRemaining ? estimate : undefined
}

/** Validates a previously observed estimate before displaying it or accepting it from a peer. */
export function parseEffortEstimate(raw: unknown, expectedAssignment?: string): EffortEstimate | undefined {
  if (!record(raw)) return
  const {assignment, ...measurement} = raw
  if (typeof assignment !== 'string' || !assignmentId.test(assignment) ||
      (expectedAssignment !== undefined && assignment !== expectedAssignment)) return
  const estimate = parseReportedEffort(measurement)
  if (estimate) return {...estimate, assignment}
}

/** Authenticate a stored reading again before carrying it across an interruption. */
export function currentEffort(t:PipelineTask, now:number):EffortEstimate|undefined {
  const a=t.assignment
  if (!a?.startedAt || !Number.isSafeInteger(a.startedAt) || !Number.isSafeInteger(a.deadline) ||
      !/^[a-f0-9]{40}$/.test(a.startHead) || now>=a.deadline || t.pending || t.retryWait) return
  const review=t.reviewWorkspaces?.at(-1)
  const author=t.phase==='working' && a.role==='author' && t.workspace===a.workspace &&
    (t.head ?? t.authoredHead ?? a.startHead)===a.startHead
  const reviewer=t.phase==='reviewing' && a.role==='reviewer' && t.head===a.startHead &&
    a.workspace!==t.workspace && review?.head===t.head && review?.workspace===a.workspace && !!t.reviewer && review.terminal===t.reviewer
  if (!author && !reviewer) return
  const estimate=parseEffortEstimate(t.effort,a.id)
  if (estimate && estimate.observedAt>=a.startedAt-1000 && estimate.observedAt<=now && now-estimate.observedAt<effortFreshMs) return estimate
}

export function reportedProgress(source:{effort?:unknown; eta?:unknown; effortState?:unknown}, now:number):
    {effort?:ReportedEffort; eta?:number; effortState?:EffortState} {
  const effort=parseReportedEffort(source.effort)
  if (!effort || effort.observedAt>now || now-effort.observedAt>=effortFreshMs) return {}
  const {effortState}=source
  if (effortState==='last-known' || effortState==='paused') return {effort,effortState}
  if (effortState!==undefined) return {}
  const eta=validatedEta(source.eta,effort,now)
  return eta===undefined ? {effort} : {effort,eta}
}
