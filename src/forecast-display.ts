import type {TurnForecast} from './protocol'

export const branchFreshFor = 12 * 60_000

export function validTurnForecast(value:unknown):value is TurnForecast {
  if (!value || typeof value!=='object') return false
  const f=value as TurnForecast
  return Object.keys(value).length===4 && Number.isSafeInteger(f.percentRemaining) &&
    f.percentRemaining>=1 && f.percentRemaining<=100 && Number.isSafeInteger(f.samples) &&
    f.samples>=3 && f.samples<=1000 && Number.isSafeInteger(f.observedAt) && f.observedAt>0 &&
    Number.isSafeInteger(f.finishAt) && f.finishAt>f.observedAt && f.finishAt-f.observedAt<=7*86400_000
}

export function freshForecast(value:unknown,now:number) {
  return validTurnForecast(value) && value.observedAt<=now && now-value.observedAt<branchFreshFor &&
    now<value.finishAt ? value : undefined
}

export function etaStatus(at:number|undefined,now:number) {
  if (at===undefined || !Number.isSafeInteger(at) || at<=0) return 'missing'
  if (at<=now) return 'expired'
  if (at-now>7*86400_000) return 'beyond'
  return 'current'
}

export function estimatedTimeRemaining(start:number|undefined,eta:number,samples:number,now:number) {
  if (start===undefined || !Number.isSafeInteger(start) || start<=0 || start>now ||
      !Number.isSafeInteger(samples) || samples<3 || etaStatus(eta,now)!=='current') return
  return Math.max(1,Math.min(100,Math.round(100*(eta-now)/(eta-start))))
}

// The peer protocol supplies the share remaining at observation. Preserve that
// anchor as time passes between observations without exposing the turn start.
export function turnPercentRemaining(forecast:TurnForecast,now:number) {
  return Math.max(1,Math.min(100,Math.round(forecast.percentRemaining*(forecast.finishAt-now)/(forecast.finishAt-forecast.observedAt))))
}

export function relativeEta(at:number,now:number) {
  return durationMinutes(Math.ceil((at-now)/60_000))+' left'
}

function durationMinutes(minutes:number) {
  if (minutes<60) return minutes+' min'
  const remainder=minutes%60
  return Math.floor(minutes/60)+' hr'+(remainder ? ' '+remainder+(remainder===1?' minute':' minutes') : '')
}

export function roughDuration(ms:number) {
  const minutes=Math.round(Math.abs(ms)/60_000)
  if (!minutes) return 'under 1 min'
  return durationMinutes(minutes)
}
