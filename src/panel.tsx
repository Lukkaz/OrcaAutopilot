import {
  atom, Badge, Box, Button, Card, Code, Collapsible, derived, env, Grid, Heading, IconButton, Image, Input, Textarea, Link, List, ListItem, Markdown, on, plugin, read, Row, Select, Separator, set,
  Spinner, Stack, Text, type PanelContext, type Tone
} from 'orca'
import type { Overview, OverviewProject, ProjectInventory, IssuePreview, TaskRepository, AutomationMode, DashboardAction, DashboardSnapshot, DashboardTask, OperatorConfirmation, OperatorIntent } from './protocol'

import type { SharedWorkspaces, Station } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { projectQueue, type ProjectQueueRow } from './project-queue'
import { projectWorkEvidence } from './project-work-evidence'
import { projectActivity } from './project-activity'
import { acceptDelivery, deliveryChanged, deliveryHome, resetDelivery } from './delivery-home'
import { assignmentRoles } from './assignment-effort'
import {branchFreshFor, estimatedTimeRemaining, etaStatus, freshForecast, turnPercentRemaining} from './forecast-display'
import {pagedSection} from './item-pager'
import { projectActiveBranches, compactTeamRoster, resetBranchPage, type RosterStation } from './agent-roster'
import { inspectTimelineAgent, resetTimelineActions, timelineList, timelineRows } from './all-timeline'
import { contributors } from './contributors'
import { collectRepositoryWork, mergedTotal, linkedPulls, repositoryWork, resetRepositoryView, restoreRepositoryView, syncRepositoryPages, type RepositorySource, type RepositoryWork } from './repository-work'
import { matchesTasksReturn, type TasksReturnResult } from './tasks-navigation'

type RepositoryRead = {projectId:string; activity?:RepositoryActivity; shared?:SharedWorkspaces|null; failure?:string; loading:boolean}
// Reads (including event handlers) always see the newest observation. An atom
// notification sends a full panel tree, so only publish when its contents change.
function observations<T>() {
  let latest:T|null=null
  const changes=atom(0)
  return {
    value:derived(()=>{read(changes);return latest}),
    replace(next:T|null, publish=true) {
      latest=next
      if (publish) set(changes,read(changes)+1)
    }
  }
}
const repositoryStore=observations<RepositoryRead>()
const repositoryRead=repositoryStore.value
let repositoryVersion = 0
let lastRepositoryRead = 0
let readingRepository = false
const manualRefresh=atom<{projectId:string|null; done:Promise<void>}|null>(null)
// Independent readers can build the same JSON record in a different field order.
function samePayload(previous:unknown, next:unknown):boolean {
  if (previous===next) return true
  if (!previous || !next || typeof previous!=='object' || typeof next!=='object') return false
  if (Array.isArray(previous)) return Array.isArray(next) && previous.length===next.length &&
    previous.every((value,index)=>samePayload(value,next[index]))
  if (Array.isArray(next)) return false
  const left=previous as Record<string,unknown>, right=next as Record<string,unknown>
  const keys=Object.keys(left)
  return keys.length===Object.keys(right).length && keys.every(key=>Object.hasOwn(right,key) && samePayload(left[key],right[key]))
}
function eligibleRepository(p:Project | undefined) { return !!p && p.local && !p.hidden && !p.readOnly && !p.sharedServer && p.kind==='git' }
function inspectionEntry(p:Project|undefined) {return p?.readOnly || p?.sharedServer ? p : undefined}
function hasGoalEvidence(activity:RepositoryActivity) {
  return !!activity.prePrPredictions?.length || !!activity.closedIssues?.length || activity.issues.some(issue=>issue.subIssues || issue.goalEta) ||
    !!activity.firstPrForecasts?.length || !!activity.verifiedLinkedPulls?.length ||
    !!activity.branchEvidence?.issues.length || !!activity.branchEvidence?.pulls.length ||
    activity.pulls.some(p=>!p.merged && (p.branchIssue || p.headRefName))
}
function goalEvidenceFresh(activity:RepositoryActivity,now:number) {
  return activity.observedAt<=now && now-activity.observedAt<branchFreshFor
}
function activityContent(activity:RepositoryActivity|undefined) {
  return activity && {...activity,observedAt:hasGoalEvidence(activity) && goalEvidenceFresh(activity,Date.now())}
}
function identityExpired(projectId:string,activity:RepositoryActivity|undefined,report:Overview|null) {
  return !!(activity && report && report.observedAt>=activity.observedAt &&
    report.projects.some(p=>p.projectId===projectId && !p.repository))
}
function panelVisible() {
  return !!operatorPanel && !operatorPanel.signal.aborted && read(operatorPanel.visible)
}
function repositoryListVisible() { return panelVisible() && !read(drawer) }
async function refreshRepository(id:string|null, invalidate=false, fresh=false) {
  const project=read(inventory)?.projects.find(p=>p.id===id)
  const previous=read(repositoryRead)
  const version=++repositoryVersion
  if (id && project?.sharedServer && !project.hidden && !project.readOnly) {
    readingRepository=panelVisible()
    if (previous?.projectId!==id || fresh) repositoryStore.replace({projectId:id,loading:true})
    if (!readingRepository) return
    const shared=await plugin.request('dashboard.sharedWorkspaces',{projectId:id}).catch(()=>null)
    if (version!==repositoryVersion || id!==read(selectedProject)) return
    readingRepository=false
    lastRepositoryRead=Date.now()
    const result={projectId:id,loading:false,shared}
    repositoryStore.replace(result,!samePayload(read(repositoryRead),result))
    return
  }
  if (!id || !eligibleRepository(project)) {
    readingRepository=false
    if (previous) {
      resetRepositoryView()
      repositoryStore.replace(null)
    }
    return
  }
  if (invalidate || previous?.projectId!==id) {
    if (invalidate) resetRepositoryView()
    repositoryStore.replace({projectId:id,loading:true})
  }
  readingRepository=panelVisible()
  if (!readingRepository) return
  try {
    const result=await plugin.request('dashboard.repositoryActivity',{projectId:id,...(fresh?{refresh:true}:{})})
    if (version!==repositoryVersion || read(selectedProject)!==id) return
    const prior=previous?.activity
    if (prior && (prior.repository!==result.repository || prior.issuePage && result.issuePage &&
      (prior.issuePage.viewerId!==result.issuePage.viewerId || prior.issuePage.repositoryId!==result.issuePage.repositoryId) ||
      prior.mergedPage && result.mergedPage && (prior.mergedPage.viewerId!==result.mergedPage.viewerId || prior.mergedPage.repositoryId!==result.mergedPage.repositoryId))) {
      resetDelivery()
      resetRepositoryView()
    }
    await syncRepositoryPages(id,result,fresh,repositoryListVisible,prior)
    if (version!==repositoryVersion || read(selectedProject)!==id) return
    acceptDelivery(id,result)
    const cached=read(repositoryRead)?.activity
    const report=read(overview)
    const clockChanged=cached && Math.floor(cached.observedAt/60_000)!==Math.floor(result.observedAt/60_000)
    repositoryStore.replace({projectId:id,activity:result,loading:false},
      !!clockChanged ||
      !samePayload(activityContent(cached),activityContent(result)) ||
      identityExpired(id,cached,report)!==identityExpired(id,result,report))
  } catch (cause) {
    if (version===repositoryVersion && read(selectedProject)===id) {
      syncRepositoryPages(id)
      const failed={projectId:id,loading:false,failure:cause instanceof Error?cause.message:String(cause)}
      if (!samePayload(read(repositoryRead),failed)) repositoryStore.replace(failed)
    }
  } finally {
    if (version===repositoryVersion) {
      lastRepositoryRead=Date.now()
      readingRepository=false
      reconcileOperatorSelection()
    }
  }
}

