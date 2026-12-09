import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import type { NativeSession } from './protocol'

// The worker polls every 30 seconds. A missed poll is tolerable; a long gap is
// not evidence that the last working snapshot and today's done belong together.
const maxGap = 75_000
const retention = 30 * 24 * 60 * 60_000
const maxDuration = 7 * 24 * 60 * 60_000
const sampleLimit = 192
const providerLimit = 48
const minimumSamples = 3
// The earlier history mixed hosts and project kinds without storing provenance.
const historyKey = 'native.turn-durations.v2'
type Sample = {turn: string; provider: string; duration: number; endedAt: number}
type Snapshot = {state: NativeSession['state']; startedAt: number; observedAt: number}
export type NativeObservation = Snapshot & {key: string; provider: string; row: NativeSession}

function hash(parts: (string | number | null)[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function nativeObservation(row: NativeSession, sessionId: string | null | undefined,
  provider: string | null, startedAt: number, observedAt: number): NativeObservation | undefined {
  if (!sessionId || !provider || !Number.isSafeInteger(startedAt) || startedAt <= 0 || startedAt > observedAt) return
  // A terminal can be reused by another session. Never learn from terminal
  // identity alone, and keep workspace paths and session IDs out of storage.
  return {row, startedAt, observedAt, state: row.state, provider: hash([provider]),
    key: hash([row.projectId, row.workspaceId, row.terminalId, sessionId, provider])}
}

function validSample(value: unknown): value is Sample {
  if (!value || typeof value !== 'object') return false
  const {turn, provider, duration, endedAt} = value as Sample
  return Object.keys(value).length === 4 && typeof turn === 'string' && /^[a-f0-9]{64}$/.test(turn) &&
    typeof provider === 'string' && /^[a-f0-9]{64}$/.test(provider) &&
    Number.isSafeInteger(duration) && duration > 0 && duration <= maxDuration &&
    Number.isSafeInteger(endedAt) && endedAt > duration
}

export class NativeTurnHistory {
  private last = new Map<string, Snapshot & {interrupted?: boolean}>()
  private samples: Sample[] = []
  private loaded = false
  private dirty = false

  constructor(private storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>) {}

  private async load() {
    if (this.loaded) return
    const raw = await this.storage.get(historyKey)
    if (Array.isArray(raw) && raw.length <= sampleLimit && raw.every(validSample)) {
      const unique = new Map(raw.map(sample => [sample.turn, sample]))
      this.samples = [...unique.values()]
    }
    this.loaded = true
  }

  // Called once per complete inventory pass, including empty/failed passes.
  // Only completed evidence survives a restart; never connect two lifetimes.
  async observe(rows: NativeObservation[], clock = Date.now) {
    try { await this.load() }
    catch { this.last.clear(); return }
    const now = clock()
    const retained = this.samples.filter(sample => sample.endedAt <= now && now - sample.endedAt < retention)
    this.dirty ||= retained.length !== this.samples.length
    this.samples = retained
    const next: typeof this.last = new Map()
    const working: NativeObservation[] = []
    for (const observation of rows) {
      const {key, provider, state, startedAt, observedAt} = observation
      if (observedAt > now || now - observedAt > maxGap) continue
      const prior = this.last.get(key)
      if (prior && (observedAt < prior.observedAt || startedAt < prior.startedAt ||
          (state !== prior.state && startedAt <= prior.startedAt) ||
          (startedAt !== prior.startedAt && startedAt < prior.observedAt))) {
        next.set(key, {...prior, interrupted: true})
        continue
      }
      next.set(key, {state, startedAt, observedAt})
      if (state === 'working') working.push(observation)
      if (state !== 'done' || !prior || prior.interrupted || prior.state !== 'working' || observedAt - prior.observedAt > maxGap) continue
      // Polling cannot tell which state occupied the time between the final
      // working snapshot and done. Use the confirmed working duration only,
      // and discard intervals whose uncertain endpoint exceeds 25% of it.
      const duration = prior.observedAt - prior.startedAt
      if (duration <= 0 || duration > maxDuration || startedAt - prior.observedAt > duration / 4) continue
      const turn = hash([key, prior.startedAt])
      if (this.samples.some(sample => sample.turn === turn)) continue
      const siblings = this.samples.filter(sample => sample.provider === provider)
      if (siblings.length >= providerLimit) this.samples.splice(this.samples.indexOf(siblings[0]), 1)
      this.samples.push({turn, provider, duration, endedAt: startedAt})
      if (this.samples.length > sampleLimit) this.samples.shift()
      this.dirty = true
    }
    this.last = next
    if (this.dirty) {
      try {
        await this.storage.set(historyKey, this.samples)
        this.dirty = false
      } catch { /* Keep the bounded observations for a retry on the next scan. */ }
    }
    for (const {row, provider, startedAt, observedAt} of working) {
      const emittedAt = clock()
      if (observedAt > emittedAt || emittedAt - observedAt > maxGap) continue
      const elapsed = observedAt - startedAt
      const history = this.samples.filter(s => s.provider === provider && s.endedAt <= observedAt)
      const surviving = history.filter(s => s.duration > elapsed)
        .map(s => s.duration).sort((a, b) => a - b)
      if (surviving.length < minimumSamples) {
        row.forecastUnavailable = history.length < minimumSamples ? 'insufficient-history' : 'insufficient-tail'
        continue
      }
      const middle = Math.floor(surviving.length / 2)
      const duration = Math.round((surviving[middle] + surviving[Math.floor((surviving.length - 1) / 2)]) / 2)
      if (startedAt + duration <= emittedAt) continue
      row.forecast = {percentRemaining: Math.max(1, Math.round(100 * (duration - elapsed) / duration)),
        finishAt: startedAt + duration, observedAt, samples: surviving.length}
      if (surviving.length>=10) row.forecastRange={
        etaLow:startedAt+surviving[Math.ceil(surviving.length*0.2)-1],
        etaHigh:startedAt+surviving[Math.ceil(surviving.length*0.8)-1],
      }
    }
  }
}
