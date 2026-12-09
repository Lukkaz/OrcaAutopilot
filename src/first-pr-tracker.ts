import type { ProjectInventory } from './protocol.ts'
import { firstPrInventory } from './project-inventory.ts'
import {
  activeLimit, applyFirstPrObservation, firstPrForecast, horizon, journalLimit, minute, readFirstPrEpisodes,
  type FirstPrEpisode, type FirstPrForecast, type RefGeneration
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
  private tail:Promise<unknown>=Promise.resolve()
  private attempts=new Map<string,number>()
  private lastScan?:ProjectInventory
  private working=new Map<string,Working>()
  private rows:FirstPrEpisode[]=[]
  private bases=new Map<string,string>()
  private projectOffset=0
  private workspaceOffset=0

  constructor(private storage:Storage, private lookup=readFirstPrHeads, private checkout=firstPrCheckout,
    private clock=Date.now) {}

  observe(inventory:ProjectInventory) {
    const run=this.tail.then(async ()=>{
      if (inventory===this.lastScan) return
      this.working.clear()
      this.rows=readFirstPrEpisodes(await this.storage.get(key))
      const before=JSON.stringify(this.rows)
      const now=this.clock()
      const previous=this.rows.filter(r=>now-r.started<retention)
      // Wait for a first complete post-cutoff read while the ref is still verifiable.
      // An inaccessible ref gets a bounded grace period, then keeps its last negative.
      for (const row of previous) if (!row.end && now-row.started>=horizon+60*minute) finishWithoutOpening(row)
      this.rows=previous
      const inputs=firstPrInventory(inventory)
      const roots=new Map<string,Checkout>()
      const candidates=new Map<string,Working[]>()
      if (inputs && (inputs.working.length || previous.some(r=>!r.end))) {
        const projects=inputs.projects
        const work=inputs.working
        const offset=this.workspaceOffset%Math.max(1,work.length)
        const selected=[...work.slice(offset),...work.slice(0,offset)].slice(0,16)
        this.workspaceOffset+=16
        const workingProjects=new Set(selected.map(w=>w.projectId))
        const rootOffset=this.projectOffset%Math.max(1,projects.length)
        const rotated=[...projects.slice(rootOffset),...projects.slice(0,rootOffset)]
        const chosen=[...rotated.filter(p=>workingProjects.has(p.id)),...rotated.filter(p=>!workingProjects.has(p.id))].slice(0,24)
        this.projectOffset+=8
        const read=async (path:string, branch?:string)=>this.checkout(path,branch).catch(()=>undefined)
        await bounded(chosen,async project=>{
          const root=await read(project.path)
          if (root) roots.set(project.id,root)
        })
        await bounded(selected,async w=>{
          const root=roots.get(w.projectId)
          if (!root || this.bases.get(root.repo)===w.branch) return
          const checkout=await read(w.path,w.branch)
          if (!checkout || checkout.repo!==root.repo || checkout.root!==root.root) return
          const ref=await checkout.ref(w.branch).catch(()=>undefined)
          if (!ref || ref.born>w.at) return
          const candidate={repo:root.repo,branch:w.branch,ref,at:w.at,projects:new Set([w.projectId])}
          const id=branchKey(candidate), group=candidates.get(id) ?? []
          group.push(candidate)
          candidates.set(id,group)
        })
      }
      const ambiguous=new Set<string>()
      const rootById=new Map([...roots.values()].map(root=>[root.root,root]))
      const latestByBranch=new Map(this.rows.map(row=>[branchKey(row),row]))
      for (const [id,group] of candidates) {
        group.sort((a,b)=>a.at-b.at || a.ref.root.localeCompare(b.ref.root))
        if (group.some(w=>w.ref.oid!==group[0].ref.oid)) { ambiguous.add(id); continue }
        const latest=latestByBranch.get(id)
        let anchor=group.find(w=>latest && sameGeneration(latest.ref,w.ref)) ??
          group.find(w=>latest && latest.ref.root===w.ref.root) ?? group[0]
        const at=group[0].at
        if (latest && latest.ref.root!==anchor.ref.root) {
          const original=rootById.get(latest.ref.root)
          const current=original?.repo===anchor.repo ? await original.ref(anchor.branch).catch(()=>undefined) : undefined
          if (!current || !sameGeneration(current,latest.ref) || current.oid!==anchor.ref.oid) {
            ambiguous.add(id)
            continue
          }
          anchor={...anchor,ref:current}
        }
        for (const w of group) for (const project of w.projects) anchor.projects.add(project)
        if (latest && sameGeneration(latest.ref,anchor.ref)) {
          if (at>=latest.localAt) { latest.localAt=at; latest.ref=anchor.ref }
        } else {
          // Different clones do not prove deletion. A replacement must be a
          // new creation of this exact ref in its previously observed Git store.
          if (latest && anchor.ref.born<=latest.localAt) {ambiguous.add(id); continue}
          if (latest && !latest.end) finishWithoutOpening(latest)
          if (this.rows.filter(r=>!r.end).length>=activeLimit) continue
          this.rows.push({repo:anchor.repo,branch:anchor.branch,ref:anchor.ref,started:at,localAt:at,
            ...(latest ? {after:anchor.ref.born} : {})})
        }
        this.working.set(id,anchor)
      }
      if (this.rows.length>journalLimit) {
        const trim=new Set(this.rows.filter(r=>r.end).slice(0,this.rows.length-journalLimit))
        this.rows=this.rows.filter(r=>!trim.has(r))
      }
      if (JSON.stringify(this.rows)!==before) await this.storage.save(key,this.rows)

      const dueByRepo=new Map<string,FirstPrEpisode[]>()
      const due=this.rows.filter(row=>{
        const id=generationKey(row)
        const working=this.working.get(branchKey(row))
        const cadence=working || now-row.started<60*minute ? minute : 15*minute
        return !row.end && !ambiguous.has(branchKey(row)) && rootById.get(row.ref.root)?.repo===row.repo &&
          now-Math.max(this.attempts.get(id) ?? 0,row.confirmed ?? 0)>=cadence
      }).sort((a,b)=>(this.attempts.get(generationKey(a)) ?? a.confirmed ?? 0)-
        (this.attempts.get(generationKey(b)) ?? b.confirmed ?? 0) || a.started-b.started)
      for (const row of due) {
        if (!dueByRepo.has(row.repo) && dueByRepo.size===2) continue
        const group=dueByRepo.get(row.repo) ?? []
        if (group.length<headLimit) {group.push(row); dueByRepo.set(row.repo,group)}
      }
      const beforeLookup=JSON.stringify(this.rows)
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
        if (!verified.length) continue
        const queryAt=this.clock()
        const response=await this.lookup(repo,verified.map(({row})=>row.branch)).catch(()=>undefined)
        if (!response) continue
        const knownAt=this.clock()
        this.bases.set(repo,response.base)
        for (const {row,current} of verified) {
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
        // Fit only after applying the whole batch, using strictly earlier enrollments.
        for (const {row} of verified) {
          if (row.confirmed!==queryAt || !this.working.has(branchKey(row))) continue
          delete row.latest
          const forecast=firstPrForecast(row,this.rows,knownAt)
          if (!forecast) continue
          row.latest=forecast
          row.issued ??=forecast
        }
      }
      if (JSON.stringify(this.rows)!==beforeLookup) await this.storage.save(key,this.rows)
      const retained=new Set(this.rows.filter(r=>!r.end).map(generationKey))
      for (const id of this.attempts.keys()) if (!retained.has(id)) this.attempts.delete(id)
      const repositories=new Set(this.rows.map(r=>r.repo))
      for (const repo of this.bases.keys()) if (!repositories.has(repo)) this.bases.delete(repo)
      this.lastScan=inventory
    })
    this.tail=run.catch(()=>{
      this.working.clear()
      this.rows=[]
    })
    return this.tail
  }

  async forecasts(repo:string, repositoryId:string, viewerId:string, projectIds:readonly string[]):Promise<FirstPrForecast[]> {
    await this.tail
    const now=this.clock()
    return this.rows.flatMap(row=>{
      const candidate=this.working.get(branchKey(row))
      const forecast=row.latest
      return row.repo===repo && row.repositoryId===repositoryId && row.viewerId===viewerId && !row.end &&
        forecast && forecast.eta>now && now-forecast.observedAt<=2*minute && candidate &&
        sameGeneration(candidate.ref,row.ref) && projectIds.some(id=>candidate.projects.has(id)) ? [forecast] : []
    })
  }

  async settled() { await this.tail }
}
