// Record one prospective forecast with the dashboard reader, then score saved
// forecasts against GitHub closures. No GitHub state is modified.
import {mkdir,readFile,readdir,writeFile,link,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readRepositoryActivity} from '../src/repository-activity.ts'
import {completedGoal,pullGoalFields} from '../src/pull-goal.ts'
import {activityQuery} from '../src/policy.ts'

const [mode,dir,slug,pr]=process.argv.slice(2)
const minute=60_000
if (!dir || !['capture','score'].includes(mode))
  throw Error('Usage: node scripts/live-issue-eta.mjs capture OUTDIR owner/repo PR | score OUTDIR')
async function publish(file,record) {
  const temp=file+'.'+randomUUID()+'.tmp'
  await writeFile(temp,JSON.stringify(record,null,2),{flag:'wx'})
  try {await link(temp,file)} finally {await unlink(temp)}
}
async function inspect(repo,n,selection) {
  const [owner,name]=repo.split('/')
  const q='query LiveTrial($owner:String!,$name:String!,$n:Int!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner defaultBranchRef{name} pullRequest(number:$n){'+selection+'}}}'
  const raw=JSON.parse(await activityQuery(['api','--hostname','github.com','graphql','-f','query='+q,'-f','owner='+owner,'-f','name='+name,'-F','n='+n]))
  if (raw.errors?.length || raw.data?.repository?.nameWithOwner.toLowerCase()!==repo || !raw.data.viewer?.id) throw Error('Unverified trial source')
  return raw.data
}
if (mode==='capture') {
  const repo=slug?.toLowerCase(),number=Number(pr)
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !Number.isSafeInteger(number) || number<=0) throw Error('Invalid repository or PR')
  const {repository,viewer}=await inspect(repo,number,'number state createdAt headRefName')
  const pull=repository.pullRequest,opened=Date.parse(pull?.createdAt),checkpoint=opened+20*minute
  if (pull?.number!==number || pull.state!=='OPEN' || !Number.isFinite(opened) || Date.now()>=checkpoint)
    throw Error('Enroll an open PR before its 20-minute checkpoint')
  const revision=(await promisify(execFile)('git',['rev-parse','HEAD'])).stdout.trim()
  await mkdir(dir,{recursive:true})
  const file=join(dir,repo.replace('/','-')+'-'+number)
  const plan={repo,number,opened,checkpoint,revision,repositoryId:repository.id,viewerId:viewer.id,enrolledAt:Date.now()}
  try {await publish(file+'.plan.json',plan)} catch(e) {
    if (e.code!=='EEXIST') throw e
    const prior=JSON.parse(await readFile(file+'.plan.json','utf8'))
    if (prior.repo!==repo || prior.number!==number || prior.opened!==opened || prior.revision!==revision ||
        prior.repositoryId!==repository.id || prior.viewerId!==viewer.id) throw Error('Enrollment already exists with different inputs')
    plan.enrolledAt=prior.enrolledAt
  }
  await sleep(Math.max(0,checkpoint-Date.now()))
  const acquisitionStart=Date.now()
  let issued,observedAt,openPullTotal,context,error
  try {
    const activity=await readRepositoryActivity(repo,activityQuery,{repositoryId:repository.id,viewerId:viewer.id,
      branchNames:[pull.headRefName],branches:[],records:[],archive:{},save:async()=>{},
      journal:{records:[],save:async rows=>{issued=rows.find(r=>r.pull===number && r.opened===opened)}}})
    observedAt=activity.observedAt
    openPullTotal=activity.openPullTotal
    const target=[...activity.pulls,...(activity.branchEvidence?.pulls ?? [])].find(p=>p.number===number && !p.merged)
    if (target) context={cohort:target.goalForecastRange?.cohort,reason:target.goalForecastReason,
      head:target.head,ci:target.goalSteps?.ci,review:target.goalSteps?.review}
  } catch(e) {error=e.message}
  const result={...plan,acquisitionStart,issuedAt:Date.now(),observedAt,issue:issued?.issue,eta:issued?.eta,
    medianEta:issued?.simpleEta,source:issued?.source,openPullTotal,context,error}
  await publish(file+'.issued.json',result)
  console.log(JSON.stringify(result))
} else {
  const plans=(await readdir(dir)).filter(n=>n.endsWith('.plan.json'))
  const rows=[]
  for (const name of plans) {
    const plan=JSON.parse(await readFile(join(dir,name),'utf8'))
    let r
    try {r=JSON.parse(await readFile(join(dir,name.replace('.plan.json','.issued.json')),'utf8'))}
    catch(e) {if(e.code!=='ENOENT')throw e;rows.push({repo:plan.repo,number:plan.number,status:Date.now()>=plan.checkpoint+minute ? 'missing issuance' : 'awaiting capture'});continue}
    if (r.repo!==plan.repo || r.number!==plan.number || r.checkpoint!==plan.checkpoint || r.revision!==plan.revision) throw Error('Mismatched trial records')
    const row={repo:r.repo,number:r.number,ageSeconds:(r.issuedAt-r.opened)/1000}
    if (r.issuedAt<r.checkpoint || r.issuedAt>=r.checkpoint+minute) {rows.push({...row,status:'outside checkpoint minute'});continue}
    if (r.error) {rows.push({...row,status:'read failed'});continue}
    const fields=r.eta ? 'number baseRefName mergedAt '+pullGoalFields : 'number state createdAt closedAt'
    // GitHub timestamps have second precision. Use the start of the read so network
    // latency cannot inflate the minimum error on a still-open goal.
    const checkedAt=Math.floor(Date.now()/1000)*1000
    const {repository,viewer}=await inspect(r.repo,r.number,fields)
    if (repository.id!==r.repositoryId || viewer.id!==r.viewerId) throw Error('Trial repository or viewer changed')
    const p=repository.pullRequest
    if (!r.eta) {
      const closedAt=Date.parse(p?.closedAt)
      const closedBefore=p?.number===r.number && Date.parse(p.createdAt)===r.opened &&
        ['CLOSED','MERGED'].includes(p.state) && closedAt>=r.opened && closedAt<=r.checkpoint
      rows.push({...row,status:closedBefore ? 'closed before checkpoint' : 'no forecast'})
      continue
    }
    const g=completedGoal(p,r.repo,repository.defaultBranchRef.name,Date.now())
    if (!g || g.opened!==r.opened || g.issue!==r.issue || g.closed<=r.issuedAt || g.merged<=r.issuedAt) {
      const issue=p?.goalIssue?.nodes?.find(i=>i.number===r.issue && i.repository?.nameWithOwner?.toLowerCase()===r.repo)
      const pending=issue?.state==='OPEN' && (p.state==='OPEN' || p.state==='MERGED' && Date.parse(p.mergedAt)>r.issuedAt)
      if (!pending) {rows.push({...row,status:'no verified post-forecast closure'});continue}
      // For a future verified closure the nearest point can no longer change after
      // the midpoint between the two estimates. Keep this separate from scored errors.
      const pastMidpoint=r.medianEta && checkedAt>(r.eta+r.medianEta)/2
      const closerForFutureClosure=pastMidpoint && r.eta!==r.medianEta
        ? (r.eta>r.medianEta ? 'model' : 'repository median') : undefined
      rows.push({...row,status:'pending',checkedAt:new Date(checkedAt).toISOString(),
        minimumAbsoluteErrorMinutes:Math.max(0,checkedAt-r.eta)/minute,closerForFutureClosure})
      continue
    }
    rows.push({...row,status:'scored',issue:r.issue,eta:new Date(r.eta).toISOString(),closedAt:new Date(g.closed).toISOString(),
      absoluteErrorMinutes:Math.abs(r.eta-g.closed)/minute,
      medianErrorMinutes:r.medianEta ? Math.abs(r.medianEta-g.closed)/minute : undefined})
  }
  const scored=rows.filter(r=>r.status==='scored')
  const paired=scored.filter(r=>Number.isFinite(r.medianErrorMinutes))
  function median(values) {
    if (!values.length) return null
    values.sort((a,b)=>a-b)
    const middle=Math.floor(values.length/2)
    return values.length%2 ? values[middle] : (values[middle-1]+values[middle])/2
  }
  console.log(JSON.stringify({asOf:new Date().toISOString(),enrolled:plans.length,scored:scored.length,
    medianAbsoluteErrorMinutes:median(scored.map(r=>r.absoluteErrorMinutes)),
    paired:{count:paired.length,modelMedianErrorMinutes:median(paired.map(r=>r.absoluteErrorMinutes)),
      repositoryMedianErrorMinutes:median(paired.map(r=>r.medianErrorMinutes))},rows},null,2))
}
