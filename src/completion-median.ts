/**
 * Kaplan–Meier median among comparable items that were still open at the
 * target's current age. An open peer contributes time at risk until its last
 * observation. At a tie, completions occur before peers leave observation.
 */
export function completionMedian(completed:readonly number[], openAges:readonly number[]) {
  if (completed.length<3) return
  const times=new Map<number,{finished:number; open:number}>()
  for (const [observations,field] of [[completed,'finished'],[openAges,'open']] as const) {
    for (const duration of observations) {
      if (!Number.isSafeInteger(duration) || duration<0) return
      const bucket=times.get(duration) ?? {finished:0,open:0}
      bucket[field]++
      times.set(duration,bucket)
    }
  }
  let atRisk=completed.length+openAges.length, survival=1
  for (const time of [...times.keys()].sort((a,b)=>a-b)) {
    const {finished,open}=times.get(time)!
    survival*=1-finished/atRisk
    if (finished && survival<=0.5+Number.EPSILON) return time
    atRisk-=finished+open
  }
}
