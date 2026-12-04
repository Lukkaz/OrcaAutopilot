import { AsyncLocalStorage } from 'node:async_hooks'

// Scheduler and mutation commands never install the passive observation context.
const passive = new AsyncLocalStorage<ObservationBudget>()
export function beforePassiveGitHubCommand() { passive.getStore()?.check() }
class ObservationCooldown extends Error {}
const limited=(error:unknown)=>error instanceof Error && !(error instanceof ObservationCooldown) && /rate limit|HTTP 429/i.test(error.message)

export function passiveGitHubFailure(error:unknown,processError:{stdout?:string;stderr?:string}) {
  const budget=passive.getStore()
  if (!budget || !limited(error)) return
  // Read hints supplied by gh --include without retaining the process error or its arguments.
  const response=processError.stdout?.match(/^HTTP\/[^\n]+\n([\s\S]*?)\r?\n\r?\n/i)?.[1] ?? ''
  const headers=response+'\n'+String(processError.stderr ?? '')
  const retry=Number(/^retry-after:\s*(\d+)\s*$/im.exec(headers)?.[1])
  const reset=Number(/^x-ratelimit-reset:\s*(\d+)\s*$/im.exec(headers)?.[1])
  budget.failed(error,Math.max(Number.isSafeInteger(retry) ? Date.now()+1000*retry : 0,
    Number.isSafeInteger(reset) ? 1000*reset : 0))
}

export class ObservationBudget {
  private retryAt=0
  check() {
    if (Date.now()<this.retryAt) throw new ObservationCooldown('GitHub observation paused after a rate limit.')
  }
  failed(error:unknown,retryAt=0) {
    if (limited(error))
      this.retryAt=Math.max(this.retryAt,retryAt,Date.now()+5*60_000)
  }
  async run<T>(read:()=>Promise<T>) {
    this.check()
    try {
      const value=await passive.run(this,read)
      this.check() // A partial adapter may have caught a rate-limit error.
      return value
    } catch (error) { this.failed(error); throw error }
  }
}

// Replacing the revision detaches an older flight. Its completion updates only its own entry.
export function observationSlot<T>(lifetime:(value:T)=>number) {
  let slot:{revision:string; until:number; pending:boolean; result:Promise<T>}|undefined
  return (revision:string,fresh:boolean,read:()=>Promise<T>)=>{
    if (slot?.revision===revision && (slot.pending || !fresh && slot.until>Date.now())) return slot.result
    const entry={revision,until:0,pending:true,result:Promise.resolve().then(read)}
    slot=entry
    entry.result.then(value=>{
      entry.pending=false
      entry.until=Date.now()+lifetime(value)
    },()=>{
      entry.pending=false
      entry.until=Date.now()+15_000
    })
    return entry.result
  }
}
