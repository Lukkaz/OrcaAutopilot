import { latestTime, sourceTime } from './activity-time'
import { reportedProgress } from './effort'
import type { GhRunner } from './github'
import type { DashboardTask, TaskStage } from './protocol'
import { display, readLedger, type ProgressClaim } from './worker-observability'
import { parseSharedStage, type SharedStage } from './shared-stage'

type Issue = { updatedAt?:string; number:number; title:string }
type Pull = {
  updatedAt?:string; number:number; headRefName:string; headRefOid:string; isCrossRepository:boolean
  state:string; reviewDecision:string|null; mergeable:string
  commits:{nodes:{commit:{oid:string; statusCheckRollup:{state:string}|null}}[]}
}

function observed(task:DashboardTask,state:string,stage:TaskStage) {
  task.state = state
  task.stage = stage
  return task
}

const reportedStages:Partial<Record<SharedStage['state'],TaskStage>> = {
  PROVISIONING:'active', IMPLEMENTING:'active', IMPLEMENTATION_VALIDATION:'active', PR_CREATED:'review', REVIEWING:'review',
  CI_PENDING:'ci', REMEDIATION_REQUIRED:'blocked', REMEDIATING:'active', READY_TO_MERGE:'merge', MERGING:'merge',
  FAILED:'blocked', BLOCKED:'blocked', RECOVERY_REQUIRED:'blocked', CANCELLED:'blocked'
}

function withOwnerReport(task:DashboardTask,claim:ProgressClaim,report?:SharedStage) {
  const stage=report && reportedStages[report.state]
  if (!report || !stage || claim.state!=='active' || claim.expiresAt<=Date.now() ||
      (task.head && task.head!==report.head)) return task
  const hasRepair=['REMEDIATING','REMEDIATION_REQUIRED'].includes(report.state)
  if (task.stage==='complete' || (task.stage==='blocked' && !(task.state==='CI failed' && hasRepair))) return task
  if (!task.pr && ['review','ci','merge'].includes(stage)) return task
  if (stage==='merge' && ['CI pending','Review required'].includes(task.state)) return task
  if (report.role) task.role=report.role
  Object.assign(task,reportedProgress(report,Date.now()))
  if (report.provider) task.agent=report.provider
  task.retries=report.attempts
  task.activity.unshift(claim.developer+' reported '+report.state.toLowerCase().replace(/_/g,' ')+' at '+new Date(report.at).toISOString())
  return observed(task,report.state,stage)
}

/** Observational only. A rollup cannot establish repository policy or authorize a merge. */
export function projectIssue(repository:string, claim:ProgressClaim, issue:Issue, pr?:Pull|null):DashboardTask {
  const expired = claim.state === 'active' && claim.expiresAt <= Date.now()
  const task:DashboardTask = {
    id:String(issue.number), issue:'#'+issue.number, title:display(issue.title,140), stage:expired?'blocked':'active',
    ...(claim.execution ? {execution:claim.execution} : {}),
    activityAt:latestTime(sourceTime(issue.updatedAt),claim.claimedAt),
    state:expired?'Lease expired':'Claimed', dependencies:[], retries:0, actions:[],
    validation:'Execution claimed by '+claim.developer,
    activity:['Last claim heartbeat '+new Date(claim.heartbeatAt).toISOString()]
  }
  if (!claim.pr) return task
  if (!pr || pr.number!==claim.pr || pr.isCrossRepository!==false || pr.headRefName!==claim.branch ||
      !/^[a-f0-9]{40}$/.test(pr.headRefOid)) {
    task.validation = 'GitHub could not confirm the pull request recorded for this issue.'
    return observed(task,'PR unverified','blocked')
  }
  task.activityAt=latestTime(task.activityAt,sourceTime(pr.updatedAt))
  task.pr = 'https://github.com/'+repository+'/pull/'+pr.number
  task.head = pr.headRefOid
  const head = pr.commits?.nodes?.find(node=>node?.commit?.oid===pr.headRefOid)
  const ci = head?.commit.statusCheckRollup?.state
  task.validation = ['PR #'+pr.number+' at '+pr.headRefOid.slice(0,8), ci ? 'Checks '+ci.toLowerCase() : 'No check result observed',
    pr.reviewDecision ? 'GitHub review '+pr.reviewDecision.toLowerCase().replace(/_/g,' ') : 'No GitHub review decision'].join(' · ')
  if (pr.state==='MERGED') return observed(task,'MERGED','complete')
  if (pr.state==='CLOSED') return observed(task,'PR closed','blocked')
  if (pr.state!=='OPEN') return observed(task,'PR state unknown','blocked')
  if (claim.state==='released') return observed(task,'Ownership released','blocked')
  if (expired) return task
  if (pr.mergeable==='CONFLICTING') return observed(task,'Merge conflict','blocked')
  if (ci==='FAILURE' || ci==='ERROR') return observed(task,'CI failed','blocked')
  if (pr.reviewDecision==='CHANGES_REQUESTED') return observed(task,'Changes requested','blocked')
  if (ci==='PENDING' || ci==='EXPECTED') return observed(task,'CI pending','ci')
  if (pr.reviewDecision==='REVIEW_REQUIRED') return observed(task,'Review required','review')
  return observed(task,'PR open','active')
}

