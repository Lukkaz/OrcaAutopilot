// Keep denominators tied to enrolled PRs, including missed reads and PRs that never merge.
const minute = 60_000

function quantile(values, fraction) {
  if (!values.length) return null
  const sorted = values.toSorted((a,b)=>a-b)
  const index = (sorted.length-1)*fraction
  const lower = Math.floor(index)
  return sorted[lower]+(sorted[Math.ceil(index)]-sorted[lower])*(index-lower)
}

export function mergeBaseline(history, openedAt, observedAt) {
  const age = observedAt-openedAt
  if (age<0) return
  const residuals=[]
  const seen=new Set()
  for (const pull of history) {
    const start=Date.parse(pull.createdAt), end=Date.parse(pull.mergedAt)
    if (seen.has(pull.number) || !Number.isSafeInteger(pull.number) || !Number.isFinite(end) ||
        !Number.isFinite(start) || start>=end || end>observedAt || end-start<=age) continue
    seen.add(pull.number)
    residuals.push(end-start-age)
  }
  if (residuals.length) return {eta:observedAt+Math.round(quantile(residuals,.5)),samples:residuals.length}
}

function errors(rows, arm) {
  const points=rows.filter(r=>Number.isFinite(r[arm]?.eta) && Number.isFinite(r.actual))
  const misses=points.map(r=>Math.abs(r[arm].eta-r.actual)/minute)
  const ranges=points.filter(r=>Number.isFinite(r[arm].low) && Number.isFinite(r[arm].high) && r[arm].low<=r[arm].high)
  return {issued:rows.filter(r=>Number.isFinite(r[arm]?.eta)).length,scored:points.length,p50Minutes:quantile(misses,.5),p80Minutes:quantile(misses,.8),
    withinOneHour:misses.filter(m=>m<=60).length,intervals:ranges.length,
    insideInterval:ranges.filter(r=>r.actual>=r[arm].low && r.actual<=r[arm].high).length,
    medianWidthMinutes:quantile(ranges.map(r=>(r[arm].high-r[arm].low)/minute),.5)}
}

export function firstPrReport(episodes) {
  if (!Array.isArray(episodes)) throw Error('Expected the first-pr.episodes.v1 journal array')
  const groups=new Map()
  const rows=[]
  for (const episode of episodes) {
    const {repo,started,end,issued,outcome,baselineEta}=episode
    if (typeof repo!=='string' || !Number.isSafeInteger(started) ||
        end!==undefined && !['existing','opened','censored','unknown'].includes(end)) throw Error('Invalid first PR episode')
    const row={status:end??'pending'}
    if (end==='opened' && Number.isSafeInteger(outcome?.at) && outcome.at>started) row.actual=outcome.at
    if (issued && Number.isSafeInteger(issued.observedAt) && issued.observedAt>=started &&
        Number.isSafeInteger(issued.eta) && issued.eta>issued.observedAt && end!=='existing' &&
        (row.actual===undefined || issued.observedAt<row.actual)) {
      row.candidate={eta:issued.eta,low:issued.etaLow,high:issued.etaHigh}
      if (Number.isSafeInteger(baselineEta) && baselineEta>issued.observedAt) row.baseline={eta:baselineEta}
    }
    rows.push(row)
    const group=groups.get(repo)??[]
    group.push(row)
    groups.set(repo,group)
  }
  function metrics(items) {
    const counts={pending:0,opened:0,existing:0,censored:0,unknown:0}
    for (const row of items) counts[row.status]++
    const eligible=items.filter(row=>row.status!=='existing')
    const paired=eligible.filter(row=>row.candidate && row.baseline)
    return {observed:items.length,eligible:eligible.length,counts,issued:errors(eligible,'candidate'),
      pairedWithMedian:{candidate:errors(paired,'candidate'),baseline:errors(paired,'baseline')}}
  }
  return {...metrics(rows),byRepository:Object.fromEntries([...groups].map(([repo,items])=>[repo,metrics(items)]))}
}

export function summarize(rows) {
  const counts={}
  for (const r of rows) counts[r.status]=(counts[r.status]??0)+1
  const eligible=rows.filter(r=>r.openAt20===true)
  const issued=eligible.filter(r=>r.onTime && r.targetVerified)
  const arms=['candidate','released','baseline']
  const coverage=Object.fromEntries(arms.map(arm=>[arm,issued.filter(r=>Number.isFinite(r[arm]?.eta)).length]))
  const paired=issued.filter(r=>Number.isFinite(r.candidate?.eta) && Number.isFinite(r.baseline?.eta))
  const vsReleased=issued.filter(r=>Number.isFinite(r.candidate?.eta) && Number.isFinite(r.released?.eta))
  return {enrolled:rows.length,openAt20:eligible.length,onTimeWithVerifiedTarget:issued.length,coverage,counts,
    absoluteErrors:Object.fromEntries(arms.map(arm=>[arm,errors(issued,arm)])),
    pairedWithMedian:{candidate:errors(paired,'candidate'),baseline:errors(paired,'baseline')},
    pairedWithReleased:{candidate:errors(vsReleased,'candidate'),released:errors(vsReleased,'released')},
    shadowComparisons:Object.fromEntries(['sparseShadow','gateShadow','cohortShadow'].map(arm=>{
      const pairs=issued.filter(r=>Number.isFinite(r[arm]?.eta) && Number.isFinite(r.baseline?.eta))
      return [arm,{candidate:errors(issued,arm),pairedCandidate:errors(pairs,arm),pairedMedian:errors(pairs,'baseline')}]
    })),
    newlyCovered:errors(issued.filter(r=>r.releasedAbstained),'candidate')}
}
