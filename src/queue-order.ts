/** Within an eligibility class, prefer the oldest observed creation first.
 * Keep missing dates together so comparisons remain transitive. */
export function comparePullAge(a:{number:number;createdAt?:number},b:{number:number;createdAt?:number}) {
  const time=(value:number|undefined)=>value!==undefined && Number.isFinite(value) ? value : Infinity
  return time(a.createdAt)-time(b.createdAt) || a.number-b.number
}
