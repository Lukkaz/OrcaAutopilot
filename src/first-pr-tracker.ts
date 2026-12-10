import type { ProjectInventory } from './protocol.ts'
import { firstPrInventory } from './project-inventory.ts'
import {
  activeLimit, applyFirstPrObservation, firstPrForecast, horizon, journalLimit, minute, readFirstPrEpisodes,
  type FirstPrEpisode, type FirstPrForecast, type FirstPrProjection, type RefGeneration
} from './first-pr-episodes.ts'
import { firstPrCheckout, headLimit, readFirstPrHeads } from './first-pr-source.ts'

const retention=90*24*60*minute
const key='first-pr.episodes.v1'
type Storage={get:(key:string)=>Promise<unknown>; save:(key:string, rows:FirstPrEpisode[])=>Promise<void>}
type Checkout=NonNullable<Awaited<ReturnType<typeof firstPrCheckout>>>
type Working={repo:string; branch:string; ref:RefGeneration; at:number; projects:Set<string>}

const sameGeneration=(a:RefGeneration,b:RefGeneration)=>a.root===b.root && a.token===b.token
const branchKey=({repo,branch}:{repo:string;branch:string})=>JSON.stringify([repo,branch])
const generationKey=(r:FirstPrEpisode)=>JSON.stringify([r.repo,r.branch,r.ref.root,r.ref.token,r.started])
const finishWithoutOpening=(r:FirstPrEpisode)=>{r.end=r.confirmed===undefined ? 'unknown' : 'censored'; delete r.latest}

async function bounded<T,U>(items:readonly T[], operation:(item:T)=>Promise<U>) {
  const results:U[]=[]
  for (let i=0;i<items.length;i+=4) results.push(...await Promise.all(items.slice(i,i+4).map(operation)))
  return results
}

export class FirstPrTracker {
  private running?:Promise<void>
  private pending?:ProjectInventory
  private latestScan?:ProjectInventory
  private localReady?:Promise<void>
  private attempts=new Map<string,number>()
  private finalMisses=new Map<string,number>()
  private projected:{repo:string; repositoryId:string; viewerId:string; projects:Set<string>; forecast:FirstPrForecast & {startedAt:number}}[]=[]
  private bases=new Map<string,string>()
  private projectOffset=0
  private workspaceOffset=0

  constructor(private storage:Storage, private lookup=readFirstPrHeads, private checkout=firstPrCheckout,
    private clock=Date.now) {}

  observe(inventory:ProjectInventory) {
    if (inventory===this.latestScan) return this.running
    this.latestScan=inventory
    this.pending=inventory
    this.projected=[]
    this.localReady=undefined
    this.running ??=this.drain()
    return this.running
  }

  private async drain() {
    while (this.pending) {
      const inventory=this.pending
      this.pending=undefined
      let ready!:()=>void
      this.localReady=new Promise<void>(resolve=>{ready=resolve})
      try { await this.scan(inventory,ready) }
      catch { if (inventory===this.latestScan) this.projected=[] }
      finally { ready() }
    }
    this.running=undefined
  }

