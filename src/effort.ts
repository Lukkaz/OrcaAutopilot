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
