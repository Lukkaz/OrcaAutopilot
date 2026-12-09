// Enroll consecutive indexed public PR openings, freeze forecasts at minute 20 and rescore them later.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash,randomUUID} from 'node:crypto'
import {mkdir,readFile,readdir,writeFile,link,unlink} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {readRepositoryActivity} from '../src/repository-activity.ts'
import {createPullMergePool} from '../src/pr-merge-forecast.ts'
import {activityQuery} from '../src/policy.ts'
import {completedGoal,pullGoalFields} from '../src/pull-goal.ts'
import {firstPrReport,mergeBaseline,summarize} from './eta-trial-metrics.mjs'

const candidatePool=createPullMergePool()
const minute=60_000
const [mode,output,...args]=process.argv.slice(2)
if (!output || !['enroll','capture','score','first-pr-score'].includes(mode))
  throw Error('Usage: node scripts/live-eta-cohort.mjs enroll OUT START_ISO END_ISO [LIMIT] | capture OUT PREVIOUS_RELEASE_ROOT | score OUT | first-pr-score JOURNAL_JSON')
const dir=resolve(output)
const planPath=join(dir,'plan.json')
const execute=promisify(execFile)
const read=async file=>JSON.parse(await readFile(file,'utf8'))
async function existing(file) {
  try { return await read(file) } catch (e) { if (e.code!=='ENOENT') throw e }
}
async function freeze(file,data) {
  const temp=file+'.'+randomUUID()+'.tmp'
  await writeFile(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx'})
  try {await link(temp,file)} finally {await unlink(temp)}
}
async function graphql(query,variables) {
  const argv=['api','--hostname','github.com','graphql','-f','query='+query]
  for (const [name,value] of Object.entries(variables)) argv.push(typeof value==='number'?'-F':'-f',name+'='+value)
  const raw=JSON.parse((await execute('gh',argv,{maxBuffer:16*1024*1024,timeout:45_000,windowsHide:true})).stdout)
  if (!raw.data || raw.errors?.length) throw Error('GitHub returned an incomplete trial read')
  return raw.data
}
async function fingerprint(src) {
  const hash=createHash('sha256')
  for (const name of (await readdir(src)).filter(f=>/\.tsx?$/.test(f) && !f.includes('.test.')).sort()) {
    hash.update(name+'\0').update((await readFile(join(src,name),'utf8')).replaceAll('\r\n','\n')).update('\0')
  }
  return hash.digest('hex')
}
const caseFile=t=>join(dir,encodeURIComponent(t.repo)+'--'+t.number+'.json')
function matchesEnrollment(c,t) {
  return c.repo===t.repo && c.repositoryId===t.repositoryId && c.number===t.number && c.opened===t.opened && c.checkpoint===t.checkpoint
}
const events=`history:timelineItems(last:20,itemTypes:[CLOSED_EVENT,REOPENED_EVENT,MERGED_EVENT]) {
 pageInfo {hasPreviousPage} nodes {__typename ... on ClosedEvent {createdAt} ... on ReopenedEvent {createdAt} ... on MergedEvent {createdAt}}}`
async function inspect(t,scoring=false) {
  const [owner,name]=t.repo.split('/')
  const fields=scoring?'number baseRefName mergedAt closedAt '+events+' '+pullGoalFields:'number state createdAt headRefName mergedAt closedAt closingIssuesReferences(first:1){totalCount nodes{number repository{id}}} '+events
  const data=await graphql(`query($o:String!,$r:String!,$n:Int!){viewer{id} repository(owner:$o,name:$r){
    id nameWithOwner defaultBranchRef{name} pullRequest(number:$n){${fields}}}}`,{o:owner,r:name,n:t.number})
  const repo=data.repository, pr=repo?.pullRequest
  if (repo?.id!==t.repositoryId || repo?.nameWithOwner?.toLowerCase()!==t.repo ||
      pr?.number!==t.number || Date.parse(pr.createdAt)!==t.opened || !data.viewer?.id) throw Error('Trial identity changed')
  return {repo,pr,viewer:data.viewer.id}
}
function openAt(pr,at) {
  const history=pr.history
  if (!Array.isArray(history?.nodes)) return null
  const events=history.nodes.filter(e=>Date.parse(e.createdAt)<=at)
  if (!events.length) return history.pageInfo?.hasPreviousPage===false ? true : null
  return events.at(-1).__typename==='ReopenedEvent'
}
function timing(point) {
  if (!Number.isFinite(point?.eta)) return
  const {eta,etaLow:low,etaHigh:high,samples,censored,nonMerges,localSamples,donorSamples,donorRepositories,
    localCensored,donorCensored,localNonMerges,donorNonMerges}=point
  return {eta,low,high,samples,censored,nonMerges,localSamples,donorSamples,donorRepositories,
    localCensored,donorCensored,localNonMerges,donorNonMerges}
}
async function forecast(reader,t,pr,viewer,query,prMergePool) {
  let issueRecord
  const activity=await reader(t.repo,query,{repositoryId:t.repositoryId,viewerId:viewer,
    prMergePool,branchNames:[pr.headRefName],branches:[],records:[],archive:{},save:async()=>{},
    journal:{records:[],save:async rows=>{issueRecord=rows.find(r=>r.pull===t.number && r.opened===t.opened)}}})
  const row=[...activity.pulls,...(activity.branchEvidence?.pulls??[])].find(r=>r.number===t.number && !r.merged)
  return {issue:issueRecord?.issue??row?.branchIssue,merge:timing(row?.prMergeForecast),
    cohortShadow:timing(row?.prMergeForecastCohortShadow),sparseShadow:timing(row?.prMergeForecastShadow),gateShadow:timing(row?.prMergeForecastGateShadow),
    issueClosure:timing(issueRecord&&{eta:issueRecord.eta,etaLow:issueRecord.low,etaHigh:issueRecord.high}),
    observedPull:!!row,reason:row?.prMergeForecastReason??(row?'insufficient-history-or-gates':'no-observed-row'),
    issueReason:row?.goalForecastReason,stage:{ci:row?.prMergeCi??row?.goalSteps?.ci,
      review:row?.prMergeSteps?.review??row?.goalSteps?.review??row?.review,head:row?.head,base:row?.base,basePull:row?.prMergeBasePull},
    observedAt:activity.observedAt,issuedAt:Date.now()}
}
async function capture(t,previous) {
  const file=caseFile(t)
  const prior=await existing(file)
  if (prior) {
    if (!matchesEnrollment(prior,t)) throw Error('Saved capture does not match the enrolled PR')
    return
  }
  await sleep(Math.max(0,t.checkpoint-Date.now()))
  const result={...t,startedAt:Date.now()}
  if (result.startedAt>=t.checkpoint+minute) result.status='missed checkpoint'
  else try {
    const {pr,viewer}=await inspect(t)
    result.openAt20=openAt(pr,t.checkpoint)
    const links=pr.closingIssuesReferences
    if (links?.totalCount===1 && links.nodes?.length===1 && links.nodes[0]?.repository?.id===t.repositoryId)
      result.issue=links.nodes[0].number
    if (!result.openAt20 || pr.state!=='OPEN') result.status=result.openAt20===false?'closed before checkpoint':'no live target'
    else {
      const reads=new Map()
      async function query(args) {
        const key=JSON.stringify(args)
        if (!reads.has(key)) reads.set(key,activityQuery(args))
        const raw=await reads.get(key)
        const repo=JSON.parse(raw).data?.repository
        if (result.baselineAt===undefined && repo?.id===t.repositoryId && repo.nameWithOwner?.toLowerCase()===t.repo &&
            Array.isArray(repo.goalHistory?.nodes)) {
          result.baselineAt=Date.now()
          const history=repo.goalHistory.nodes.filter(p=>p && p.number!==t.number)
          result.mergeBaseline=mergeBaseline(history,t.opened,result.baselineAt)
          if (result.issue) {
            const closures=history.map(p=>completedGoal(p,t.repo,repo.defaultBranchRef?.name,result.baselineAt)).filter(Boolean)
            result.issueBaseline=mergeBaseline(closures.map(g=>({number:g.pull,createdAt:new Date(g.opened).toISOString(),
              mergedAt:new Date(g.closed).toISOString()})),t.opened,result.baselineAt)
          }
        }
        return raw
      }
      // Both versions start at the same checkpoint and share identical wire reads.
      const forecasts=await Promise.allSettled([forecast(readRepositoryActivity,t,pr,viewer,query,candidatePool),forecast(previous,t,pr,viewer,query)])
      for (const [i,name] of ['candidate','released'].entries()) {
        if (forecasts[i].status==='fulfilled') result[name]=forecasts[i].value
        else result[name+'Error']=String(forecasts[i].reason?.message??'read failed').slice(0,240)
      }
      result.status=result.candidate || result.released ? 'captured' : 'read failed'
    }
  } catch (err) {result.status='read failed';result.error=String(err.message).slice(0,240)}
  try {await freeze(file,result)} catch (e) {if (e.code!=='EEXIST') throw e}
}
async function score(plan) {
  const result={merge:[],issueClosure:[]}
  for (const t of plan.targets) {
    const rec=await existing(caseFile(t))
    if (rec && !matchesEnrollment(rec,t)) throw Error('Saved capture does not match the enrolled PR')
    let current
    try {current=await inspect(t,true)} catch { /* Keep failed outcome lookups in the denominator. */ }
    const reconstructed=current ? openAt(current.pr,t.checkpoint) : null
    const disputed=rec?.openAt20!=null && reconstructed!=null && rec.openAt20!==reconstructed
    const openAt20=disputed ? null : (rec?.openAt20??reconstructed)

    for (const endpoint of Object.keys(result)) {
      const issue=rec?.issue
      const merge=endpoint==='merge'
      const targetVerified=merge || Number.isInteger(issue)
      const row={repo:t.repo,number:t.number,openAt20,targetVerified,onTime:false,status:rec?.status??'missing capture'}
      if (disputed) row.status='inconsistent checkpoint history'
      else if (targetVerified && (rec?.status==='captured' || rec?.status==='read failed' && rec?.baselineAt!==undefined)) {
        for (const arm of ['candidate','released']) {
          const observation=rec[arm]
          if (observation && observation.observedAt>=t.checkpoint && observation.observedAt<=observation.issuedAt && observation.issuedAt>=t.checkpoint && observation.issuedAt<t.checkpoint+minute && (merge || observation.issue===issue)) {
            row[arm]=observation[endpoint]
            if (arm==='candidate' && merge) {
              row.cohortShadow=observation.cohortShadow
              row.sparseShadow=observation.sparseShadow
              row.gateShadow=observation.gateShadow
            }
            if (arm==='released' && !observation[endpoint] && observation.observedPull) row.releasedAbstained=true
          }
        }
        const baselineTime=rec.baselineAt
        if (baselineTime>=t.checkpoint && baselineTime<t.checkpoint+minute)
          row.baseline=merge ? rec.mergeBaseline : rec.issueBaseline
        row.onTime=[rec.candidate?.issuedAt,rec.released?.issuedAt,baselineTime].some(at=>at>=t.checkpoint && at<t.checkpoint+minute)
        row.status=rec.status==='read failed' ? 'reader failures' : row.onTime?'open':'late read'
        if (current) {
          const {pr,repo}=current
          const goal=!merge && completedGoal(pr,t.repo,repo.defaultBranchRef?.name,Date.now())
          const end=merge ? Date.parse(pr.mergedAt) : goal && goal.issue===issue ? goal.closed : NaN
          if (Number.isFinite(end)) {
            row.actual=end
            row.status='resolved'
            // A model cannot take credit for publishing after the observed finish.
            const lastEligible=Math.min(end,Date.parse(pr.mergedAt))
            if (lastEligible<=rec.candidate?.issuedAt) {
              delete row.candidate
              delete row.cohortShadow
              delete row.sparseShadow
              delete row.gateShadow
            }
            if (lastEligible<=rec.released?.issuedAt) delete row.released
            if (lastEligible<=baselineTime) delete row.baseline
          } else if (pr.state!=='OPEN') row.status=pr.state==='MERGED'?'merge without verified issue closure':'closed without merge'
        } else row.status='outcome unavailable'
      } else if (rec?.status==='captured') row.status='no verified issue target'
      result[endpoint].push(row)
    }
  }
  return {asOf:new Date().toISOString(),enrollment:plan.targets.length,byTarget:Object.fromEntries(Object.entries(result).map(([key,rows])=>
    [key,{...summarize(rows),byRepository:Object.fromEntries([...new Set(rows.map(r=>r.repo))].map(repo=>[repo,summarize(rows.filter(r=>r.repo===repo))])),rows}]))}
}
if (mode==='first-pr-score') {
  const stored=await read(dir)
  console.log(JSON.stringify(firstPrReport(Array.isArray(stored) ? stored : stored?.['first-pr.episodes.v1']),null,2))
  process.exit(0)
}
await mkdir(dir,{recursive:true})
if (mode==='enroll') {
  const start=Date.parse(args[0]),end=Date.parse(args[1]),limit=Number(args[2]??12)
  if (!(start<end && end<Date.now() && Date.now()<start+20*minute) || !Number.isInteger(limit) || limit<1 || limit>50)
    throw Error('Choose a closed opening window still younger than 20 minutes, and a limit of 1–50')
  const iso=n=>new Date(n).toISOString().replace(/\.\d{3}Z$/,'Z')
  const criteria='is:pr is:public created:'+iso(start)+'..'+iso(end)+' sort:created-asc'
  const data=await graphql('query($q:String!){search(type:ISSUE,first:100,query:$q){issueCount nodes{... on PullRequest{id number createdAt repository{id nameWithOwner}}}}}',{q:criteria})
  const targets=data.search.nodes.filter(r=>r?.repository?.id && r.id && Number.isInteger(r.number) &&
      Date.parse(r.createdAt)>=Date.parse(iso(start)) && Date.parse(r.createdAt)<=Date.parse(iso(end)))
    .sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)||a.id.localeCompare(b.id)).slice(0,limit)
    .map(r=>({repo:r.repository.nameWithOwner.toLowerCase(),repositoryId:r.repository.id,number:r.number,opened:Date.parse(r.createdAt),checkpoint:Date.parse(r.createdAt)+20*minute}))
  if (!targets.length) throw Error('No indexed openings in the specified window')
  await freeze(planPath,{criteria,indexed:data.search.issueCount,admissionLimit:limit,enrolledAt:Date.now(),targets})
  console.log('Enrolled',targets.length,'of',data.search.issueCount,'indexed openings.')
} else if (mode==='capture') {
  if (!args[0]) throw Error('Supply the previous release directory')
  const priorSrc=resolve(args[0],'src'),plan=await read(planPath)
  const previous=await import(pathToFileURL(join(priorSrc,'repository-activity.ts')))
  const versions={candidate:await fingerprint(resolve(import.meta.dirname,'../src')),released:await fingerprint(priorSrc)}
  const file=join(dir,'versions.json'),prior=await existing(file)
  if (!prior) await freeze(file,versions)
  else if (JSON.stringify(versions)!==JSON.stringify(prior)) throw Error('The trial already uses different source versions')
  await Promise.all(plan.targets.map(t=>capture(t,previous.readRepositoryActivity)))
  console.log('Checkpoint captures finished for',plan.targets.length,'enrolled PRs.')
} else console.log(JSON.stringify(await score(await read(planPath)),null,2))