const inventoryStore=observations<ProjectInventory>()
const inventory=inventoryStore.value
const inventoryError = atom('')
const inventoryLoading = atom(false)
const projectSelection = atom<{id:string; inspectOnly?:Project; offlineSiblings?:Set<string>} | null>(null)
const selectedProject = derived(()=>read(projectSelection)?.id ?? null)
const focusedProject = atom<string|null>(null)
const projectMenu = atom<{query:string; page:number} | null>(null)
const overviewStore=observations<Overview>()
const overview=overviewStore.value
const overviewError = atom('')
const overviewLoading = atom(false)
let readingOverview = false
let panelVersion = 0
let returnVersion = 0
let syncFocusedProject: (()=>void) | undefined
let pendingProfile:string|null=null
let lastOverviewRequest = 0
let overviewVersion=0
let observationsStarted=false
let resumePanel:(()=>void)|undefined
let awaitingReveal=false
let overviewScope:string|null|undefined
let loadedOverviewScope:string|null|undefined
const activeRefreshMs = 60_000
const idleRefreshMs = 5 * 60_000
function refreshInterval(now:number) {
  const report=read(overview)
  const selected=read(selectedProject)
  const local=read(snapshot)
  const selectedActivity=read(repositoryRead)
  if (selected && selectedActivity?.projectId===selected &&
      (selectedActivity.activity?.issues.length || selectedActivity.activity?.pulls.some(pr=>!pr.merged))) return activeRefreshMs
  const eligible=report && !read(overviewError) && now-report.observedAt<idleRefreshMs
  const projects=report?.projects.filter(p=>!selected || p.projectId===selected) ?? []
  const directory=read(inventory)
  const nativeWork=directory?.projects.some(p=>(!selected || p.id===selected) && eligibleRepository(p) && (p.working ?? 0)>0) ||
    directory?.nativeSessions?.some(s=>(!selected || s.projectId===selected) && s.local && s.branch && s.state==='working' &&
      eligibleRepository(directory.projects.find(p=>p.id===s.projectId)))
  const active=eligible && (nativeWork || projects.some(project=>project.repositoryActivity?.pulls.some(pr=>!pr.merged)) ||
    local?.status==='Running' && (!selected || local.repositoryId===selected) ||
    projects.some(project=>project.sources.tasks==='current' && project.tasks.some(task=>assignmentRoles.has(task.state))))
  const watchingTeam=eligible && projects.some(p=>p.sources.stations==='current' && p.stations.some(s=>s.name && s.at<=now &&
    now-s.at<branchFreshFor && (s.assigned>0 || s.branches?.some(b=>!b.state))))
  return active || watchingTeam ? activeRefreshMs : idleRefreshMs
}
function overviewContent(report:Overview) {
  // The overview contract carries a single repository activity per GitHub origin.
  return {...report,observedAt:undefined,projects:report.projects.map(project=>({
    ...project,stationMembership:project.stationMembership?.complete,repositoryActivity:activityContent(project.repositoryActivity)
  }))}
}
async function refreshOverview(fresh=false) {
  const selected=read(selectedProject)
  if (read(projectSelection)?.inspectOnly) return
  if (!panelVisible() || readingOverview && overviewScope===selected && !fresh) return
  const version=++overviewVersion
  overviewScope=selected
  readingOverview=true
  const initial=!read(overview) && !read(overviewError)
  if (initial) set(overviewLoading,true)
  try {
    const result = await plugin.request('dashboard.overview',{...(selected && {projectId:selected}),...(fresh && {refresh:true})})
    if (version!==overviewVersion || selected!==read(selectedProject) || read(projectSelection)?.inspectOnly) return
    loadedOverviewScope=selected
    const previous=read(overview)
    const before=previous?.projects.find(p=>p.projectId===selected)
    const after=result.projects.find(p=>p.projectId===selected)
    const data=read(snapshot)
    const cached=read(repositoryRead)
    overviewStore.replace(result,!previous || !samePayload(overviewContent(previous),overviewContent(result)) ||
      !samePayload(workflowContent(data,previous),workflowContent(data,result)) ||
      !!cached && identityExpired(cached.projectId,cached.activity,previous)!==identityExpired(cached.projectId,cached.activity,result))
    const previousOrigin=before?.repository ?? read(repositoryRead)?.activity?.repository
    if (read(overviewError)) set(overviewError,'')
    if (selected && previousOrigin && previousOrigin.toLowerCase()!==after?.repository?.toLowerCase() && (before || after)) {
      await refreshRepository(selected,true)
    }
  } catch (cause) {
    if (version!==overviewVersion) return
    set(overviewError,cause instanceof Error ? cause.message : String(cause))
  }
  finally {
    if (version===overviewVersion) {
      readingOverview=false
      lastOverviewRequest=Date.now()
      if (read(overviewLoading)) set(overviewLoading,false)
      reconcileOperatorSelection()
    }
  }
}
let inventoryVersion = 0
let lastInventoryAt = 0
function freshnessChanged(from:number, now:number) {
  const crossed=(at:number)=>from<at && at<=now
  const selected=read(selectedProject)
  const inventoryState=read(inventory)
  const scopes=new Set(inventoryState?.projects.filter(p=>p.local && !p.hidden && p.kind==='git' &&
    (!selected || p.id===selected)).map(p=>p.id))
  const localSessions=inventoryState?.nativeSessions?.filter(s=>s.local && s.branch && s.state!=='done' && scopes.has(s.projectId)) ?? []
  const rosterVisible=!read(drawer)
  const minuteChanged=(finish:number|undefined)=>{
    const status=etaStatus(finish,from)
    return status!==etaStatus(finish,now) || finish!==undefined && status==='current' &&
      Math.ceil((finish-from)/60_000)!==Math.ceil((finish-now)/60_000)
  }
  const rangeChanged=(range:{etaLow?:number;etaHigh?:number}|undefined)=>{
    const {etaLow,etaHigh}=range ?? {}
    return !!etaLow && !!etaHigh && etaHigh>=etaLow && etaHigh>from && (crossed(etaHigh) ||
      Math.round(Math.max(0,etaLow-from)/60_000)!==Math.round(Math.max(0,etaLow-now)/60_000) ||
      Math.round((etaHigh-from)/60_000)!==Math.round((etaHigh-now)/60_000))
  }
  const windowChanged=(window:{eta:number;samples:number;etaLow?:number;etaHigh?:number}|undefined,start?:number)=>
    !!window && (minuteChanged(window.eta) || etaStatus(window.eta,now)==='current' &&
      (rangeChanged(window) || start!==undefined &&
        estimatedTimeRemaining(start,window.eta,window.samples,from)!==estimatedTimeRemaining(start,window.eta,window.samples,now)))
  const turnChanged=(turn:unknown,range?:{etaLow:number;etaHigh:number})=>{
    const before=freshForecast(turn,from), after=freshForecast(turn,now)
    return before!==after || !!after && (minuteChanged(after.finishAt) || rangeChanged(range) ||
      turnPercentRemaining(after,from)!==turnPercentRemaining(after,now))
  }
  const tasksChanged=(tasks:DashboardTask[])=>tasks.some(({effort,eta})=>effort &&
    (crossed(effort.observedAt) || crossed(effort.observedAt+15*60_000) ||
      (eta && (crossed(eta) || crossed(effort.observedAt+5*60_000)))))
  const claimsChanged=(claims:OverviewProject['claims'])=>claims.some(claim=>crossed(claim.expiresAt) ||
    crossed(claim.heartbeatAt) || crossed(claim.heartbeatAt+15*60_000))
  function issueTimesChanged(activity:RepositoryActivity|undefined,projectId:string) {
    if (!activity || !rosterVisible || !hasGoalEvidence(activity)) return false
    const fresh=goalEvidenceFresh(activity,now)
    const expiry=goalEvidenceFresh(activity,from)!==fresh
    if (!expiry && !fresh) return false
    const changed=new Set<number>()
    const changedHeads=new Set<string>()
    const firstPrHeads=new Set<string>()
    const repository=activity.repository.toLowerCase()
    for (const prediction of activity.prePrPredictions ?? [])
      if (expiry || Math.round((prediction.eta-from)/60_000)!==Math.round((prediction.eta-now)/60_000)) changed.add(prediction.issue)
    if (expiry) for (const issue of activity.closedIssues ?? []) changed.add(issue.number)
    for (const issue of [...activity.issues,...(activity.branchEvidence?.issues ?? [])]) {
      if (expiry && (issue.subIssues || issue.goalEta) || issue.subIssues?.eta && crossed(issue.subIssues.eta) ||
          minuteChanged(issue.goalEta)) changed.add(issue.number)
    }
    const pulls=[...activity.pulls,...(activity.branchEvidence?.pulls ?? [])].filter(pr=>!pr.merged &&
      pr.headRefName && pr.headRepository?.toLowerCase()===repository)
    const openHeads=new Set(pulls.map(pr=>pr.headRefName))
    const pullChanged=(pr:typeof pulls[number])=>expiry || windowChanged(pr.goalForecast) ||
      windowChanged(pr.goalForecastRange,pr.goalForecastRange?.issueStartedAt) ||
      windowChanged(pr.prMergeForecast,pr.prMergeForecast?.prOpenedAt) || !!pr.branchIssue && changed.has(pr.branchIssue)
    for (const pr of pulls) {
      if (pr.headRefName && pullChanged(pr)) changedHeads.add(pr.headRefName)
    }
    for (const prediction of activity.firstPrForecasts ?? []) {
      if (openHeads.has(prediction.branch)) continue
      const evidenceFresh=(at:number)=>prediction.observedAt<=at && at-prediction.observedAt<branchFreshFor
      if (expiry && evidenceFresh(from) || evidenceFresh(from)!==evidenceFresh(now) ||
          evidenceFresh(now) && windowChanged(prediction,prediction.startedAt)) firstPrHeads.add(JSON.stringify([prediction.projectId,prediction.branch]))
    }
    for (const session of localSessions) {
      if (!session.branch || !selected && session.state!=='working') continue
      const linked=session.linkedIssue
      if (linked && linked.repository.toLowerCase()!==repository) continue
      if (linked && changed.has(linked.number)) return true
      if (projectId!==session.projectId && !read(overview)?.projects.some(p=>p.projectId===session.projectId &&
          p.repository.toLowerCase()===repository)) continue
      const linkedPR=session.linkedPR
      if (linkedPR===undefined) {
        if (changedHeads.has(session.branch) || firstPrHeads.has(JSON.stringify([session.projectId,session.branch]))) return true
      } else if (activity.verifiedLinkedPulls?.some(entry=>entry.projectId===session.projectId &&
          entry.workspaceId===session.workspaceId && entry.branch===session.branch && entry.pull.number===linkedPR &&
          !entry.pull.merged && entry.pull.headRefName===session.branch && entry.pull.headRepository?.toLowerCase()===repository &&
          pullChanged(entry.pull))) return true
    }
    function sharedChanged(claims:OverviewProject['claims'],stations:OverviewProject['stations']) {
      return claims.some(c=>c.expiresAt>now && (changed.has(c.issue) || c.branch && changedHeads.has(c.branch))) ||
        stations.some(s=>s.name && s.at<=now && now-s.at<branchFreshFor &&
          s.branches?.some(b=>(selected || !b.state) && (b.issue && changed.has(b.issue) || changedHeads.has(b.branch))))
    }
    for (const project of read(overview)?.projects ?? []) {
      if ((!selected || selected===project.projectId) && project.repository.toLowerCase()===repository && sharedChanged(project.claims,project.stations)) return true
    }
    return data && (!selected || data.repositoryId===selected) && repositoryOrigin(data)===repository &&
      sharedChanged(data.ledger?.claims ?? [],data.presence?.rows ?? [])
  }
  const stationsChanged=(stations:OverviewProject['stations'])=>stations.some(station=>crossed(station.at+30*60_000) ||
    (station.branches?.length && (crossed(station.at+branchFreshFor) || rosterVisible && !!station.name &&
      station.at<=now && now-station.at<branchFreshFor &&
      station.branches.some(b=>!b.state && b.forecast && b.forecast.observedAt<=station.at && turnChanged(b.forecast)))))
  const data=read(snapshot)
  const projects=read(overview)?.projects ?? []
  if (rosterVisible && localSessions.some(s=>s.state==='working' &&
      !(data?.status==='Paused' && data.repositoryId===s.projectId) && turnChanged(s.forecast,s.forecastRange))) return true
  const latest=read(repositoryRead)
  if (selected && latest?.projectId===selected && (issueTimesChanged(latest.activity,selected) ||
      rosterVisible && latest.activity && deliveryChanged(latest.activity,from,now))) return true
  if (data && (!selected || data.repositoryId===selected) && (tasksChanged(data.tasks) ||
      claimsChanged(data.ledger?.claims ?? []) || stationsChanged(data.presence?.rows ?? []))) return true
  const selectedOrigin=projects.find(p=>p.projectId===selected)?.repository.toLowerCase()
  return projects.some(p=>(!selected || p.projectId===selected) &&
    (tasksChanged(p.tasks) || claimsChanged(p.claims) || stationsChanged(p.stations)) ||
    (!selected || p.projectId===selected || p.repository.toLowerCase()===selectedOrigin) &&
    issueTimesChanged(p.repositoryActivity,p.projectId))
}
function inventoryUpdate(value: ProjectInventory) {
  inventoryVersion++
  const selected=read(selectedProject)
  const previous=read(inventory)
  const before=previous?.projects.find(p=>p.id===selected)
  const after=value.projects.find(p=>p.id===selected)
  if (eligibleRepository(before) && !eligibleRepository(after)) resetDelivery()
  // Keep inspect-only registrations scoped through outages. A live observation
  // can update a name or server without changing the selected ID.
  if (after) {
    const inspectOnly=inspectionEntry(after)
    const selection=read(projectSelection)
    if (selection?.offlineSiblings || !samePayload(selection?.inspectOnly,inspectOnly)) set(projectSelection,{id:after.id,inspectOnly})
  } else if (before && inspectionEntry(before) && previous) {
    // A surviving alias may be promoted when the old primary goes offline.
    const group=before.pickerAliasOf ?? before.id
    const siblings=previous.projects.filter(p=>p.id!==before.id && (p.pickerAliasOf ?? p.id)===group)
    if (siblings.length) set(projectSelection,{id:before.id,inspectOnly:before,offlineSiblings:new Set(siblings.map(p=>p.id))})
  }
  const now=Date.now()
  const stationVisible=(sample:ProjectInventory|null,at:number)=>!!sample?.localStation &&
    sample.localStation.at<=at && at-sample.localStation.at<30*60_000
  // Keep the latest host heartbeat for expiry checks without repainting the same connected workstation.
  const prior=previous?.localStation && value.localStation
    ? {...previous,localStation:{...previous.localStation,at:value.localStation.at}} : previous
  inventoryStore.replace(value,panelVisible() && (!samePayload(prior,value) || !!freshnessChanged(lastInventoryAt,now) ||
    stationVisible(previous,lastInventoryAt)!==stationVisible(value,now)))
  lastInventoryAt=now
  if (read(inventoryError)) set(inventoryError,'')
  const followup=observationsStarted && selected && (eligibleRepository(before)!==eligibleRepository(after) ||
    !!before?.sharedServer!==!!after?.sharedServer)
    ? refreshRepository(selected) : undefined
  syncFocusedProject?.()
  reconcileOperatorSelection()
  return followup
}
let inventoryPending:Promise<void>|undefined
function refreshInventory(announce=true,fresh=false):Promise<void>|undefined {
  if (!panelVisible()) return
  if (inventoryPending) {
    if (!fresh) return inventoryPending
    const generation=panelVersion
    return inventoryPending.then(()=>{if (generation===panelVersion) return refreshInventory(announce,true)})
  }
  const pending=readInventory(announce,fresh).finally(()=>{if (inventoryPending===pending) inventoryPending=undefined})
  inventoryPending=pending
  return pending
}
async function readInventory(announce:boolean,fresh:boolean) {
  const version = inventoryVersion
  const generation = panelVersion
  if (announce) set(inventoryLoading,true)
  try {
    const value = fresh ? await plugin.request('dashboard.inventory',{refresh:true}) : await plugin.request('dashboard.inventory')
    if (version === inventoryVersion) await inventoryUpdate(value)
  } catch (cause) {
    if (version === inventoryVersion) {
      inventoryUpdate({partial:true,directoryPartial:true,projects:[]})
      set(inventoryError,cause instanceof Error ? cause.message : String(cause))
    }
  } finally { if (announce && generation===panelVersion) set(inventoryLoading,false) }
}
function refreshManually() {
  if (!panelVisible()) return
  const projectId=read(selectedProject)
  const active=read(manualRefresh)
  if (active?.projectId===projectId) return active.done
  const directory=refreshInventory(false,true)
  const reads=[directory]
  if (read(projectSelection)?.inspectOnly?.sharedServer) {
    const version=repositoryVersion
    reads.push(Promise.resolve(directory).then(()=>{
      if (version===repositoryVersion && projectId===read(selectedProject)) return refreshRepository(projectId,false,true)
    }))
  }
  if (!read(projectSelection)?.inspectOnly) reads.push(refreshOverview(true),refreshRepository(projectId,false,true),request(undefined,undefined,true))
  const done=Promise.allSettled(reads).then(()=>{
    if (read(manualRefresh)?.done===done) set(manualRefresh,null)
  })
  set(manualRefresh,{projectId,done})
  return done
}
const snapshotStore=observations<DashboardSnapshot>()
const snapshot=snapshotStore.value
function snapshotContent(data:DashboardSnapshot) {
  const showLedgerTime=read(selectedProject)===data.repositoryId && read(drawer)==='activity'
  return {...data,revision:undefined,discoveryAt:undefined,
    presence:data.presence && {...data.presence,membership:data.presence.membership?.complete},
    ledger:data.ledger && {...data.ledger,observedAt:showLedgerTime ? data.ledger.observedAt : !!data.ledger.observedAt},
    readiness:data.readiness.map(row=>row.label==='Last GitHub scan' && row.ready ? {...row,detail:''} : row)}
}
// Scan times decide which identity, task, claim and station records are shown.
// Compare the same resolved records used by the view when those clocks move.
function workflowContent(data:DashboardSnapshot|null,report:Overview|null) {
  if (!data || !report) return null
  if (newerRepository(data,report)) return 'superseded'
  const shared=report.projects.find(p=>matchesProject(data,p))
  if (!shared) return data.repositoryId && rosterProject(data,report)
  const at=report.observedAt
  const {ledger,stations}=observedTeam(data,shared,at)
  return {tasks:projectTasks(data,shared,at),workTasksComplete:queueTasksComplete(data,shared,at),complete:completeRows(data,shared,at),stations,
    ledger:ledger && {...ledger,observedAt:!!ledger.observedAt}}
}
const error = atom('')
const busy = atom(false)
const stopping = atom(false)
const draft = atom<{ key: string; title: string; body: string } | null>(null)
const issueTemplate = '## Outcome\n\n\n## Acceptance criteria\n\n- \n\n## Scope and constraints\n\n'
const intake = atom<{ key:string; number:string; preview?:IssuePreview; confirmed?:boolean } | null>(null)
const receipt = atom<{ key: string; number: number } | null>(null)
function scope(repo: TaskRepository) { return JSON.stringify([repo.projectId, repo.fullName, repo.nodeId]) }
function githubLink(repo: TaskRepository, kind: 'issues' | 'pull', number: string) {
  if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo.fullName) || !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number))) return undefined
  return 'https://github.com/' + repo.fullName + '/' + kind + '/' + number
}
function sameTarget(repository: TaskRepository) {
  const current=read(snapshot)
  const target=current?.issueRepository
  return read(selectedProject) === repository.projectId && !!target && !newerRepository(current,read(overview)) && scope(target) === scope(repository)
}

let operatorPanel:PanelContext|null=null
let binding:{id:string; target:string; cleared:Promise<boolean>}|null=null
let selectionNumber=0
let openGeneration=0
const openIntent=atom<OperatorIntent|null>(null)
const completedToken=atom<string|null>(null)
const sharingPrompt=atom<string|null>(null)

