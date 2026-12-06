// Walk-forward evaluation of the issue ETA conditional on an eligible PR at +20m.
import {existsSync,readFileSync} from 'node:fs'
import {dirname,resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {completedGoal,isOpenGoal,pullGoalModel,goalHistoryLimit} from '../src/pull-goal.ts'
import {checkpointHistoryPages,checkpointTrace,checkpointState,mergeTime} from '../src/checkpoint-eta.ts'
import {checkpointGeneration,preferRepositoryMedian} from '../src/pr-forecast-journal.ts'

const [split,priorDir,overlapPath,...files]=process.argv.slice(2)
if (!['development','holdout'].includes(split) || !files.length)
  throw Error('Usage: node scripts/evaluate-checkpoint-eta.mjs development|holdout previous-source-directory previous-snapshot.json|- corpus.json ...')
const previous=await import(pathToFileURL(resolve(priorDir,'pull-goal.ts')))
const oldJournal=await import(pathToFileURL(resolve(priorDir,'pr-forecast-journal.ts')))
const overlap=overlapPath==='-' ? undefined : JSON.parse(readFileSync(overlapPath,'utf8')).data.repository
const seen=new Set([...(overlap?.goalHistory.nodes ?? []),...(overlap?.open.nodes ?? [])].map(p=>p.number))
const minute=60_000, checkpoint=20*minute
const median=v=>{const s=[...v].sort((a,b)=>a-b);return s.length ? (s[(s.length-1)>>1]+s[s.length>>1])/2 : undefined}
const rounded=n=>n===undefined ? null : Math.round(n)
const readTime=s=>typeof s==='string' ? Date.parse(s) : NaN
function active(p,at) {
  if (readTime(p.createdAt)>at || readTime(p.mergedAt)<=at) return false
  if (!p.prHistory?.nodes || p.prHistory.pageInfo?.hasNextPage!==false) return false
  if (process.env.CHECKPOINT_OPENING_ONLY==='1' || process.env.CHECKPOINT_ARCHIVED_INPUTS==='1') {
    if (p.prHistory.nodes.some(e=>e.__typename==='BaseRefChangedEvent')) return false
    let isOpen=true
    for (const e of p.prHistory.nodes) {
      if (!(readTime(e.createdAt)<=at)) continue
      if (e.__typename==='ClosedEvent' || e.__typename==='MergedEvent') isOpen=false
      if (e.__typename==='ReopenedEvent') isOpen=true
    }
    return isOpen
  }
  if (p.prHistory.nodes.some(e=>['ReopenedEvent','BaseRefChangedEvent'].includes(e.__typename))) return false
  return !(readTime(p.closedAt)<=at)
}
function witnessed(p,at,repo) {
  const body=p.bodyLinkEvidence
  if (body?.closingDirective && body.issue===p.goalIssue?.nodes?.[0]?.number && readTime(body.versionAt)<=at) return true
  const eventPage=p.goalIssue?.nodes?.[0]?.linkEvidence
  if (!eventPage || eventPage.pageInfo?.hasPreviousPage!==false) return false
  const same=q=>q?.__typename==='PullRequest' && q.number===p.number && q.repository?.nameWithOwner?.toLowerCase()===repo
  let linked=false
  for (const e of eventPage.nodes) {
    if (!(readTime(e.createdAt)<=at) || !(same(e.source)||same(e.subject))) continue
    if (e.__typename==='CrossReferencedEvent' && e.willCloseTarget && readTime(e.referencedAt)<=at) linked=true
    if (e.__typename==='ConnectedEvent') linked=true
    if (e.__typename==='DisconnectedEvent') linked=false
  }
  return linked
}
function atOpening(p) {
  const issue=p.goalIssue?.nodes?.[0]
  if (p.goalIssue?.totalCount!==1 || !issue || readTime(issue.createdAt)>readTime(p.createdAt)) return
  // Only opening metadata goes to the point model. Link/leaf eligibility is conditional.
  return {number:p.number,createdAt:p.createdAt,updatedAt:p.createdAt,author:p.author,baseRefName:p.baseRefName,
    isCrossRepository:p.isCrossRepository,repository:p.repository,state:'OPEN',mergedAt:null,
    goalIssue:{totalCount:1,nodes:[{number:issue.number,repository:issue.repository,createdAt:issue.createdAt,state:'OPEN',
      stateReason:null,closedAt:null,closing:issue.closing,subIssuesSummary:issue.subIssuesSummary,
      issueDependenciesSummary:issue.issueDependenciesSummary,changes:{nodes:[],pageInfo:{hasPreviousPage:false}}}]}}
}
function forecast(engine,select,history,options) {
  const {name,base,at,target,recent,older,merges,peers,newModel,archiveAvailable}=options
  let out=engine(name,base,target,recent,at,true,peers)
  if (archiveAvailable && (newModel || ['history','uncertain'].includes(out.goalForecastReason)))
    out=engine(name,base,target,recent,at,true,peers,older,undefined,merges)
  const point=out.goalForecast ?? out.goalForecastRange, simple=out.repositoryMedian
  const contextual=point?.cohort==='checkpoint' ? (newModel ? checkpointGeneration : true) : undefined
  const useSimple=point && simple && select(history,'20-minute',at,contextual)
  return {eta:useSimple ? simple.eta : point?.eta,contextual:!!contextual && !useSimple,
    record:{pull:target.number,at,stage:'20-minute',...(contextual && {checkpointModel:contextual}),modelEta:point?.eta,simpleEta:simple?.eta}}
}
function run(file,recentIds) {
  const snapshot=JSON.parse(readFileSync(file,'utf8'))
  if (!snapshot.collection?.complete) throw Error('Incomplete corpus: '+file)
  const repo=snapshot.data.repository,name=repo.nameWithOwner.toLowerCase(),base=repo.defaultBranchRef.name
  const panel=snapshot.collection.cutoff.slice(0,10)
  const archivedPath=join(dirname(file),'archived-reviews.json')
  const archivedInputs=process.env.CHECKPOINT_ARCHIVED_INPUTS==='1'
  if (archivedInputs && !existsSync(archivedPath)) throw Error('Missing archived review sidecar: '+archivedPath)
  const reviewsAtOpening=archivedInputs ? JSON.parse(readFileSync(archivedPath,'utf8')).archivedReviews : {}
  function reviewsAt(p,at) {
    const page=reviewsAtOpening[name+'/'+p.number]
    if (!page || page.pageInfo?.hasNextPage!==false || page.totalCount!==page.nodes?.length) return p.checkpointReviews
    const visible=page.nodes.filter(r=>readTime(r.createdAt)<=at).sort((a,b)=>readTime(a.createdAt)-readTime(b.createdAt))
    return {nodes:visible.slice(0,8),pageInfo:{hasNextPage:visible.length>8}}
  }
  // The collector requested a common timeline including draft transitions.
  for (const p of repo.pulls.nodes) {
    const h=p.prHistory
    const events=h?.nodes.filter(e=>['ReadyForReviewEvent','ConvertToDraftEvent'].includes(e.__typename))
    p.checkpointDraft=h && {pageInfo:{hasNextPage:h.pageInfo.hasNextPage || events.length>8},nodes:events.slice(0,8)}
  }
  const deadline=readTime(snapshot.collection.outcomeCutoff ?? snapshot.collection.cutoff), rows=[...repo.pulls.nodes].sort((a,b)=>readTime(a.createdAt)-readTime(b.createdAt)||a.number-b.number)
  const boundary=readTime(rows[Math.floor(rows.length*.6)].createdAt)
  const cutoff=split==='development' ? Math.min(boundary-1,deadline) : deadline
  const lookup=new Map(rows.map(p=>[p.number,completedGoal(p,name,base,cutoff)]))
  const projections=new Map(rows.map(p=>[p.number,atOpening(p)]))
  const merged=rows.filter(p=>p.mergedAt).sort((a,b)=>readTime(b.mergedAt)-readTime(a.mergedAt)||b.number-a.number)
  const currentJournal=[],previousJournal=[],results=[]
  let all=0,open=0,overlapTargets=0
  for (const p of rows) {
    const opened=readTime(p.createdAt),at=opened+checkpoint
    if (at>cutoff) continue
    const inFold=split==='development' || opened>=boundary
    if (inFold) all++
    if (!active(p,at)) continue
    if (inFold) open++
    const projection=projections.get(p.number)
    if (!projection || !isOpenGoal(projection,name,base)) continue
    const target=process.env.CHECKPOINT_OPENING_ONLY==='1' ? projection : {...projection,isDraft:checkpointState(checkpointTrace(p),at).draft,checkpointReviews:reviewsAt(p,at)}
    const past=merged.filter(q=>readTime(q.mergedAt)<=at),page=past.slice(0,goalHistoryLimit)
    const extra=past.slice(goalHistoryLimit,goalHistoryLimit+100*checkpointHistoryPages)
    const older=extra.flatMap(q=>completedGoal(q,name,base,at) ?? [])
    const merges=extra.flatMap(q=>mergeTime(q,name,base,at) ?? [])
    const peers=rows.filter(q=>q.number!==p.number && active(q,at) && witnessed(q,at,name))
      .map(q=>projections.get(q.number)).filter(q=>q && isOpenGoal(q,name,base))
    const historical=[...lookup.values()].filter(g=>g && g.closed<=at && g.merged-g.opened>checkpoint)
    const duration=median(historical.map(g=>g.closed-g.opened))
    const bounded=median(past.slice(0,goalHistoryLimit+100*checkpointHistoryPages).flatMap(q=>{
      const g=lookup.get(q.number)
      return g && g.closed<=at && at-g.closed<=180*86400_000 && g.merged-g.opened>checkpoint ? [g.closed-g.opened] : []
    }))
    const options={name,base,at,target,recent:page,older,merges,peers:[target,...peers],archiveAvailable:!!extra.length}
    const current=forecast(pullGoalModel,preferRepositoryMedian,currentJournal,{...options,newModel:true})
    const old=forecast(previous.pullGoalModel,oldJournal.preferRepositoryMedian,previousJournal,{...options,
      older:extra.slice(0,100).flatMap(q=>completedGoal(q,name,base,at) ?? []),newModel:false})
    const outcome=lookup.get(p.number)?.closed
    currentJournal.unshift({...current.record,closed:outcome})
    previousJournal.unshift({...old.record,closed:outcome})
    if (currentJournal.length>256) currentJournal.pop()
    if (previousJournal.length>256) previousJournal.pop()
    if (!inFold) continue
    if (name===overlap?.nameWithOwner.toLowerCase() && seen.has(p.number) || snapshot.collection.outcomeCutoff && recentIds.has(name+'/'+p.number)) {overlapTargets++;continue}
    // This is a lower bound because PRs opened before the archive may also be open.
    const definitelyOpen=rows.filter(q=>active(q,at) && !q.prHistory.nodes.some(e=>
      ['ClosedEvent','ReopenedEvent'].includes(e.__typename) && readTime(e.createdAt)<=at)).length
    results.push({name,pull:p.number,opened,outcome,overOpenLimit:definitelyOpen>30,model:current.record.modelEta,archive:current.record.simpleEta,linkWitness:witnessed(p,at,name),context:current.contextual,
      current:current.eta,previous:old.eta,simple:duration===undefined ? undefined : opened+duration,
      bounded:bounded===undefined ? undefined : opened+bounded})
  }
  return {name,panel,all,open,overlapTargets,boundary:new Date(boundary).toISOString(),results}
}
function score(rows,key) {
  const issued=rows.filter(r=>r[key] && r.outcome),err=issued.map(r=>Math.abs(r[key]-r.outcome)/minute)
  return {n:err.length,median:rounded(median(err)),mean:rounded(err.length ? err.reduce((a,b)=>a+b,0)/err.length : undefined),
    within60:err.filter(n=>n<=60).length}
}
function report(rows) {
  const paired=rows.filter(r=>r.current && r.simple && r.outcome)
  const old=rows.filter(r=>r.current && r.previous && r.outcome)
  return {targets:rows.length,overOpenLimit:rows.filter(r=>r.overOpenLimit).length,verified:rows.filter(r=>r.outcome).length,issued:rows.filter(r=>r.current).length,
    current:score(rows,'current'),simple:score(rows,'simple'),
    paired:{current:score(paired,'current'),simple:score(paired,'simple'),bounded:score(paired,'bounded')},
    priorPaired:{current:score(old,'current'),previous:score(old,'previous')},
    contextual:paired.filter(r=>r.context).length,
    wins:paired.filter(r=>Math.abs(r.current-r.outcome)<Math.abs(r.simple-r.outcome)).length,
    ties:paired.filter(r=>r.current===r.simple).length}
}
// Exclude the entire recent window from the older test panel, including recent development rows.
const recentIds=new Set()
for (const file of files) {
  const s=JSON.parse(readFileSync(file,'utf8'))
  if (s.collection.outcomeCutoff) continue
  const r=s.data.repository
  for (const p of r.pulls.nodes) recentIds.add(r.nameWithOwner.toLowerCase()+'/'+p.number)
}
const samples=files.map(f=>run(f,recentIds)),all=samples.flatMap(s=>s.results)
function uncertainty(rows) {
  const paired=rows.filter(r=>r.outcome && r.current && r.simple)
  const groups=new Map()
  for (const r of paired) {
    const key=r.name+'/'+Math.floor(r.opened/(7*86400_000))
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key).push(r)
  }
  const blocks=[...groups.values()],deltas=[]
  let seed=70919
  for (let i=0;i<2000 && blocks.length>=2;i++) {
    const draw=[]
    for (let j=0;j<blocks.length;j++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0
      draw.push(...blocks[Math.floor(seed/2**32*blocks.length)])
    }
    const error=k=>median(draw.map(r=>Math.abs(r[k]-r.outcome)/minute))
    deltas.push(error('simple')-error('current'))
  }
  deltas.sort((a,b)=>a-b)
  return {clusters:blocks.length,medianImprovement95PercentMinutes:[rounded(deltas[Math.floor(deltas.length*.025)]),
    rounded(deltas[Math.floor(deltas.length*.975)])]}
}
console.log(JSON.stringify({split,archivedInputs:process.env.CHECKPOINT_ARCHIVED_INPUTS==='1',openingOnly:process.env.CHECKPOINT_OPENING_ONLY==='1',checkpointMinutes:20,repositories:samples.map(({results,...s})=>({...s,...report(results)})),
  panels:Object.fromEntries([...new Set(samples.map(s=>s.panel))].map(p=>[p,report(samples.filter(s=>s.panel===p).flatMap(s=>s.results))])),
  combined:report(all),uncertainty:uncertainty(all),witnessed:report(all.filter(r=>r.linkWitness)),...(process.env.CHECKPOINT_EVAL_ROWS==='1' && {forecasts:all})},null,2))