export async function readTeamProgress(repository:string, gh:GhRunner) {
  const records:ProgressClaim[] = []
  const ledger = await readLedger(repository,gh,c=>{
    if (c.state==='active' || c.pr) records.push(c)
  })
  const tasks:DashboardTask[] = []
  let partial = ledger.partial
  records.sort((a,b)=>Number(b.state==='active')-Number(a.state==='active') || b.heartbeatAt-a.heartbeatAt)
  const [owner,name] = repository.split('/')
  for (let i=0;i<records.length;i+=20) {
    const batch = records.slice(i,i+20)
    // Only validated positive ledger issue/PR numbers are interpolated into the static field selection.
    const fields = batch.map((c,n)=>'i'+n+':issue(number:'+c.issue+'){number title updatedAt}'+
      (c.state==='active' ? ' s'+n+':object(expression:"'+ledger.snapshotHead+':progress/'+c.issue+'.json"){... on Blob{oid byteSize isTruncated text}}'+
        ' e'+n+':object(expression:"'+ledger.snapshotHead+':progress/'+c.issue+'.effort.json"){... on Blob{byteSize isTruncated text}}' : '')+
      (c.pr ? ' p'+n+':pullRequest(number:'+c.pr+'){number updatedAt state isCrossRepository headRefName headRefOid reviewDecision mergeable commits(last:1){nodes{commit{oid statusCheckRollup{state}}}}}' : '')).join(' ')
    const query = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner '+fields+'}}'
    let response
    try {
      response = JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name]))
    } catch { partial=true; continue }
    const repo = response?.data?.repository
    if (repo?.nameWithOwner?.toLowerCase()!==repository.toLowerCase()) { partial=true; continue }
    if (response.errors?.length) partial = true
    for (const [n,claim] of batch.entries()) {
      const issue = repo['i'+n]
      if (issue?.number!==claim.issue || typeof issue.title!=='string') { partial=true; continue }
      const row = projectIssue(repository,claim,issue,repo['p'+n])
      if (row.state==='PR unverified') partial=true
      const blob=repo['s'+n]
      let report:SharedStage|undefined
      if (blob && claim.generation && claim.execution && claim.state==='active') {
        if (blob.isTruncated===false && blob.byteSize<=2048 && typeof blob.text==='string') {
          try {
            const identity={...claim,generation:claim.generation,execution:claim.execution}
            const stage=JSON.parse(blob.text)
            // The sibling file is the sole public source of effort. The v1 stage contains no estimate.
            if (!('effort' in stage) && !('eta' in stage) && !('effortState' in stage)) report=parseSharedStage(stage,identity)
            const sibling=repo['e'+n]
            if (report && sibling?.isTruncated===false && sibling.byteSize<=1024 && typeof sibling.text==='string' &&
                typeof blob.oid==='string' && /^[a-f0-9]{40}$/.test(blob.oid)) {
              const extra=JSON.parse(sibling.text)
              if (extra?.version===1 && extra.stageOid===blob.oid) report=parseSharedStage({...report,
                effort:extra.effort,eta:extra.eta,effortState:extra.effortState},identity)
            }
          } catch { /* Malformed reports cannot supply a stage. */ }
        }
        if (!report) partial=true
      }
      tasks.push(withOwnerReport(row,claim,report))
    }
  }
  return {tasks,partial,ledger}
}