function operatorRepository() {
  const id=read(selectedProject)
  const data=read(snapshot)
  if (!id || data?.repositoryId!==id || !eligibleRepository(read(inventory)?.projects.find(p=>p.id===id))) return
  const repo=data.onboarded ? data.issueRepository : data.operatorRepository
  if (!repo || repo.projectId!==id || !repo.nodeId || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo.fullName) ||
      newerRepository(data,read(overview))) return
  const origin=repo.fullName.toLowerCase()
  const observed=read(repositoryRead)
  const sources=[data.observedRepository,data.readiness.find(r=>r.label==='GitHub origin' && r.ready)?.detail,
    observed?.projectId===id ? observed.activity?.repository : undefined]
  if (sources.some(name=>name && name.toLowerCase()!==origin)) return
  return repo
}

function resetOperatorSelection() {
  openGeneration++
  if (read(sharingPrompt)) set(sharingPrompt,null)
  if (read(openIntent)) {
    set(openIntent,null)
    set(drawer,null)
  }
  // This identifies the selection across panel instances. The worker issues the private command token.
  const id=globalThis.crypto?.randomUUID?.() ?? [Date.now(),++selectionNumber,Math.random()].join('-')
  binding={id,target:'',cleared:plugin.request('operator.selection',{binding:id,repository:null}).then(()=>true,()=>false)}
}

function reconcileOperatorSelection() {
  if (!operatorPanel || !binding || operatorPanel.signal.aborted) return
  const prompt=read(sharingPrompt)
  const presence=prompt && selectedPresence()
  if (prompt && (!presence || scope(presence.target)!==prompt)) set(sharingPrompt,null)
  const repository=operatorRepository()
  const target=repository ? scope(repository) : ''
  if (binding.target===target) return
  if (binding.target) resetOperatorSelection()
  if (!repository) return
  const registration=binding
  registration.target=target
  void registration.cleared.then(async cleared=>{
    if (!cleared || binding!==registration || registration.target!==target) return
    try { await plugin.request('operator.selection',{binding:registration.id,repository}) }
    catch { /* A new selection can register again after a worker restart. */ }
  })
}

function matchesIntent(intent:OperatorIntent) {
  if (!operatorPanel || operatorPanel.signal.aborted || !read(operatorPanel.visible) || !binding || !intent?.repository ||
      !intent.token || intent.binding!==binding.id || !Number.isFinite(intent.expiresAt) || intent.expiresAt<=Date.now()) return false
  const repo=operatorRepository()
  return !!repo && binding.target===scope(repo) && scope(intent.repository)===binding.target
}
function currentIntent(intent:OperatorIntent) {
  return read(openIntent)?.token===intent.token && matchesIntent(intent)
}
async function openOperator(intent:OperatorIntent) {
  if (!matchesIntent(intent) || read(busy) || read(stopping)) return
  const generation=++openGeneration
  let accepted=false
  try { accepted=await plugin.request('operator.accept',intent) }
  catch { return }
  if (!accepted || generation!==openGeneration || !matchesIntent(intent) || read(busy) || read(stopping)) return
  set(draft,null)
  set(intake,null)
  set(receipt,null)
  set(studioReport,null)
  set(completedToken,null)
  set(error,'')
  set(openIntent,intent)
  set(drawer,intent.kind)
}

async function operatorRequest(intent:OperatorIntent, perform:()=>Promise<void>) {
  if (!currentIntent(intent) || read(completedToken)===intent.token || read(busy) || read(stopping)) return
  const version=panelVersion
  set(busy,true)
  set(error,'')
  try { await perform() }
  catch (cause) { if (currentIntent(intent)) set(error,cause instanceof Error ? cause.message : String(cause)) }
  finally { if (version===panelVersion) set(busy,false) }
}
function confirmOperator(intent:OperatorIntent, options:Omit<OperatorConfirmation,'intent'>={}) {
  return operatorRequest(intent,async()=>{
    const next=await plugin.request('operator.confirm',{intent,...options})
    if (!currentIntent(intent)) return
    set(completedToken,intent.token)
    receive(next)
    if (read(openIntent)?.token===intent.token) {
      resetOperatorSelection()
      reconcileOperatorSelection()
    }
  })
}
function issueSubmit(intent:OperatorIntent) {
  const repository=intent.repository
  const current = read(draft)
  if (!current?.title.trim() || current.key !== scope(repository)) return
  return operatorRequest(intent,async()=>{
    const result = await plugin.request('dashboard.createIssue', { intent,repository, title: current.title, body: current.body })
    if (!currentIntent(intent)) return
    set(completedToken,intent.token)
    set(receipt, { key: current.key, number: result.number })
    set(draft, null)
  })
}
async function openWorkspace(repository: TaskRepository, taskId: string) {
  if (!sameTarget(repository)) return
  try { await plugin.request('dashboard.openWorkspace', { repository, taskId }) }
  catch (cause) { set(error, cause instanceof Error ? cause.message : String(cause)) }
}
function creationForm(intent:OperatorIntent, pending: boolean) {
  const repo=intent.repository
  const key = scope(repo)
  const current = read(draft)
  const value = current?.key === key ? current : { key, title: '', body: issueTemplate }
  const created = read(receipt)
  return <Card title="Create task"><Stack gap="xs">
    <Text muted>Creates an issue in {repo.fullName}. Preview the issue to designate it ready.</Text>
    <Input label="Issue title" value={value.title} maxLength={256} disabled={pending}
      onChange={title => set(draft, { ...value, title })} />
    <Textarea rows={8} label="Description" value={value.body} maxLength={8000} disabled={pending}
      onChange={body => set(draft, { ...value, body })} />
    <Button disabled={pending || !value.title.trim()} onPress={() => issueSubmit(intent)}>Create issue</Button>
    {created?.key === key && <Link href={githubLink(repo, 'issues', String(created.number))}>{'Open created issue #' + created.number}</Link>}
  </Stack></Card>
}
function intakeForm(intent:OperatorIntent, pending: boolean) {
  const repo=intent.repository
  const key = scope(repo)
  const current = read(intake)
  const form = current?.key === key ? current : {key, number:''}
  const preview = form.preview
  async function submit(confirm: boolean) {
    const issueNumber = Number(form.number)
    if (!/^[1-9]\d*$/.test(form.number) || !Number.isSafeInteger(issueNumber)) return
    await operatorRequest(intent,async()=>{
      set(intake,{key,number:form.number})
      if (confirm && preview) {
        await plugin.request('dashboard.confirmReady',{intent,repository:repo,issueNumber,digest:preview.digest})
        if (!currentIntent(intent)) return
        set(completedToken,intent.token)
        set(intake,{key,number:form.number,confirmed:true})
      } else {
        const result = await plugin.request('dashboard.previewIssue',{repository:repo,issueNumber})
        if (currentIntent(intent)) set(intake,{key,number:form.number,preview:result})
      }
    })
  }
  return <Card title="Designate an issue ready"><Stack gap="xs">
    <Input label="Open issue number" value={form.number} maxLength={16} disabled={pending}
      onChange={number => set(intake,{key,number})}/>
    <Button disabled={pending || !/^[1-9]\d*$/.test(form.number)} onPress={() => submit(false)}>Preview issue</Button>
    {preview && <Stack gap="xs">
      <Text>{repo.fullName} #{preview.issueNumber}</Text>
      <Text weight="semibold">Full title</Text><Code block>{preview.title}</Code>
      <Text weight="semibold">Full description</Text>{preview.body ? <Code block>{preview.body}</Code> : <Text muted>Empty description</Text>}
      <Text>Revision SHA-256</Text><Code block>{preview.digest}</Code>
      {preview.alreadyDesignated ? <Text>Already designated ready.</Text> : <Stack gap="xs">
        <Text>Confirming records this revision and applies {preview.readyLabel} as {preview.maintainer}.</Text>
        <Button disabled={pending} onPress={() => submit(true)}>Confirm ready designation</Button>
      </Stack>}
    </Stack>}
    {form.confirmed && <Text>{'Ready designation confirmed for #' + form.number}</Text>}
  </Stack></Card>
}
const modeLabels: Record<AutomationMode, string> = { observe: 'Manual', assisted: 'Supervised', automatic: 'Autonomous' }
const controlLabels = {
  finishOnboarding: 'Finish setup', start: 'Start', pause: 'Pause', emergencyStop: 'Emergency stop'
}

function receive(next: DashboardSnapshot) {
  const current=read(snapshot)
  if (current && next.revision<current.revision) return
  const report=read(overview)
  snapshotStore.replace(next,panelVisible() && (!current || !samePayload(snapshotContent(current),snapshotContent(next)) ||
    !samePayload(workflowContent(current,report),workflowContent(next,report))))
  let followup:Promise<void>|undefined
  if (next.repositoryId && next.repositoryId===read(selectedProject)) {
    const cachedOrigin=read(repositoryRead)?.activity?.repository.toLowerCase()
    const nextOrigin=repositoryOrigin(next)
    const sameProject=current?.repositoryId===next.repositoryId
    const previousOrigin=sameProject ? repositoryOrigin(current) : undefined
    const changedNode=sameProject && !!current.issueRepository && current.issueRepository.nodeId!==next.issueRepository?.nodeId
    const changedOrigin=previousOrigin!==nextOrigin && (!nextOrigin || nextOrigin!==cachedOrigin)
    if (observationsStarted && (changedNode || changedOrigin)) {
      followup=refreshRepository(next.repositoryId,true)
    }
  }
  reconcileOperatorSelection()
  void alignSelectedProfile()
  return followup
}

function repositoryOrigin(data:DashboardSnapshot) {
  return (repositoryOf(data) ?? data.readiness.find(item=>item.label==='GitHub origin' && item.ready)?.detail)?.toLowerCase()
}

function canStopProject(id:string) {
  const project=read(inventory)?.projects.find(p=>p.id===id)
  const inspection=read(projectSelection)?.inspectOnly
  if (inspection?.readOnly) return eligibleRepository(project) && project?.id!==inspection.id
  return !inspectionEntry(project) && id!==inspection?.id
}

async function request(action?: Extract<DashboardAction,{type:'emergencyStop'|'selectRepository'|'task'}>, expectedProject?: string | null,fresh=false) {
  if (!action && !panelVisible()) return
  const isStop = action?.type === 'emergencyStop'
  if (isStop && (!action.projectId || action.projectId!==read(snapshot)?.repositoryId || !canStopProject(action.projectId))) return
  if (action && !isStop && action.type !== 'selectRepository' &&
      (!expectedProject || read(projectSelection)?.inspectOnly || expectedProject !== read(selectedProject) || expectedProject !== read(snapshot)?.repositoryId ||
        newerRepository(read(snapshot),read(overview)))) return
  const pending = isStop ? stopping : busy
  if (read(pending) || (!isStop && read(stopping))) return
  const version=panelVersion
  if (action) set(pending, true)
  if (read(error)) set(error, '')
  try {
    const answer = action ? await plugin.request('dashboard.action', action) : await plugin.request('dashboard.get',fresh?{refresh:true}:{})
    if (version===panelVersion) await receive(answer)
  } catch (cause) {
    if (version===panelVersion && (action?.type!=='selectRepository' || action.repositoryId===read(selectedProject)))
      set(error, cause instanceof Error ? cause.message : String(cause))
  } finally {
    if (action && version===panelVersion) {
      set(pending, false)
      void alignSelectedProfile()
    }
  }
}

function followWorkspace(ctx:PanelContext, initialVersion:number, settled:()=>void) {
  type FocusChange={workspaceId:string|null|undefined;version:number;switched:boolean}
  let pending:FocusChange|undefined
  let lastWorkspace:string|null|undefined
  let focused:string|null|undefined
  let shown:string|null|undefined
  let lookingUp=false
  let selectionAtRead=initialVersion
  function sync() {
    const directory=read(inventory)
    if (ctx.signal.aborted || !panelVisible() || !directory || focused===undefined || pending) return
    const entry=directory.projects.find(p=>p.id===focused)
    if (focused && !entry && directory.directoryPartial && shown===focused) return
    const id=entry && !entry.hidden ? entry.id : null
    if (read(focusedProject)!==id) set(focusedProject,id)
    if (shown===id) return
    shown=id
    if (selectionAtRead===returnVersion && read(selectedProject)!==id) {
      displayProject(id)
      pendingProfile=id
      void alignSelectedProfile()
    }
  }
  function accept(project:string|null,change:FocusChange) {
    if (focused===project) {sync();return}
    const first=focused===undefined && !change.switched
    selectionAtRead=first ? initialVersion : change.version
    if (!first && !change.switched && change.version===returnVersion) selectionAtRead=++returnVersion
    focused=project
    shown=undefined
    sync()
    if (project && panelVisible() && read(inventory) && !read(inventory)?.projects.some(p=>p.id===project)) void refreshInventory()
  }
  async function resolvePending() {
    if (lookingUp || !pending || ctx.signal.aborted || !panelVisible()) return
    lookingUp=true
    try {
      while (pending && !ctx.signal.aborted && panelVisible()) {
        const change:FocusChange=pending
        let project:string|null
        try {
          project=await plugin.request('dashboard.workspaceProject',change.workspaceId ? {workspaceId:change.workspaceId} : {})
        } catch {
          if (pending!==change) continue
          // Resolve the current context on the next inventory wake, keeping the original selection fence.
          lastWorkspace=undefined
          change.workspaceId=undefined
          return
        }
        if (ctx.signal.aborted || !panelVisible()) return
        if (pending!==change) continue
        pending=undefined
        accept(project,change)
      }
    } finally {
      lookingUp=false
      settled()
    }
  }
  async function observe(workspaceId:string|null|undefined) {
    // Terminal changes may omit the workspace ID. Keep only the latest event behind an active read.
    if (ctx.signal.aborted || (workspaceId!==undefined && lastWorkspace===workspaceId)) return
    const switched=lastWorkspace!==undefined && workspaceId!==undefined && lastWorkspace!==workspaceId
    lastWorkspace=workspaceId
    const following=selectionAtRead===returnVersion
    const version=switched ? ++returnVersion : returnVersion
    if (following) selectionAtRead=version
    const change={workspaceId,switched,version}
    if (workspaceId===null) {
      pending=undefined
      accept(null,change)
      return
    }
    pending=change
    await resolvePending()
  }
  syncFocusedProject=()=>{
    if (pending) void resolvePending()
    else sync()
  }
  let initial:Promise<void>|undefined
  ctx.subscriptions.push(on('workspace.changed',({context})=>{ initial=observe(context===null ? null : context.workspaceId) }))
  // Some panel mounts attach to a host that already has a workspace open.
  return {ready:initial ?? observe(undefined),get resolving(){return lookingUp}}
}