  private async scan(inventory:ProjectInventory,ready:()=>void) {
    const working=new Map<string,Working>()
    const saved=readFirstPrEpisodes(await this.storage.get(key))
    const before=JSON.stringify(saved)
    const now=this.clock()
    let rows=saved.filter(r=>!r.end || now-r.started<retention)
    const dueNow=(row:FirstPrEpisode)=>!row.end && (now-row.started>=horizon ||
      now-Math.max(this.attempts.get(generationKey(row)) ?? 0,row.confirmed ?? 0)>=
        (now-row.localAt<2*minute || now-row.started<60*minute ? minute : 15*minute))
    const inputs=firstPrInventory(inventory)
    const roots=new Map<string,Checkout>()
    const candidates=new Map<string,Working[]>()
    if (inputs && (inputs.working.length || rows.some(dueNow))) {
      const projects=inputs.projects
      const work=inputs.working
      const offset=this.workspaceOffset%Math.max(1,work.length)
      const selected=[...work.slice(offset),...work.slice(0,offset)].slice(0,8)
      this.workspaceOffset+=8
      const workingProjects=new Set(selected.map(w=>w.projectId))
      const rootOffset=this.projectOffset%Math.max(1,projects.length)
      const rotated=[...projects.slice(rootOffset),...projects.slice(0,rootOffset)]
      const chosen=[...rotated.filter(p=>workingProjects.has(p.id)),
        ...(rows.some(dueNow) ? rotated.filter(p=>!workingProjects.has(p.id)).slice(0,8) : [])]
      this.projectOffset+=8
      const probes=new Map<string,ReturnType<typeof firstPrCheckout>>()
      const refs=new Map<Checkout,Promise<RefGeneration|undefined>>()
      const read=(path:string,branch?:string)=>{
        const id=JSON.stringify([path,branch])
        let result=probes.get(id)
        if (!result) {
          result=this.checkout(path,branch).catch(()=>undefined)
          probes.set(id,result)
        }
        return result
      }
      await bounded(chosen,async project=>{
        const root=await read(project.path)
        if (root) roots.set(project.id,root)
      })
      await bounded(selected,async w=>{
        const root=roots.get(w.projectId)
        if (!root || this.bases.get(root.repo)===w.branch) return
        const checkout=await read(w.path,w.branch)
        if (!checkout || checkout.repo!==root.repo || checkout.root!==root.root) return
        let refRead=refs.get(checkout)
        if (!refRead) {
          refRead=checkout.ref(w.branch).catch(()=>undefined)
          refs.set(checkout,refRead)
        }
        const ref=await refRead
        if (!ref || ref.born>w.at) return
        const candidate={repo:root.repo,branch:w.branch,ref,at:w.at,projects:new Set([w.projectId])}
        const id=branchKey(candidate), group=candidates.get(id) ?? []
        group.push(candidate)
        candidates.set(id,group)
      })
    }
    const ambiguous=new Set<string>()
    const rootById=new Map([...roots.values()].map(root=>[root.root,root]))
    const latestByBranch=new Map(rows.map(row=>[branchKey(row),row]))
    for (const [id,group] of candidates) {
      group.sort((a,b)=>a.at-b.at || a.ref.root.localeCompare(b.ref.root))
      if (group.some(w=>w.ref.oid!==group[0].ref.oid)) { ambiguous.add(id); continue }
      const latest=latestByBranch.get(id)
      const anchor=group.find(w=>latest && sameGeneration(latest.ref,w.ref)) ??
        group.find(w=>latest && latest.ref.root===w.ref.root) ?? group[0]
      if (latest && latest.ref.root!==anchor.ref.root) {
        // An independent clone with the same OID cannot certify the original
        // local generation. Keep the episode only on its verified Git store.
        continue
      }
      const matching=group.filter(w=>sameGeneration(w.ref,anchor.ref))
      const at=matching[0].at
      for (const w of matching) for (const project of w.projects) anchor.projects.add(project)
      if (latest && sameGeneration(latest.ref,anchor.ref)) {
        if (at>=latest.localAt) { latest.localAt=at; latest.ref=anchor.ref }
      } else {
        // Different clones do not prove deletion. A replacement must be a
        // new creation of this exact ref in its previously observed Git store.
        if (latest && anchor.ref.born<=latest.localAt) {
          if (!latest.end) finishWithoutOpening(latest)
          ambiguous.add(id)
          continue
        }
        if (latest && !latest.end) finishWithoutOpening(latest)
        if (rows.filter(r=>!r.end).length>=activeLimit) continue
        rows.push({repo:anchor.repo,branch:anchor.branch,ref:anchor.ref,started:at,localAt:at,
          ...(latest ? {after:anchor.ref.born} : {})})
      }
      working.set(id,anchor)
    }
    if (rows.length>journalLimit) {
      const trim=new Set(rows.filter(r=>r.end).slice(0,rows.length-journalLimit))
      rows=rows.filter(r=>!trim.has(r))
    }
    if (JSON.stringify(rows)!==before) await this.storage.save(key,rows)

    const dueByRepo=new Map<string,FirstPrEpisode[]>()
    const due=rows.filter(dueNow).sort((a,b)=>(this.attempts.get(generationKey(a)) ?? a.confirmed ?? 0)-
      (this.attempts.get(generationKey(b)) ?? b.confirmed ?? 0) || a.started-b.started)
    const beforeLookup=JSON.stringify(rows)
    const final=new Set(due.filter(row=>now-row.started>=horizon))
    for (const row of due) {
      if (ambiguous.has(branchKey(row)) || rootById.get(row.ref.root)?.repo!==row.repo) {
        if (final.has(row)) {
          const id=generationKey(row)
          const misses=(this.finalMisses.get(id) ?? 0)+1
          this.finalMisses.set(id,misses)
          const passes=Math.min(8,Math.ceil((inputs?.projects.length ?? 0)/8))
          if (misses>=passes || ambiguous.has(branchKey(row))) finishWithoutOpening(row)
        }
        continue
      }
      if (!dueByRepo.has(row.repo) && dueByRepo.size===2) continue
      const group=dueByRepo.get(row.repo) ?? []
      if (group.length<headLimit) {
        group.push(row)
        dueByRepo.set(row.repo,group)
      }
    }
    const publish=()=>{
      if (inventory!==this.latestScan) return
      this.projected=rows.flatMap(row=>{
        const candidate=working.get(branchKey(row))
        return !row.end && now-row.started<horizon && row.latest && row.repositoryId && row.viewerId && candidate && sameGeneration(candidate.ref,row.ref) ?
          [{repo:row.repo,repositoryId:row.repositoryId,viewerId:row.viewerId,projects:candidate.projects,
            forecast:{...row.latest,startedAt:row.started}}] : []
      })
    }
    publish()
    ready()
    for (const [repo,group] of dueByRepo) {
      const attempt=this.clock()
      // A full all-state result can bridge a missed poll when the same local ref is still present.
      for (const row of group) {
        this.attempts.set(generationKey(row),attempt)
        delete row.latest
      }
      const verified=(await bounded(group,async row=>{
        const current=await rootById.get(row.ref.root)?.ref(row.branch).catch(()=>undefined)
        return current && sameGeneration(current,row.ref) ? {row,current} : undefined
      })).filter(item=>item!==undefined)
      const queryAt=this.clock()
      const response=verified.length ? await this.lookup(repo,verified.map(({row})=>row.branch)).catch(()=>undefined) : undefined
      const knownAt=this.clock()
      if (response) this.bases.set(repo,response.base)
      if (response) for (const {row,current} of verified) {
        const after=await rootById.get(row.ref.root)?.ref(row.branch).catch(()=>undefined)
        if (!after || !sameGeneration(after,current)) continue
        if (row.repositoryId && (row.repositoryId!==response.repositoryId || row.viewerId!==response.viewerId)) {
          finishWithoutOpening(row)
          continue
        }
        if (row.branch===response.base) {row.end='unknown'; continue}
        const opening=response.heads.get(row.branch)
        if (!opening || opening.some(o=>o.at>knownAt) || queryAt<row.started) continue
        row.repositoryId=response.repositoryId
        row.viewerId=response.viewerId
        applyFirstPrObservation(row,opening,queryAt,knownAt)
      }
      for (const row of group) if (final.has(row) && !row.end) finishWithoutOpening(row)
      // Fit only after applying the whole batch, using strictly earlier enrollments.
      for (const {row} of verified) {
        if (row.confirmed!==queryAt || !working.has(branchKey(row))) continue
        const estimate=firstPrForecast(row,rows,knownAt)
        if (!estimate) continue
        row.latest=estimate.forecast
        if (!row.issued) {
          row.issued=estimate.forecast
          row.baselineEta=estimate.baselineEta
        }
      }
    }
    if (JSON.stringify(rows)!==beforeLookup) await this.storage.save(key,rows)
    publish()
    const retained=new Set(rows.filter(r=>!r.end).map(generationKey))
    for (const id of this.attempts.keys()) if (!retained.has(id)) this.attempts.delete(id)
    for (const id of this.finalMisses.keys()) if (!retained.has(id)) this.finalMisses.delete(id)
    const repositories=new Set(rows.map(r=>r.repo))
    for (const repo of this.bases.keys()) if (!repositories.has(repo)) this.bases.delete(repo)
  }

  async localProjectionReady() {
    // A queued inventory and any remote lookup are independent of panel reads.
    if (!this.localReady) return
    let timer:ReturnType<typeof setTimeout>|undefined
    try { await Promise.race([this.localReady,new Promise<void>(resolve=>{timer=setTimeout(resolve,500)})]) }
    finally { clearTimeout(timer) }
  }

  forecasts(repo:string, repositoryId:string, viewerId:string, projectIds:readonly string[]):FirstPrProjection[] {
    const now=this.clock()
    const scope=new Set(projectIds)
    return this.projected.flatMap(row=>row.repo===repo && row.repositoryId===repositoryId && row.viewerId===viewerId &&
      row.forecast.eta>now && now>=row.forecast.observedAt && now-row.forecast.observedAt<=2*minute ?
      [...row.projects].filter(id=>scope.has(id)).sort().map(projectId=>({...row.forecast,projectId})) : [])
  }

  async settled() { await this.running }
}
