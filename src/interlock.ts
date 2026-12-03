export class StopRequested extends Error {
  constructor() { super('Emergency stop requested for this repository.') }
}

export function stopScope(project: string, repository: string) {
  return 'stop.request.v1.' + JSON.stringify([project,repository.toLowerCase()])
}

export class StopInterlock {
  private requested = new Set<string>()
  constructor(private read:(scope:string)=>Promise<unknown>, private write:(scope:string,value:boolean)=>Promise<void>) {}
  request(scope:string) {
    this.requested.add(scope)
    return this.write(scope,true)
  }
  async restore(scope:string) {
    const stored = await this.read(scope)
    if (stored !== null && stored !== undefined && stored !== false) this.requested.add(scope)
    return this.requested.has(scope)
  }
  check(scope:string) {
    if (this.requested.has(scope)) throw new StopRequested()
  }
  async finish(scope:string) {
    await this.write(scope,false)
    this.requested.delete(scope)
  }
}