export function setup(ctx: PanelContext) {
  panelVersion++
  operatorPanel=ctx
  lastVisibleTree=undefined
  inventoryVersion++
  readingRepository=false
  readingOverview=false
  observationsStarted=false
  inventoryPending=undefined
  set(manualRefresh,null)
  overviewScope=undefined
  loadedOverviewScope=undefined
  overviewVersion++
  set(overviewLoading,false)
  inventoryStore.replace(null)
  set(inventoryLoading,false)
  set(inventoryError,'')
  overviewStore.replace(null)
  set(overviewError,'')
  snapshotStore.replace(null)
  set(busy,false)
  set(stopping,false)
  set(projectSelection,null)
  resetDelivery()
  set(focusedProject,null)
  pendingProfile=null
  repositoryVersion++
  repositoryStore.replace(null)
  resetRepositoryView()
  resetBranchPage()
  resetTimelineActions()
  set(projectMenu,null)
  set(drawer,null)
  let focus:ReturnType<typeof followWorkspace>|undefined
  let refreshAfterFocus=false
  function refreshDue() {
    if (ctx.signal.aborted || ctx!==operatorPanel || !panelVisible()) return
    if (!observationsStarted) { start();return }
    if (focus?.resolving) {refreshAfterFocus=true;return}
    refreshAfterFocus=false
    const now=Date.now()
    const interval=refreshInterval(now)
    if (!readingOverview && (overviewScope!==read(selectedProject) || now-lastOverviewRequest >= (read(overviewError)?idleRefreshMs:interval))) void refreshOverview()
    const selected=read(selectedProject)
    const latest=read(repositoryRead)
    const project=read(inventory)?.projects.find(p=>p.id===selected)
    if (selected && project?.sharedServer && !readingRepository &&
        (!latest || latest.loading || now-lastRepositoryRead>=activeRefreshMs)) void refreshRepository(selected)
    if (selected && eligibleRepository(project) && !readingRepository &&
        (!latest || latest.loading || now-lastRepositoryRead >= (latest.failure ? idleRefreshMs : interval))) void refreshRepository(selected)
  }
  let waking=false
  async function wake() {
    if (waking || ctx.signal.aborted || ctx!==operatorPanel || !panelVisible()) return
    if (!observationsStarted) { start();return }
    waking=true
    try { await refreshInventory(false); refreshDue() }
    finally { waking=false }
  }
  ctx.subscriptions.push(plugin.on('operator.open',openOperator),plugin.on('dashboard.changed', receive),
    plugin.on('dashboard.inventoryWake',wake),plugin.on('dashboard.inventoryChanged',value=>{
      inventoryUpdate(value)
      refreshDue()
    }))
  resetOperatorSelection()
  set(taskPage,0)
  const version=++returnVersion
  let returning:Promise<TasksReturnResult|null>|undefined
  let starting=false
  function start() {
    if (ctx!==operatorPanel || starting || observationsStarted || !panelVisible()) return
    starting=true
    const directory=refreshInventory()
    focus ??= followWorkspace(ctx,version,()=>{if (refreshAfterFocus) refreshDue()})
    returning ??= plugin.request('dashboard.takeTasksReturn').catch(()=>null)
    void request()
    void Promise.all([returning,directory,focus.ready]).then(([back])=>{
      if (ctx.signal.aborted || operatorPanel!==ctx) return
      starting=false
      if (observationsStarted || !panelVisible()) return
      observationsStarted=true
      const restored=back && version===returnVersion && Date.now()<back.expiresAt &&
        eligibleRepository(read(inventory)?.projects.find(p=>p.id===back.target.projectId)) &&
        matchesTasksReturn(back.activity,back.target,back.issueContinuation,back.mergedContinuation)
      if (!back || !restored) {
        void refreshOverview()
        void refreshRepository(read(selectedProject))
        void alignSelectedProfile()
        return
      }
      const {target,activity}=back
      returnVersion++ // A restored item wins over the initial workspace observation.
      if (target.surface==='all') {
        displayProject(null,false)
        void refreshOverview()
        void refreshRepository(null)
        const kind=target.group==='issues'?'issue':'pr'
        set(taskPage,target.page)
        set(expandedTask,target.repository.toLowerCase()+(kind==='issue'?'/issues/':'/pull/')+target.number)
        void inspectTimelineAgent({projectId:target.projectId,repository:target.repository,number:target.number,kind})
        return
      }
      displayProject(target.projectId,false)
      void refreshOverview()
      lastRepositoryRead=Date.now()
      repositoryVersion++
      readingRepository=false
      repositoryStore.replace({projectId:target.projectId,activity,loading:false})
      restoreRepositoryView(target,activity,back.issueContinuation,back.mergedContinuation)
    })
  }
  awaitingReveal=!panelVisible()
  resumePanel=()=>{
    if (operatorPanel!==ctx || !panelVisible()) return
    // Resolve the last workspace change buffered while hidden before
    // scheduling any due reads for the previous project.
    if (observationsStarted) syncFocusedProject?.()
    refreshDue()
  }
  start()
  return ()=>{
    if (operatorPanel!==ctx) return
    resumePanel=undefined
    set(manualRefresh,null)
    syncFocusedProject=undefined
    pendingProfile=null
    const prior=binding
    operatorPanel=null
    lastVisibleTree=undefined
    binding=null
    openGeneration++
    panelVersion++
    repositoryVersion++
    overviewVersion++
    inventoryVersion++
    if (prior) void plugin.request('operator.selection',{binding:prior.id,repository:null}).catch(()=>{})
  }
}

