import {assert, test} from 'orca/testing'
import {advanceEffort, forecastEffort, parseEffortEstimate, parseEffortReport, parseReportedEffort, type EffortHistory} from './effort'

const assignment = 'ef4ec838-d1d9-43cd-9173-43c10c9323fe'
const report = {version:1, assignment, completedUnits:3, remainingUnits:1}
const observedAt = 12345

test('relative-unit forecasts bound their samples and expire on time, turn changes, gaps or completion',()=>{
  let history:EffortHistory|undefined
  function advance(at:number, completed:number, activeSince=observedAt) {
    const estimate=parseEffortReport({...report,completedUnits:completed,remainingUnits:40-completed},assignment,at)!
    history=advanceEffort(history,estimate,activeSince,at)
    return estimate
  }
  for (let i=0;i<=20;i++) advance(observedAt+i*3000,i)
  const at=observedAt+60_000
  const e=advance(at,20)
  assert.ok(history!.samples.length<=8)
  assert.equal(forecastEffort(history,e,at),at+60_000)
  assert.equal(forecastEffort(history,e,at+60_000),undefined)
  const gap=advance(at+6*60_000,21)
  assert.equal(forecastEffort(history,gap,gap.observedAt),undefined)
  const slower=advance(gap.observedAt+60_000,22)
  assert.equal(forecastEffort(history,slower,slower.observedAt),slower.observedAt+18*60_000)
  assert.equal(forecastEffort(history,slower,slower.observedAt+5*60_000),undefined)
  const turn=advance(slower.observedAt+60_000,23,slower.observedAt+1)
  assert.equal(forecastEffort(history,turn,turn.observedAt),undefined)
})

test('effort uses the current scoped workload and reserves endpoints for real zeros', () => {
  function remaining(completedUnits:number, remainingUnits:number) {
    return parseEffortReport({...report,completedUnits,remainingUnits},assignment,observedAt)?.percentRemaining
  }
  assert.equal(remaining(3,1),25)
  assert.equal(remaining(3,3),50) // Additional work was discovered.
  assert.equal(remaining(0,1),100)
  assert.equal(remaining(1,1000000),99)
  assert.equal(remaining(1000000,1),1)
  assert.equal(remaining(1,0),0)
  assert.equal(remaining(0,0),undefined)
})

test('estimate validation rejects wrong nonces, unbounded units, unsupported content and conflicting percentages', () => {
  for (const raw of [null, [], {...report,version:2}, {...report,notes:'free text'}, {...report,assignment:'other'},
    {...report,remainingUnits:'3'}, {...report,completedUnits:-1}, {...report,completedUnits:1.5},
    {...report,remainingUnits:NaN}, {...report,remainingUnits:1000001}]) {
    assert.equal(parseEffortReport(raw,assignment,observedAt),undefined)
  }
  const estimate = parseEffortReport(report,assignment,observedAt)!
  assert.deepEqual(parseEffortEstimate(estimate,assignment),estimate)
  assert.equal(parseEffortEstimate(estimate,'4b4e6691-003e-4eb8-b778-b448c5f88894'),undefined)
  const {assignment: nonce, ...publicEstimate} = estimate
  assert.equal(nonce,assignment)
  assert.deepEqual(parseReportedEffort(publicEstimate),publicEstimate)
  for (const invalid of [estimate, {...publicEstimate,percentRemaining:0}, {...publicEstimate,observedAt:0}])
    assert.equal(parseReportedEffort(invalid),undefined)
})
