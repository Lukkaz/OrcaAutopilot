/** UTC instants supplied by GitHub and the local journal. */
export function sourceTime(value:unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return
  const time = Date.parse(value)
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0,19)===value.slice(0,19)) return time
}

export function latestTime(...values:(number | undefined)[]):number | undefined {
  const valid = values.filter((value):value is number=>typeof value==='number' && Number.isSafeInteger(value) && Math.abs(value)<=8640000000000000)
  return valid.length ? Math.max(...valid) : undefined
}