function taskCard(project: string | null, task: DashboardTask, pending: boolean, repo?: TaskRepository, canOpenWorkspace?: boolean) {
  const issueLink = repo && githubLink(repo, 'issues', task.issue.replace(/^#/, ''))
  const prNumber = task.pr?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/i)
  const prLink = repo && prNumber?.[1].toLowerCase() === repo.fullName.toLowerCase() && githubLink(repo, 'pull', prNumber[2])
  return <Stack key={task.id} gap="xs">
      {task.role && <Text>Assigned role · {task.role}</Text>}
      {task.agent && <Text>Agent · {task.agent}</Text>}
      {task.workspace && <Text>Workspace · {task.workspace}</Text>}
      {task.pr && !prLink && <Text>Pull request · {task.pr}</Text>}
      <Text>Dependencies · {task.dependencies.join(', ') || 'None'}</Text>
      <Text>Validation · {task.validation}</Text>
      <Text>Retries · {task.retries}</Text>
      {task.activity.map((item, i) => <Text key={i} muted>{item}</Text>)}
      <Row wrap>
        {issueLink && <Link href={issueLink}>Open issue</Link>}
        {prLink && <Link href={prLink}>Open pull request</Link>}
        {repo && canOpenWorkspace && task.workspace && <Button disabled={pending} onPress={() => openWorkspace(repo, task.id)}>Open workspace</Button>}
      </Row>
      {task.actions.includes('approve') && task.head && <Text>Commit for approval · {task.head}</Text>}
      <Row wrap>{task.actions.map(action => <Button key={action} disabled={pending || (action === 'approve' && (!repo || !task.head))}
        onPress={() => {
          if (action === 'approve') {
            if (repo && task.head) return request({ type: 'task', action, taskId: task.id, expectedHead: task.head, repository: repo },project)
          } else return request({ type: 'task', action, taskId: task.id },project)
        }}>
        {action === 'queue' ? 'Resume' : action[0].toUpperCase() + action.slice(1)}
      </Button>)}</Row>
  </Stack>
}

const expandedTask = atom<string | null>(null)
type ProjectScreen = 'activity'|OperatorIntent['kind']
const drawer = atom<ProjectScreen|null>(null)
const taskPage = atom(0)
const studioReport = atom<{key:string; report:import('./studio').StudioReport} | null>(null)

function studioReadiness(intent:OperatorIntent, pending: boolean) {
  const repo=intent.repository
  const key = scope(repo)
  const result = read(studioReport)
  async function inspect() {
    await operatorRequest(intent,async()=>{
      set(studioReport,null)
      const report=await plugin.request('dashboard.studioReadiness',repo)
      if (currentIntent(intent)) set(studioReport,{key,report})
    })
  }
  return <Card title="Supervised rollout"><Stack gap="sm">
    <Button size="sm" disabled={pending} onPress={inspect}>Inspect studio readiness</Button>
    {result?.key === key && <Stack gap="sm">
      <Text muted>{result.report.repository} · {result.report.base} · {result.report.commit.slice(0,12)} · {result.report.viewer}</Text>
      {result.report.findings.map(f => <Stack key={f.label} gap="xs">
        <Row justify="between"><Text>{f.label}</Text><Badge tone={f.status === 'observed' ? 'success' : 'warning'}>{f.status}</Badge></Row>
        <Text muted>{f.detail}</Text>
      </Stack>)}
      {result.report.proposedConfig && <Stack gap="xs">
        <Text weight="semibold">Proposed .autopilot/config.json</Text>
        <Text muted>Add your actual required CI job names and submit this file through a reviewed pull request.</Text>
        <Code block>{result.report.proposedConfig}</Code>
      </Stack>}
      <Link href={'https://github.com/' + result.report.repository + '/labels'}>Manage {result.report.readyLabel} on GitHub</Link>
    </Stack>}
  </Stack></Card>
}

function glyph(src: string, size: number) {
  return <Box width={size} height={size} shrink={false}><Image src={src} size="full" fit="contain" alt=""/></Box>
}

// The components renderer preserves native title and tabindex on sanitized Markdown HTML.
function queueTitle(rows:ProjectQueueRow[],count:number,complete:boolean,observed:boolean) {
  if (!rows.length && complete) return 'No work is queued.'
  if (!observed) return 'Queue data unavailable.'
  const lines=[complete ? 'Project work queue' : 'At least '+count+' work items observed']
  let length=lines[0].length
  for (const [index,row] of rows.entries()) {
    const ref=row.pr ? 'PR #'+row.pr : row.issue ? 'Issue #'+row.issue : ''
    const title=row.title.replace(/\s+/g,' ').trim()
    const line=(index+1)+'. '+(ref && ref!==title ? ref+' ' : '')+title+' \u2014 '+row.state
    const escaped=line.replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    // Markdown documents are limited to 65,536 UTF-16 code units, including the markup.
    if (length+escaped.length>64_000) {
      lines.push((rows.length-index)+' more observed items')
      break
    }
    lines.push(escaped)
    length+=escaped.length+5
  }
  if (!complete && count>rows.length) lines.push('Details available for '+rows.length+' items.')
  return lines.join('&#10;')
}

function headlineMetric(label:string,value:string,caption?:string,title?:string) {
  const attributes=title ? ' title="'+title+'" tabindex="0"' : ''
  return <List><ListItem><Box gap="xs" minWidth={0}>
    <Markdown content={'<div'+attributes+'>'+label+'<h3>'+value+'</h3></div>'}/>
    {caption && <Text size="xs" muted>{caption}</Text>}
  </Box></ListItem></List>
}

function metricStrip(tasks:DashboardTask[],work:RepositoryWork,complete:boolean,visible:boolean,projectId:string,
    inventory:ProjectInventory|null,project:TeamProject|undefined,tasksComplete:boolean) {
  const activity=work.sources[0]?.activity
  const repository=activity?.repository ?? project?.repository
  const evidence=projectWorkEvidence(projectId,repository,activity?.base ?? project?.policy?.base,inventory,project)
  // Candidate intake failures have no managed run. A branch, claim or PR still provides independent work evidence.
  const managed=(project?.tasks ?? tasks).filter(t=>t.journal || t.state!=='Designation or dependencies require review')
  const rows=projectQueue({activity,tasks:managed,branchIssues:evidence.branchIssues,branches:evidence.branches})
  const depth=activity?.mergeQueueDepth
  const observedCount=Math.max(rows.length,activity?.openPullTotal ?? 0)
  const completeQueue=observedCount===rows.length && !!activity && (activity.queueCoverage ? activity.queueCoverage==='current' : !activity.partial) &&
    tasksComplete && evidence.branchesComplete && (depth===undefined || depth<=(activity.mergeQueueEntries?.length ?? 0) || activity.queueCoverage==='current')
  const observed=!!activity || rows.length>0 || tasksComplete || evidence.branchesComplete
  function number(count:number,exact:boolean,known:boolean) {
    return exact ? String(count) : known ? count+'+' : '\u2014'
  }
  const queued=number(observedCount,completeQueue,observed)
  const active=number(evidence.active,evidence.activeComplete,evidence.activeObserved)
  const totals=taskTotals(tasks)
  const partial=!complete || work.partial || !!work.unavailable || work.loading
  const reviewCount=totals.Review+work.totals.Review
  const reviewDisplay=!visible ? '\u2014' : partial ? reviewCount ? reviewCount+'+' : '\u2014' : String(reviewCount)
  const observedMerges=new Set(work.merged.map(row=>row.pr.number)).size
  const exactMerges=activity && mergedTotal(activity,observedMerges)
  const mergedDisplay=!visible ? '\u2014' : exactMerges!==undefined ? String(exactMerges) : observedMerges ? observedMerges+'+' : '\u2014'
  return <Grid minItemWidth="md" gap="xs">
    <Grid columns={2} gap="xs">
      {headlineMetric('Queued',queued,undefined,queueTitle(rows,observedCount,completeQueue,observed))}
      {headlineMetric('Active',active,evidence.activeComplete ? 'Working agents' : evidence.activeObserved ? 'Working agents observed' : 'Agent count unavailable')}
    </Grid>
    <Grid columns={2} gap="xs">
      {headlineMetric('Review',reviewDisplay)}
      {headlineMetric('Merged',mergedDisplay)}
    </Grid>
  </Grid>
}

const stageTones:Record<DashboardTask['stage'],Tone> = {
  queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',complete:'success',blocked:'danger'
}

type TeamProject=Pick<OverviewProject,'projectId'|'repository'|'claims'|'tasks'|'sources'|'localInstallation'|'localNameShared'|'stations'|'stationMembership'|'repositoryActivity'|'repositoryActivityStatus'|'policy'>

function connectedWorkstations(projects:TeamProject[]) {
  const now=Date.now()
  const fresh=(at:number)=>at<=now && now-at<30*60_000
  let local:RosterStation|undefined
  const localIds=new Set(projects.map(project=>project.localInstallation))
  localIds.add(read(snapshot)?.localInstallation)
  const peers=new Map<string,RosterStation>()
  // Clones can have an older overview of the same GitHub presence branch.
  const membership=new Map<string,{observedAt:number; ids:Set<string>}>()
  for (const project of projects) {
    const read=project.stationMembership
    const repo=project.repository.toLowerCase()
    const previous=membership.get(repo)
    if (read?.complete && (!previous || previous.observedAt<read.observedAt))
      membership.set(repo,{observedAt:read.observedAt,ids:new Set(project.stations.map(station=>station.id))})
  }
  // A newer report with zero branches supersedes an older report from another checkout of this repository.
  const reports=new Map<string,{project:TeamProject;station:Station}>()
  for (const project of projects) {
    for (const station of project.stations) {
      if (localIds.has(station.id)) {
        if (project.localNameShared && station.id===project.localInstallation && station.name && fresh(station.at) &&
            station.at>(local?.observedAt ?? 0)) {
          local={key:'local',title:station.name,state:'Connected',tone:'success',detail:'',observedAt:station.at}
        }
        continue
      }
      const repo=project.repository.toLowerCase()
      const latest=membership.get(repo)
      if (latest && (project.stationMembership?.observedAt ?? station.at)<latest.observedAt && !latest.ids.has(station.id)) continue
      const key=JSON.stringify([repo,station.id])
      const prior=reports.get(key)
      if (!prior || station.at>prior.station.at || (station.at===prior.station.at && station.branches && !prior.station.branches))
        reports.set(key,{project,station})
    }
  }
  for (const {project,station} of reports.values()) {
      if (!station.name || !fresh(station.at)) continue
      const peer=peers.get(station.id) ?? {key:station.id,title:station.name,state:'Connected',tone:'success',detail:''}
      if (station.at>=(peer.observedAt ?? 0)) {
        peer.title=station.name
        peer.observedAt=station.at
        peer.assigned=station.assigned
      }
      peer.counts ??=new Map()
      peer.counts.set(project.repository.toLowerCase(),{assigned:station.assigned,at:station.at,
        empty:station.branches?.length===0 && !station.branchesPartial})
      if (station.branches?.length && now-station.at<branchFreshFor) {
        const branches=station.branches.map(report=>({...report,projectId:project.projectId,at:station.at}))
        peer.branchReports=[...peer.branchReports ?? [],...branches]
      }
      peers.set(station.id,peer)
  }
  const rows=[...peers.values()].sort((a,b)=>a.title.localeCompare(b.title) || a.key.localeCompare(b.key))
  return local ? [local,...rows] : rows
}

function workstationGrid(rows:RosterStation[]) {
  if (!rows.length) return <Text size="sm" muted>No workstation reports yet.</Text>
  return <Grid columns={2} gap="sm">{rows.map(station=>
    <Box key={station.key} border radius="md" padding="sm" gap="xs" minWidth={0}>
      <Row gap="xs" align="start" justify="between">
        {glyph('assets/workstation.png',16)}
        <Badge tone="success">Connected</Badge>
      </Row>
      <Text weight="semibold" size="sm">{station.title}</Text>
    </Box>)}</Grid>
}

function teamSection(projects:TeamProject[], work:RepositoryWork, inventory:ProjectInventory|null, selected:string|null, pausedProject?:string) {
  const rows=connectedWorkstations(projects)
  const disclosure=presenceDisclosure()
  const people=contributors(work.sources.map(source=>source.activity))
  const source=projects.find(p=>p.projectId===selected)?.sources.stations
  const incomplete=source==='partial' || source==='unavailable' || !!read(overviewError)
  return <Stack key="project-team" gap="sm">
    <Row gap="xs" align="center" justify="between" wrap><Heading level={2}>Connected development team</Heading>
      {presenceButton()}</Row>
    {disclosure}
    {(rows.length>0 || !disclosure && !incomplete) && workstationGrid(rows)}
    {incomplete &&
      <Text size="xs" muted>{source==='partial' ? 'Some workstation reports could not be read.' : 'Peer workstation reports unavailable.'}</Text>}
    {selected && <><Separator/>{projectActiveBranches(rows,projects,inventory,selected,pausedProject)}</>}
    {people && <Collapsible key="contributors" title="GitHub contributors">{people}</Collapsible>}
  </Stack>
}

function freshWorkstationName() {
  const local=read(inventory)?.localStation
  return local?.name && local.at<=Date.now() && Date.now()-local.at<30*60_000 ? local.name : undefined
}

function teamOrigin(data:DashboardSnapshot) {
  return repositoryOrigin(data) ?? data.operatorRepository?.fullName.toLowerCase() ?? data.presence?.target.fullName.toLowerCase()
}

function selectedPresence() {
  const data=read(snapshot)
  const id=read(selectedProject)
  const presence=data?.presence
  if (!data || !presence || !id || data.repositoryId!==id || presence.target.projectId!==id || !presence.target.nodeId ||
      !eligibleRepository(read(inventory)?.projects.find(p=>p.id===id))) return
  const target=presence.target
  if ([data.issueRepository,data.operatorRepository].some(repo=>repo && scope(repo)!==scope(target))) return
  const observed=read(repositoryRead)
  const overviewProject=read(overview)?.projects.find(p=>p.projectId===id)
  const origins=[data.observedRepository,data.readiness.find(r=>r.label==='GitHub origin' && r.ready)?.detail,
    observed?.projectId===id ? observed.activity?.repository : undefined,overviewProject?.repository]
  if (origins.some(name=>name!==undefined && name.toLowerCase()!==target.fullName.toLowerCase())) return
  return presence
}

function presenceButton() {
  const presence=selectedPresence()
  if (!presence || (!presence.enabled && presence.publicDecision?.pending)) return null
  const key=scope(presence.target)
  const expanded=read(sharingPrompt)===key
  return <Button variant="ghost" size="xs" onPress={()=>set(sharingPrompt,expanded ? null : key)}>
    {expanded ? 'Close sharing' : presence.enabled ? 'Manage sharing' : 'Share workstation'}</Button>
}

function presenceDisclosure() {
  const presence=selectedPresence()
  if (!presence) return null
  const key=scope(presence.target)
  const decision=presence.publicDecision
  const askPublic=!presence.enabled && decision?.pending===true
  const expanded=askPublic || read(sharingPrompt)===key
  const name=freshWorkstationName()
  const selection=binding
  const repository=presence.target
  const pending=read(busy) || read(stopping)
  const current=()=>{
    const latest=selectedPresence()
    return binding===selection && !read(drawer) && latest && scope(latest.target)===key &&
      latest.enabled===presence.enabled && decision?.account===latest.publicDecision?.account &&
      (askPublic ? latest.publicDecision?.pending===true : read(sharingPrompt)===key) &&
      operatorPanel && !operatorPanel.signal.aborted && read(operatorPanel.visible)
  }
  async function submit(enabled:boolean) {
    if (!current() || read(busy) || read(stopping) || (enabled && (!name || name!==freshWorkstationName()))) return
    const version=panelVersion
    set(busy,true)
    set(error,'')
    try {
      const result=await plugin.request('dashboard.action',{type:'setPresence',repository,enabled,
        ...(decision && (enabled || askPublic) ? {publicAccount:decision.account} : {}),
        ...(enabled ? {shareName:name,shareBranches:true} : {})})
      if (version===panelVersion && current()) {
        receive(result)
        set(sharingPrompt,null)
      }
    } catch (cause) {
      if (current()) set(error,cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (version===panelVersion) { set(busy,false); void alignSelectedProfile() }
    }
  }
  const status=presence.enabled && (presence.status==='unavailable' ? 'Sharing unavailable. Retrying.' :
    presence.status==='waiting' ? 'Waiting for the first report.' : undefined)
  if (!expanded && !status) return null
  return <Stack gap="xs">
    {status && <Text size="xs" muted>{status}</Text>}
    {expanded && <Stack gap="xs">
      <Text size="sm" muted>{'Sharing records workstation, branch and agent activity in '+repository.fullName+
        (decision ? '’s public Git history.' : '’s Git history.')}</Text>
      <Row gap="sm" wrap>
        {(!presence.enabled || !presence.shareName || !presence.shareBranches) && (name ?
          <Button size="xs" disabled={pending} onPress={()=>submit(true)}>Share activity</Button> :
          <Text size="xs" muted>Workstation name unavailable.</Text>)}
        {presence.enabled && <Button size="xs" disabled={pending} onPress={()=>submit(false)}>Stop sharing</Button>}
        {askPublic && <Button size="xs" variant="ghost" disabled={pending} onPress={()=>submit(false)}>Keep private</Button>}
      </Row>
    </Stack>}
  </Stack>
}

function presenceSettings(data:DashboardSnapshot,intent:OperatorIntent) {
  const presence=data.presence
  if (!presence || scope(presence.target)!==scope(intent.repository)) return null
  const enabledName=freshWorkstationName()
  const pending=read(busy) || read(stopping)
  const decision=presence.publicDecision
  return <Stack gap="xs"><Heading level={3}>Workstation presence</Heading>
    <Text muted size="xs">{'Sharing records your workstation and agent count in '+intent.repository.fullName+
      (decision ? '’s public Git history.' : '’s Git history.')}</Text>
    {enabledName && !presence.shareName && <Button size="xs" disabled={pending}
      onPress={()=>confirmOperator(intent,{enabled:true,shareName:enabledName,...(decision ? {publicAccount:decision.account} : {})})}>
      {'Share '+enabledName+' with the team'}</Button>}
    {presence.enabled && <Button size="xs" disabled={pending}
      onPress={()=>confirmOperator(intent,{enabled:false})}>Stop sharing</Button>}
    {!presence.enabled && decision?.pending && <Button size="xs" disabled={pending}
      onPress={()=>confirmOperator(intent,{enabled:false,publicAccount:decision.account})}>Keep private</Button>}
    {!enabledName && !presence.shareName && <Text size="xs" muted>Orca workstation name unavailable.</Text>}
    {presence.enabled && presence.status==='waiting' && <Text muted>Waiting for first presence report</Text>}
    {presence.status==='unavailable' && <Text muted>Presence update unavailable. Retrying.</Text>}
  </Stack>
}

function repositoryOf(data:DashboardSnapshot) {
  return data.onboarded ? data.observedRepository ?? data.issueRepository?.fullName : undefined
}
function matchesProject(data:DashboardSnapshot,project:OverviewProject) {
  return project.projectId===data.repositoryId && project.repository.toLowerCase()===repositoryOf(data)?.toLowerCase()
}
function newerRepository(data:DashboardSnapshot|null,report:Overview|null) {
  return data && report && report.projects.some(p=>p.projectId===data.repositoryId && (p.repository
    ? report.observedAt>data.revision && !matchesProject(data,p) &&
      (p.observationOnly ? data.onboarded : Object.values(p.sources).some(status=>status!=='unavailable'))
    : report.observedAt>(data.discoveryAt ?? data.revision)))
}
function newerOverview(data:DashboardSnapshot,at:number) {
  return at > (data.discoveryAt ?? data.ledger?.observedAt ?? (data.observedRepository ? 0 : data.revision))
}
function completeRows(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  if (shared && shared.sources.tasks!=='unavailable' && newerOverview(data,at))
    return shared.sources.tasks==='current' && !read(overviewError)
  return !!data.totals && !data.omittedTasks
}
function queueTasksComplete(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  if (shared && newerOverview(data,at))
    return !!shared.observationOnly && !data.onboarded || (shared.workTasksComplete ?? shared.sources.tasks==='current')
  return !data.onboarded || (data.workTasksComplete ?? (!!data.totals && !data.omittedTasks))
}
function observedTeam(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number,presence:DashboardSnapshot['presence']|null=data.presence) {
  const ledger=shared && shared.sources.claims!=='unavailable' && at>(data.ledger?.observedAt ?? 0)
    ? {claims:shared.claims,status:shared.sources.claims,observedAt:at} : data.ledger
  const localRows=presence?.rows ?? []
  const local=presence?.membership
  const remote=shared?.stationMembership ?? (shared && shared.sources.stations!=='unavailable'
    ? {observedAt:at,complete:shared.sources.stations==='current'} : undefined)
  // A complete read sees removals even when every remaining heartbeat is unchanged.
  const localNewer=local && (!remote || local.observedAt>remote.observedAt || local.observedAt===remote.observedAt && local.complete && !remote.complete)
  const localIds=localNewer && local.complete ? new Set(localRows.map(station=>station.id)) : undefined
  const stations=new Map(shared?.stations.filter(station=>!localIds || localIds.has(station.id)).map(station=>[station.id,station]))
  for (const station of localRows) {
    const prior=stations.get(station.id)
    if (!prior && remote?.complete && (local?.observedAt ?? station.at)<=remote.observedAt) continue
    if (!prior || station.at>prior.at || (station.at===prior.at && prior.branchesPartial &&
        (station.branches?.length ?? 0)>(prior.branches?.length ?? 0))) stations.set(station.id,station)
  }
  return {ledger,stations:[...stations.values()],stationMembership:localNewer ? local : remote}
}

function rosterProject(data:DashboardSnapshot,report:Overview|null):TeamProject {
  const projectId=data.repositoryId!
  const entry=report?.projects.find(p=>p.projectId===projectId)
  const activity=read(repositoryRead)
  const activityOrigin=activity?.projectId===projectId ? activity.activity?.repository.toLowerCase() : undefined
  const origin=teamOrigin(data) ?? activityOrigin ?? entry?.repository.toLowerCase()
  const shared=entry?.repository && entry.repository.toLowerCase()===origin &&
    (!activityOrigin || activityOrigin===origin) ? entry : undefined
  const presence=data.presence
  const target=presence?.target
  const current=target && target.projectId===projectId && target.fullName.toLowerCase()===origin &&
    (!activityOrigin || activityOrigin===origin) && (!entry || entry.repository.toLowerCase()===origin) &&
    [data.issueRepository,data.operatorRepository].every(repo=>!repo || scope(repo)===scope(target))
  const at=report?.observedAt ?? 0
  const {stations,ledger,stationMembership}=observedTeam(data,shared,at,current ? presence : null)
  const selected=projectId===read(selectedProject)
  const verified=activityOrigin && activityOrigin===origin && !identityExpired(projectId,activity?.activity,report)
  const work=selected ? (verified ? activity?.activity : undefined) : shared?.repositoryActivity
  const policy=shared?.policy ?? (work && repositoryOrigin(data)===work.repository.toLowerCase()
    ? {mode:data.mode,base:work.base,branchProtection:'unknown' as const} : undefined)
  return {projectId,repository:origin ?? '',stations,stationMembership,localInstallation:data.localInstallation ?? shared?.localInstallation,
    localNameShared:current && presence.enabled && presence.shareName && presence.status==='reported' ? true : undefined,
    policy:policy && {...policy,mode:data.mode},repositoryActivity:work,
    repositoryActivityStatus:selected ? work ? work.partial?'partial':'current' : 'unavailable' : shared?.repositoryActivityStatus,
    claims:ledger?.claims ?? [],tasks:projectTasks(data,shared,at),
    sources:{claims:ledger?.status==='current'?'current':'unavailable',
      stations:shared?.sources.stations ?? (current && presence.status==='reported'?'current':'unavailable'),
      tasks:shared && !data.onboarded ? shared.sources.tasks : completeRows(data,shared,at)?'current':'partial'}}
}
function projectTasks(data:DashboardSnapshot,shared:OverviewProject|undefined,at:number) {
  if (!shared || shared.sources.tasks==='unavailable') return data.tasks
  const newer = newerOverview(data,at)
  const remaining = new Map(shared.tasks.map(task=>[task.issue,task]))
  const rows:DashboardTask[]=[]
  for (const task of data.tasks) {
    const other=remaining.get(task.issue)
    remaining.delete(task.issue)
    if (!other) {
      if (!newer || shared.sources.tasks!=='current' || (task.journal && data.revision>=at)) rows.push(task)
      continue
    }
    if (!newer || (task.journal && task.id===other.id && data.revision>=at)) rows.push(task)
    else if (task.journal && task.id===other.id && task.state===other.state && task.head===other.head && task.workspace===other.workspace)
      rows.push({...other,journal:true,actions:task.actions})
    else rows.push({...other,actions:[]})
  }
  if (newer || !data.totals || data.omittedTasks) {
    for (const task of remaining.values()) rows.push({...task,actions:[]})
  }
  return rows
}
function taskHeading(task:DashboardTask, key:string, inspectLabel:string, state:string, tone:Tone, owner?:string, repository?:string) {
  const assigned=assignmentRoles.has(task.state.replace(/^Paused \/ /,''))
  const detail=[repository,owner,assigned?task.agent:undefined].filter(Boolean).join(' · ')
  const badge=<Box shrink={false}><Badge tone={tone}>{state}</Badge></Box>
  return <Stack gap="xs">
    <Row gap="sm" align="center">
      <Box shrink={false}><Text muted>{task.issue}</Text></Box>
      <Box grow minWidth={0}><Text weight="semibold" truncate={read(expandedTask)!==key}>{task.title}</Text>
        {read(expandedTask)===key && detail && <Text size="xs" muted>{detail}</Text>}</Box>
      {badge}
      <IconButton icon={read(expandedTask)===key?'collapse':'expand'} label={inspectLabel} tooltip={task.title}
        variant="ghost" size="xs" onPress={()=>set(expandedTask,read(expandedTask)===key?null:key)}/>
    </Row>
  </Stack>
}
function projectPipelineHeading(work:RepositoryWork) {
  const repository=work.sources[0]?.activity.repository
  const safe=repository && /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository) && !/\/\.{1,2}$/.test(repository)
  return <Row align="center" justify="between" gap="sm">
    <Heading level={2}>Live task pipeline</Heading>
    {safe && <Link href={'https://github.com/'+repository}>GitHub</Link>}
  </Row>
}
function pipeline(data: DashboardSnapshot, pending: boolean, allTasks:DashboardTask[], claims:OverviewProject['claims'],work:RepositoryWork) {
  const selected = read(expandedTask)
  const pages = Math.max(1, Math.ceil(allTasks.length / 4))
  const page = Math.min(read(taskPage), pages - 1)
  const tasks = allTasks.slice(page * 4, (page + 1) * 4)
  const short: Record<string,string> = {COMPLETE:'Merged', REVIEWING:'Reviewing', IMPLEMENTING:'Implementing', CI_PENDING:'CI pending',
    READY_TO_MERGE:'Ready to merge', CLEANUP_PENDING:'Cleanup pending'}
  return <Stack key="project-pipeline" gap="sm">
    {projectPipelineHeading(work)}
    {pagedSection(page,pages,next=>set(taskPage,next),tasks.map(task => <Stack key={task.id} gap="xs">
      {taskHeading(task,task.id,'Inspect '+task.issue,
        short[task.state] ?? (task.state.includes('_') ? task.state.toLowerCase().replace(/_/g,' ') : task.state),
        stageTones[task.stage],claims.find(c=>'#'+c.issue===task.issue && c.expiresAt>Date.now())?.developer)}
      {linkedPulls(work,task,selected===task.id)}
      {selected === task.id && taskCard(data.repositoryId,task,pending,data.issueRepository,data.tasks.some(t=>t.id===task.id && t.workspace===task.workspace) && data.canOpenWorkspace)}
    </Stack>),{height:150,gap:'sm',group:''})}
    {!!data.omittedTasks && <Text muted>{data.omittedTasks} additional tasks omitted from this view.</Text>}
    {repositoryWork(work,data.repositoryId,repositoryListVisible)}
  </Stack>
}

function policyRow(icon: string, label: string, value: string, tone: Tone) {
  return <Row justify="between" gap="sm">
    <Row gap="sm">{glyph(icon,13)}<Text muted size="xs">{label}</Text></Row><Text tone={tone} size="xs">{value}</Text>
  </Row>
}

type Project = ProjectInventory['projects'][number]
function canSelect(p: Project, coordinator: DashboardSnapshot | null) {
  return eligibleRepository(p) && !!coordinator && !['Running','Paused','Blocked'].includes(coordinator.status)
}
// Browsing updates immediately. Switch the local command target only once an
// idle profile and the visible project are known, coalescing rapid selections.
async function alignSelectedProfile() {
  const id=pendingProfile
  if (!observationsStarted || !panelVisible() || !id || id!==read(selectedProject) || read(busy) || read(stopping)) return
  const coordinator=read(snapshot)
  const project=read(inventory)?.projects.find(p=>p.id===id)
  if (!coordinator || !project || !canSelect(project,coordinator)) return
  pendingProfile=null
  if (coordinator.repositoryId!==id) await request({type:'selectRepository',repositoryId:id})
}
function displayProject(id:string|null,refresh=true) {
  resetDelivery()
  set(manualRefresh,null)
  pendingProfile=null
  set(projectMenu,null)
  const project=read(inventory)?.projects.find(p=>p.id===id)
  set(projectSelection,id ? {id,inspectOnly:inspectionEntry(project)} : null)
  resetOperatorSelection()
  reconcileOperatorSelection()
  set(expandedTask,null)
  set(drawer,null)
  set(taskPage,0)
  set(error,'')
  resetRepositoryView()
  resetBranchPage()
  if (observationsStarted && refresh) {
    const covered=loadedOverviewScope===id || loadedOverviewScope===null && read(overview)?.projects.some(p=>p.projectId===id)
    if (!readingOverview && !read(overviewError) && covered && Date.now()-lastOverviewRequest<activeRefreshMs) overviewScope=id
    else void refreshOverview()
    void refreshRepository(id)
  }
}
async function selectProject(id: string | null) {
  returnVersion++
  if (observationsStarted && id===read(selectedProject)) {set(projectMenu,null);return}
  // A manual choice supersedes both startup focus and a pending Tasks return.
  // The picker already has the directory needed for this read.
  observationsStarted=true
  displayProject(id)
  if (!id || read(projectSelection)?.inspectOnly) return
  const coordinator = read(snapshot)
  if (coordinator?.repositoryId===id && newerRepository(coordinator,read(overview))) {
    await request()
    return
  }
  pendingProfile=id
  await alignSelectedProfile()
}
type IssueRow = {key:string; detail:string; state:string; tone:Tone; owner?:string; priority?:number; task:DashboardTask; projectId:string; repository:string}
function pageControls(page:number, pages:number, change:(page:number)=>void, group:string) {
  return pages > 1 && <Row gap="sm" align="center">
    <Button size="xs" disabled={!page} onPress={()=>change(page-1)}>{'Previous '+group}</Button>
    <Text muted>{page+1} / {pages}</Text>
    <Button size="xs" disabled={page+1>=pages} onPress={()=>change(page+1)}>{'Next '+group}</Button>
  </Row>
}
function issueRows(rows:IssueRow[],work:RepositoryWork) {
  const pageSize=4
  const pages=Math.max(1,Math.ceil(rows.length/pageSize))
  const page=Math.min(read(taskPage),pages-1)
  const visible=rows.slice(page*pageSize,(page+1)*pageSize)
  const repositories=new Set(visible.map(row=>row.repository))
  const commonRepository=repositories.size===1 ? visible[0]?.repository : undefined
  return <Stack gap="sm">
    {pagedSection(page,pages,next=>set(taskPage,next),<>
    {commonRepository && !(work.sources.length===1 && work.open.length && work.sources[0].activity.repository===commonRepository) && <Text size="xs" muted>{commonRepository}</Text>}
    {visible.map((row,index)=><Stack key={row.key} gap="xs">
      {index>0 && <Separator/>}
      {taskHeading(row.task,row.key,'Inspect '+row.detail,row.state,row.tone,row.owner,commonRepository?undefined:row.repository)}
      {linkedPulls(work,row.task,read(expandedTask)===row.key)}
    {read(expandedTask)===row.key && <Stack gap="xs">
      {row.task.agent && <Text>{'Agent · '+row.task.agent}</Text>}
      <Text>{row.task.validation}</Text>
      {row.task.activity.map((item,i)=><Text key={i} muted>{item}</Text>)}
      <Row wrap gap="xs">
        {row.repository && /^#[1-9]\d*$/.test(row.task.issue) && <Link href={'https://github.com/'+row.repository+'/issues/'+row.task.issue.slice(1)}>Open issue</Link>}
        {row.task.pr && row.task.pr.startsWith('https://github.com/'+row.repository+'/pull/') && /\/pull\/[1-9]\d*$/.test(row.task.pr) && <Link href={row.task.pr}>Open pull request</Link>}
        {row.projectId && read(inventory)?.projects.some(p=>p.id===row.projectId) && <Button size="xs" onPress={()=>selectProject(row.projectId!)}>Open project</Button>}
      </Row>
    </Stack>}
    </Stack>)}
    </>,{height:150,gap:'sm',group:'issues'})}
  </Stack>
}
function isMerged(task:DashboardTask) {
  return task.stage==='complete' || ['CLEANUP_PENDING','MERGED'].includes(task.state)
}
function taskTotals(tasks:DashboardTask[]) {
  const totals={Review:0,Merged:0}
  for (const task of tasks) {
    if (isMerged(task)) totals.Merged++
    else if (task.stage==='review') totals.Review++
  }
  return totals
}
function policySummary(values:(string|undefined)[],partial:boolean) {
  const known=new Set(values.filter(Boolean))
  if (known.size>1) return 'Mixed'
  if (!known.size) return 'Unknown'
  if (partial || values.some(value=>!value)) return 'Partial'
  return values[0]!
}
function aggregatePolicies(projects:Overview['projects'],partial:boolean) {
  const protection=policySummary(projects.map(p=>p.policy?.branchProtection==='enabled'?'Enabled':
    p.policy?.branchProtection==='disabled'?'Disabled':undefined),partial)
  const observed=projects.some(p=>p.sources.claims!=='unavailable')
  const ownership=!observed?'Unknown':partial || projects.some(p=>p.sources.claims!=='current')?'Partial':'Observed'
  const mode=policySummary(projects.map(p=>p.policy && modeLabels[p.policy.mode]),partial)
  return <Stack key="policy-summary" gap="xs"><Separator/>
    {policyRow('assets/shield.png','Protected default branch',protection,protection==='Enabled'?'success':'neutral')}
    {policyRow('assets/lock.png','Distributed task ownership',ownership,ownership==='Observed'?'success':'neutral')}
    {policyRow('assets/merge.png','Quality-gated merging',mode,'neutral')}
  </Stack>
}
function aggregateDashboard(all:ProjectInventory|null,coordinator:DashboardSnapshot|null,selected:string|null,project:Project|undefined) {
  const report=read(overview)
  const projects=(read(overviewError)?[]:report?.projects ?? []).filter(p=>(!selected || p.projectId===selected) &&
    (!all || eligibleRepository(all.projects.find(local=>local.id===p.projectId))) &&
    (p.projectId!==coordinator?.repositoryId || matchesProject(coordinator,p) || (p.observationOnly && !coordinator.onboarded)))
  if (selected) {
    const cached=read(repositoryRead)
    const row=projects[0]
    if (row) {
      const activity=cached?.projectId===selected && cached.activity?.repository.toLowerCase()===row.repository.toLowerCase() ? cached.activity : undefined
      projects[0]={...row,repositoryActivity:activity,repositoryActivityStatus:activity ? (activity.partial?'partial':'current') : 'unavailable'}
    }
  }
  const repo=coordinator && repositoryOf(coordinator)
  if (coordinator?.repositoryId && repo && (!selected || coordinator.repositoryId===selected) &&
      (!all || eligibleRepository(all.projects.find(p=>p.id===coordinator.repositoryId)))) {
    const index=projects.findIndex(p=>matchesProject(coordinator,p))
    const shared=projects[index]
    const at=report?.observedAt ?? 0
    const {ledger,stations}=observedTeam(coordinator,shared,at)
    const current:OverviewProject={projectId:coordinator.repositoryId,repository:repo,localInstallation:coordinator.localInstallation,policy:shared?.policy,
      repositoryActivity:shared?.repositoryActivity,repositoryActivityStatus:shared?.repositoryActivityStatus,
      workTasksComplete:queueTasksComplete(coordinator,shared,at),tasks:projectTasks(coordinator,shared,at),
      claims:ledger?.claims ?? [],stations,
      sources:{tasks:completeRows(coordinator,shared,at)?'current':'partial',
        claims:ledger?.status==='current'?'current':ledger?.observedAt?'partial':'unavailable',
        stations:shared?.sources.stations ?? 'unavailable'}}
    if (index<0) projects.push(current)
    else projects[index]=current
  }
  const pipelineRows:IssueRow[]=[]
  const issues=new Set<string>()
  const claimedIssues=new Set<string>()
  const knownTasks=new Set(projects.flatMap(p=>p.tasks.map(t=>p.repository.toLowerCase()+'/'+t.issue)))
  const reportedTasks:DashboardTask[]=[]
  const observedByRepository=new Map<string,DashboardTask[]>()
  for (const project of projects) {
    const repository=project.repository.toLowerCase()
    const observed=observedByRepository.get(repository) ?? []
    observedByRepository.set(repository,observed)
    for (const task of project.tasks) {
      const key=project.repository.toLowerCase()+'/'+task.issue
      if (issues.has(key)) continue
      issues.add(key)
      reportedTasks.push(task)
      observed.push(task)
      const merged=isMerged(task)
      const owner=project.claims.find(c=>'#'+c.issue===task.issue && c.expiresAt>Date.now())?.developer
      pipelineRows.push({key,owner,task,projectId:project.projectId,repository:project.repository,
        detail:['Workstream for Orca',project.repository+' '+task.issue,owner].filter(Boolean).join(' \u00b7 '),
        priority:merged?4:task.stage==='blocked' || /fail|blocked/i.test(task.state)?0:task.stage==='review' || /approval/i.test(task.state)?1:2,
        state:merged?'Merged':task.state.charAt(0).toUpperCase()+task.state.slice(1).toLowerCase().replace(/_/g,' '),tone:merged?'success':stageTones[task.stage]})
    }
    for (const claim of project.claims) {
      const key=project.repository.toLowerCase()+'/#'+claim.issue
      if (claim.expiresAt<=Date.now() || claimedIssues.has(key)) continue
      claimedIssues.add(key)
      if (!knownTasks.has(key)) {
        const issue='#'+claim.issue
        const title=project.repositoryActivity?.issues.find(item=>item.number===claim.issue)?.title || 'Claimed issue'
        const task:DashboardTask={id:key,issue,title,stage:'active',state:'Claimed',validation:'Active claim held by '+claim.developer,
          actions:[],activity:[],dependencies:[],retries:0}
        observed.push(task)
        reportedTasks.push(task)
        pipelineRows.push({key,task,projectId:project.projectId,repository:project.repository,owner:claim.developer,
          detail:'Workstream for Orca · '+project.repository+' '+issue+' · '+claim.developer,state:'Claimed',tone:'accent'})
      }
    }
  }
  const teamProjects:TeamProject[]=projects.filter(p=>p.projectId!==coordinator?.repositoryId)
  if (coordinator?.repositoryId && (!selected || selected===coordinator.repositoryId) &&
      (!all || eligibleRepository(all.projects.find(p=>p.id===coordinator.repositoryId)))) {
    teamProjects.push(rosterProject(coordinator,read(overviewError) ? null : report))
  }
  if (!selected) {
    const feed=timelineRows(projects)
    const stations=connectedWorkstations(teamProjects)
    const names=new Map(all?.projects.map(p=>[p.id,p.name]))
    const pageSize=8
    const pages=Math.max(1,Math.ceil(feed.length/pageSize))
    const selectedRow=feed.findIndex(row=>row.key===read(expandedTask))
    const page=selectedRow<0 ? Math.min(read(taskPage),pages-1) : Math.floor(selectedRow/pageSize)
    const failed=!!read(overviewError)
    const missingStations=failed || teamProjects.some(p=>p.repository && p.sources.stations!=='current')
    const partial=report?.partial || all?.directoryPartial || projects.some(p=>p.repositoryActivity?.partial ||
      p.repositoryActivityStatus==='partial' || p.repositoryActivityStatus==='unavailable')
    return <Stack gap="md">
      <Stack gap="sm"><Heading level={2}>Connected development team</Heading>
        {!all && read(inventoryLoading) && !projects.length ? <Spinner label="Reading active branches"/> : <>
          {(stations.length>0 || !missingStations) && workstationGrid(stations)}
          <Separator/><Heading level={2}>Branch progress</Heading>
          {compactTeamRoster(stations,teamProjects,all,coordinator?.status==='Paused'?coordinator.repositoryId ?? undefined:undefined)}
        </>}
        {missingStations &&
          <Text size="xs" muted>Some project workstation reports are unavailable.</Text>}
      </Stack>
      <Separator/>
      <Stack gap="sm"><Heading level={2}>Live task pipeline</Heading>
        {pagedSection(page,pages,next=>{returnVersion++;resetTimelineActions();set(expandedTask,null);set(taskPage,next)},
          feed.length>0 && timelineList(feed.slice(page*pageSize,(page+1)*pageSize),names,read(expandedTask),
            key=>{returnVersion++;set(expandedTask,key);set(taskPage,page)},page),{height:476,gap:'sm',group:'updates'})}
        {failed ? <Text muted size="xs">Project activity unavailable. Refresh to retry.</Text> :
          read(overviewLoading) && !feed.length ? <Spinner label="Loading latest work"/> :
          report && partial ? <Text muted size="xs">Showing available activity. Some project history is incomplete.</Text> :
          report && !feed.length ? <Text muted>No recent task updates.</Text> : null}
      </Stack>
    </Stack>
  }
  const partial=report?.partial || projects.some(p=>p.sources.tasks!=='current') || !!read(overviewError)
  const rows=pipelineRows.sort((a,b)=>(a.priority ?? 2)-(b.priority ?? 2))
  const sources=new Map<string,RepositorySource>()
  for (const p of projects) {
    const activity=p.repositoryActivity
    if (!activity || read(overviewError) || activity.repository.toLowerCase()!==p.repository.toLowerCase()) continue
    const key=activity.repository.toLowerCase()
    const earlier=sources.get(key)
    sources.set(key,{activity:earlier && earlier.activity.observedAt>activity.observedAt?earlier.activity:activity,
      tasks:observedByRepository.get(key) ?? []})
  }
  const selection=selected && project && eligibleRepository(project)
  const selectedRow=projects.find(p=>p.projectId===selected)
  const tasksComplete=!!selectedRow && (selectedRow.workTasksComplete ?? (!!selectedRow.observationOnly || selectedRow.sources.tasks==='current'))
  const unavailable=projects.filter(p=>p.repositoryActivityStatus==='unavailable' || !p.repositoryActivity && p.repositoryActivityStatus==='partial')
  const work=selection ? selectedWork(project,projects.map(p=>({repository:p.repository,tasks:observedByRepository.get(p.repository.toLowerCase()) ?? []}))) : collectRepositoryWork([...sources.values()],
    unavailable.length?'Activity unavailable for '+unavailable.map(p=>p.repository).join(', '):undefined)
  return <Stack key={selected ?? 'all'} gap="md">
    {metricStrip(reportedTasks,work,!partial || !!selection && !projects.length,projects.length>0 || !!work.sources.length,selected,all,selectedRow,tasksComplete)}
    {selection && deliveryHome(selected,work)}
    <Separator/>{teamSection(teamProjects,work,all,selected,coordinator?.status==='Paused' ? coordinator.repositoryId ?? undefined : undefined)}
    <Separator/><Stack key="project-pipeline" gap="sm">{projectPipelineHeading(work)}
    {read(overviewLoading) && !rows.length && !work.sources.length && <Spinner label="Loading task activity"/>}
    {read(overviewError) && <Text muted>{'Workflow overview unavailable · '+read(overviewError)}</Text>}
    {rows.length>0 && issueRows(rows,work)}
    {repositoryWork(work,selected,repositoryListVisible)}
    </Stack>
    {aggregatePolicies(projects,!projects.length || !!read(overviewError))}
  </Stack>
}

function selectedWork(project:Project|undefined, workflows:{repository?:string;tasks:DashboardTask[]}[]) {
  if (!project || !eligibleRepository(project)) return collectRepositoryWork([])
  const result=read(repositoryRead)
  if (!result || result.projectId!==project.id) return collectRepositoryWork([])
  const activity=result.activity
  const report=read(overview)
  if (identityExpired(project.id,activity,report))
    return collectRepositoryWork([],'Repository identity changed. Refresh to read current work.')
  if (activity && workflows.some(p=>p.repository) && !workflows.some(p=>p.repository?.toLowerCase()===activity.repository.toLowerCase()))
    return collectRepositoryWork([],'Repository identity changed. Refresh to read current work.')
  const workflow=workflows.find(p=>p.repository?.toLowerCase()===activity?.repository.toLowerCase())
  return collectRepositoryWork(activity?[{activity,tasks:workflow?.tasks ?? []}]:[],result.failure && 'Repository work unavailable · '+result.failure,result.loading)
}

const searchProjectsLabel='Search all projects…'
const normalizeProjectText=(text:string)=>text.trim().toLocaleLowerCase(env.locale).normalize('NFD').replace(/\p{M}/gu,'')

function checkoutCaption(project:Project,server:string,folder?:string) {
  return project.name+' ('+[server,folder].filter(Boolean).join(' · ')+')'
}

function projectOptions(projects:Project[],selected:string|null,unavailable?:Project) {
  const focused=read(focusedProject)
  const names=new Intl.Collator(env.locale,{sensitivity:'base',numeric:true})
  const groups=new Map<string,Project[]>()
  for (const project of projects) {
    const key=project.pickerAliasOf ?? project.id
    const group=groups.get(key)
    if (group) group.push(project)
    else groups.set(key,[project])
  }
  if (unavailable) {
    const key=unavailable.pickerAliasOf ?? unavailable.id
    const siblings=read(projectSelection)?.offlineSiblings
    if (!groups.has(key) && !projects.some(p=>siblings?.has(p.id))) groups.set(key,[unavailable])
  }
  const showHosts=projects.some(p=>!p.local && !p.hidden) || !!(unavailable && !unavailable.local)
  const localServer=freshWorkstationName() ?? 'This machine'
  const choices=Array.from(groups,([key,group])=>{
    const primary=group.find(p=>p.id===key && !p.hidden) ?? group.find(p=>!p.hidden) ?? group[0]
    const active=group.find(p=>p.id===selected) ?? group.find(p=>p.id===focused && !p.hidden) ?? primary
    // A folder can have native and paired routes. The caption must describe the active route.
    const project=active.sharedServer===primary.sharedServer ? primary : active
    const paired=group.filter(p=>p.sharedServer && !p.hidden)
    const pairedFolder=paired.find(p=>p.folderLabel)?.folderLabel
    const folder=project.sharedServer ? project.folderLabel ?? pairedFolder : project.folderLabel ?? primary.folderLabel ?? pairedFolder
    const server=project.sharedServer ?? project.pickerServer ?? (project.local ? localServer : paired[0]?.sharedServer ?? 'Remote server')
    const name=showHosts || project.sharedServer ? checkoutCaption(project,server,folder) : project.name
    const location=(project.local ? 'local ' : 'remote ')+(project.kind==='git' ? 'Git' : 'folder')
    const aliases=group.filter(p=>!p.hidden && p.id!==project.id)
      .flatMap(p=>p.sharedServer ? [p.name,p.sharedServer] : [p.name])
    return {id:primary.id,name,folder:showHosts || project.sharedServer ? undefined : folder,
      location,aliases,value:'project:'+active.id,label:name}
  }).sort((a,b)=>names.compare(a.name,b.name) || names.compare(a.folder ?? '',b.folder ?? '') ||
    a.id.localeCompare(b.id))

  const reserved=new Set(['All',searchProjectsLabel,...choices.map(c=>c.name)].map(normalizeProjectText))
  const generated=new Map<string,typeof choices>()
  for (let start=0;start<choices.length;) {
    let end=start+1
    while (end<choices.length && names.compare(choices[start].name,choices[end].name)===0) end++
    if (end-start>1 || ['All',searchProjectsLabel].some(label=>names.compare(choices[start].name,label)===0)) {
      const siblings=choices.slice(start,end)
      const folders=new Map<string,number>()
      for (const choice of siblings) {
        const folder=choice.folder && normalizeProjectText(choice.folder)
        if (folder) folders.set(folder,(folders.get(folder) ?? 0)+1)
      }
      for (const choice of siblings) {
        const folder=choice.folder
        const qualifier=folder && folders.get(normalizeProjectText(folder))===1 ? folder :
          [folder,choice.location].filter(Boolean).join(', ')
        choice.label=choice.name+' ('+qualifier+')'
        const key=normalizeProjectText(choice.label)
        const same=generated.get(key)
        if (same) same.push(choice)
        else generated.set(key,[choice])
      }
    }
    start=end
  }
  for (const [key,same] of generated) {
    if (same.length===1 && !reserved.has(key)) continue
    let suffix=1
    for (const choice of same) {
      while (reserved.has(key+' '+suffix)) suffix++
      choice.label+=' '+suffix++
    }
  }
  return [{value:'all',label:'All',aliases:[]},...choices.map(({value,label,aliases})=>({value,label,aliases}))]
}

function projectPicker(projects: Project[], selected: string | null, unavailable?:Project) {
  const current = selected ? 'project:'+selected : 'all'
  const menu = read(projectMenu)
  const options = projectOptions(projects,selected,unavailable)
  const choose = (value:string) => {
    if (value === 'all') return selectProject(null)
    const project = read(inventory)?.projects.find(item=>'project:'+item.id===value)
    if (project) return selectProject(project.id)
  }
  if (!menu) {
    const search = {value:'search',label:searchProjectsLabel}
    // Orca accepts 500 Select options, including All and the search action.
    const overflow = options.length > 499
    const visible = options.slice(0,499).map(({value,label})=>({value,label}))
    const committed = options.find(option=>option.value===current)
    if (overflow && committed && !visible.some(o=>o.value===current))
      visible[visible.length-1] = {value:committed.value,label:committed.label}
    if (overflow) visible.splice(1,0,search)
    else visible.push(search)
    const placeholder=unavailable && !unavailable.local
      ? checkoutCaption(unavailable,unavailable.sharedServer ?? unavailable.pickerServer ?? 'Remote server',unavailable.folderLabel)
      : unavailable?.name ?? 'Project unavailable'
    return <Select key={current} label="Orca project" labelHidden value={current} placeholder={placeholder} options={visible}
      onChange={value=>{returnVersion++;return value==='search' ? set(projectMenu,{query:'',page:0}) : choose(value)}}/>
  }
  const query = menu.query
  const matchesFor = (text:string) => {
    const term = normalizeProjectText(text)
    const available=unavailable ? options.filter(option=>option.value!==current) : options
    if (!term) return available
    const words = term.split(/\s+/)
    return available.flatMap(option=>{
      const name = normalizeProjectText(option.label)
      const terms=[name,...option.aliases.map(normalizeProjectText)]
      if (!words.every(word=>terms.some(text=>text.includes(word)))) return []
      const rank = name === term ? 0 : terms.includes(term) ? 1 : terms.some(text=>text.startsWith(term)) ? 2 : 3
      return [{option,rank}]
    }).sort((a,b)=>a.rank-b.rank).map(hit=>hit.option)
  }
  const matches = matchesFor(query)
  const pageSize = 12
  const pages = Math.max(1, Math.ceil(matches.length / pageSize))
  const page = Math.min(menu.page, pages-1)
  const edit = (text:string) => set(projectMenu,{query:text,page:0})
  return <Stack gap="xs">
    <Row gap="xs" align="center">
      <Box grow minWidth={0}><Input type="search" label="Search all projects" labelHidden value={query}
        placeholder="Search all projects…" onChange={edit} onSubmit={text=>{
          if (!text.trim()) return
          const first = matchesFor(text)[0]
          if (first) return choose(first.value)
        }}/></Box>
      <IconButton icon="close" label="Close project search" variant="ghost" size="sm" onPress={()=>set(projectMenu,null)}/>
    </Row>
    <Box border radius="md" background="card">
      {matches.length ? <Box maxHeight={220} scroll="y"><List label="Matching projects">
        {matches.slice(page*pageSize,(page+1)*pageSize).map(option=>
          <ListItem key={option.value} title={option.label} current={option.value===current} onPress={()=>choose(option.value)}/>)}
      </List></Box> : <Box padding="sm"><Text muted>No matching projects.</Text></Box>}
      {pages>1 && pageControls(page,pages,next=>set(projectMenu,{query,page:next}),'projects')}
    </Box>
  </Stack>
}

let lastVisibleTree:ReturnType<typeof dashboardTree>|undefined
export default function Panel() {
  // While hidden, subscribe only to visibility and retain the mounted controls.
  if (operatorPanel && !read(operatorPanel.visible)) {
    awaitingReveal=true
    return lastVisibleTree ?? <Box key="autopilot"/>
  }
  // Visibility is reactive. Resume outside render without waiting for a
  // worker heartbeat, including when the panel first mounted hidden.
  if (awaitingReveal && resumePanel) {
    awaitingReveal=false
    void Promise.resolve().then(resumePanel)
  }
  lastVisibleTree=dashboardTree()
  return lastVisibleTree
}

function sharedWorkspaceSummary(id:string) {
  const latest=read(repositoryRead)
  if (latest?.loading || latest?.projectId!==id) return <Spinner label="Reading shared workspaces"/>
  const result=latest.shared
  if (!result) return <Text muted>Could not verify workspaces on this server. Refresh to retry.</Text>
  return <Stack gap="xs">
    <Text>{result.count===null ? 'Partial workspace list' : result.count+(result.count===1?' workspace':' workspaces')}</Text>
    {result.branches.map((branch,index)=><Text key={String(index)} size="sm">{branch}</Text>)}
    <Text muted size="xs">GitHub activity requires a local Git checkout.</Text>
  </Stack>
}

function workspaceSummary(project:Project,all:ProjectInventory,showIdle:boolean) {
  if (project.hidden) return <Text muted>This project is hidden in Orca. Unhide it to view activity.</Text>
  const git=eligibleRepository(project)
  const active=all.nativeSessions?.filter(s=>s.projectId===project.id && s.local===project.local && s.state!=='done') ?? []
  const extra=active.filter(s=>!git || !s.branch)
  if (git && !extra.length && (!showIdle || active.length)) return null
  const counts=[
    project.workspaces===null ? 'Workspace count unknown' : project.workspaces+(project.workspaces===1?' workspace':' workspaces'),
    project.working===null ? 'Agent count unknown' : project.working+' working',
    project.waiting===null ? '' : project.waiting+' waiting'
  ].filter(Boolean)
  const rows=extra.length ? extra.slice(0,4).map(s=>(s.branch || s.workspaceName)+' · '+s.provider+' · '+s.state)
    : project.workspaceLabels ?? []
  return <Card title="Orca workspaces">
    <Text>{counts.join(' · ')}</Text>
    {rows.map((text,i)=><Text key={String(i)} size="sm">{text}</Text>)}
    {project.partial && <Text muted size="xs">Some workspace activity could not be read. Refresh to retry.</Text>}
    {!git && <Text muted size="xs">GitHub activity requires a local Git checkout.</Text>}
  </Card>
}

function dashboardTree() {
  const coordinator = read(snapshot)
  const report=read(overview)
  const current=coordinator && !newerRepository(coordinator,report) ? coordinator : null
  const all = read(inventory)
  const selected = read(selectedProject)
  const project = all?.projects.find(item=>item.id===selected)
  const inspection = read(projectSelection)?.inspectOnly
  const sharedProject = inspection?.sharedServer ? inspection : undefined
  const data = project && current?.repositoryId === project.id && eligibleRepository(project) ? current : null
  const stopPending = read(stopping)
  const opened=read(openIntent)
  const intent=opened && matchesIntent(opened) ? opened : null
  const pending = read(busy) || stopPending || !!intent && intent.token===read(completedToken)
  const failure = read(error)
  const screen=read(drawer)
  const tab=screen==='activity' || intent ? screen : null
  const protection = data?.readiness.find(item => item.label === 'Branch protection')
  const stale = data?.readiness.some(item => item.label === 'Discovery' && !item.ready)
  const protectedBranch = !stale && protection?.detail === 'Enabled'
  const queue = data?.guardedQueueEligible === true && data?.mode === 'automatic'
  const shared=data && !read(overviewError) ? report?.projects.find(p=>matchesProject(data,p)) : undefined
  const at=report?.observedAt ?? 0
  const tasks=data?projectTasks(data,shared ?? undefined,at):[]
  const work=selectedWork(project,[{repository:data ? repositoryOrigin(data):undefined,tasks}])
  const measured=!!data && completeRows(data,shared ?? undefined,at)
  const roster=data && rosterProject(data,read(overviewError) ? null : report)
  const team=data && observedTeam(data,shared ?? undefined,at)
  const stopProject=coordinator?.controls.includes('emergencyStop') && coordinator.repositoryId
  const stopTarget=stopProject ? all?.projects.find(p=>p.id===stopProject) : undefined
  const sameSharedName=stopTarget && sharedProject && normalizeProjectText(stopTarget.name)===normalizeProjectText(sharedProject.name)
  const stopLabel=stopProject && stopProject!==selected
    ? 'Emergency stop · '+(stopTarget?.name ?? stopProject)+(sameSharedName ? ' (local Git)' : '') : 'Emergency stop'
  return <Box key="autopilot" gap="md" padding="md" border radius="lg" background="card">
    <Stack key="dashboard-header" gap="sm">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="sm" align="center">{glyph('assets/autopilot.png',28)}<Heading>Workstream for Orca</Heading></Row>
        <Row gap="xs" align="center">
          {project && !inspection && <Button variant="ghost" size="sm" icon={tab?undefined:'activity'}
            onPress={()=>{
              if (read(openIntent)) { resetOperatorSelection(); reconcileOperatorSelection() }
              set(drawer,tab ? null : 'activity')
            }}>{tab ? 'Back to dashboard' : 'Activity'}</Button>}
          <Box width={28} height={28} shrink={false} align="center" justify="center">
            {read(manualRefresh) ?
              <Spinner label="Refreshing" labelHidden/> :
              <IconButton icon="refresh" label="Refresh" variant="ghost" size="sm" disabled={read(inventoryLoading)}
                onPress={refreshManually}/>}
          </Box>
        </Row>
      </Row>
      {stopProject && canStopProject(stopProject) &&
        <Button disabled={stopPending} onPress={()=>request({type:'emergencyStop',projectId:stopProject})}>{stopLabel}</Button>}
      {failure && <Card title="Request failed"><Text>{failure}</Text></Card>}
      {projectPicker(all?.projects ?? [],selected,project ? undefined : inspection)}
      {all?.directoryPartial && <Text size="xs" muted>Some projects could not be listed.</Text>}
      {all && !all.directoryPartial && !all.projects.length && <Text muted>No Orca projects found.</Text>}
    </Stack>
    {read(inventoryError) && <Card title="Inventory unavailable"><Text>{read(inventoryError)}</Text></Card>}
    {selected && !all && read(inventoryLoading) && <Spinner label="Loading project inventory"/>}
    {selected && !project && !inspection && all && <Text muted>The current inventory does not include this project.</Text>}
    {project && all && !inspection && (!tab || tab==='activity') &&
      workspaceSummary(project,all,(!work.open.length && !work.issues.length && !work.merged.length) || !!work.unavailable || tab==='activity')}
    {sharedProject ? <Card title={sharedProject.kind==='git' ? 'Shared Git repository' : 'Shared folder'}>
      {project ? <>
        <Text>{sharedProject.name+' is shared by '+sharedProject.sharedServer+'.'}</Text>
        {sharedWorkspaceSummary(sharedProject.id)}
      </> : <Text muted>{sharedProject.name+' is unavailable on '+sharedProject.sharedServer+'.'}</Text>}
    </Card> : inspection ? <Card title={inspection.name}>
      <Text muted>{project ? 'Multiple checkouts share this registration ID.' : 'This checkout is unavailable.'}</Text>
    </Card> : !data && (!project || eligibleRepository(project)) && (!tab || !project) && aggregateDashboard(all,current,selected,project)}
    {data && !tab && <Stack key={project!.id} gap="md">
      {metricStrip(tasks,work,measured || !data.onboarded,true,project!.id,all,roster ?? undefined,queueTasksComplete(data,shared,at))}
      {deliveryHome(project!.id,work)}
      <Separator/>
      {teamSection([roster!],work,all,project!.id,data.status==='Paused'?project!.id:undefined)}
      <Separator/>
      {pipeline(data,pending,tasks,team?.ledger?.status==='current'?team.ledger.claims:[],work)}
      <Separator/>
      <Stack key="policy-summary" gap="xs">
        {policyRow('assets/shield.png','Protected default branch', protectedBranch ? 'Enabled' : stale ? 'Unknown' : protection?.detail === 'Disabled' ? 'Disabled' : 'Unknown', protectedBranch ? 'success' : 'neutral')}
        {policyRow('assets/lock.png','Distributed task ownership',team?.ledger?.status === 'current' ? 'Observed' : team?.ledger?.status === 'stale' ? 'Stale' : team?.ledger?.status === 'partial' ? 'Partial' : data.repositoryId ? 'Unknown' : 'Awaiting project',team?.ledger?.status === 'current' ? 'success' : 'neutral')}
        {policyRow('assets/merge.png','Quality-gated merging',queue && !stale ? 'Automatic' : data.mode === 'automatic' ? 'Unavailable' : modeLabels[data.mode],queue && !stale ? 'success' : 'neutral')}
      </Stack>
    </Stack>}
    {project && !inspection && tab==='activity' && projectActivity(work.sources[0]?.activity.repository ?? (data ? repositoryOrigin(data) : undefined),
      work.sources[0]?.activity,data,{loading:work.loading,unavailable:work.unavailable})}
    {data && intent && tab==='presence' && presenceSettings(data,intent)}
    {data?.issueRepository && intent && tab==='readiness' && studioReadiness(intent,pending)}
    {data?.issueRepository && intent && tab==='createIssue' && creationForm(intent,pending)}
    {data?.issueRepository && intent && tab==='designate' && intakeForm(intent,pending)}
    {data && intent && tab==='mode' && <Select label="Automation mode" value={data.mode} disabled={pending || !data.modes.length}
      options={(Object.keys(modeLabels) as AutomationMode[]).map(mode=>({value:mode,label:modeLabels[mode],disabled:!data.modes.includes(mode)}))}
      onChange={value=>{const mode=data.modes.find(m=>m===value);if(mode) return confirmOperator(intent,{mode})}}/>}
    {data && intent && tab && ['start','pause','finishOnboarding','sync'].includes(tab) && <Stack gap="sm">
      <Heading level={2}>{project!.name}</Heading>
      {tab==='start' && <Text>Starting claims ready issues and can launch agents and publish draft pull requests.</Text>}
      {tab==='finishOnboarding' && <Text>Allow Workstream for Orca to read designated issues and shared activity for this repository.</Text>}
      {tab==='sync' && data.status==='Running' && <Button disabled={pending} onPress={()=>confirmOperator(intent)}>Sync now</Button>}
      {data.controls.map(type=>type===tab && <Button key={type} disabled={pending} onPress={()=>confirmOperator(intent)}>{controlLabels[type]}</Button>)}
    </Stack>}
  </Box>
}
