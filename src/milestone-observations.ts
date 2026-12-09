import {completedGoal,goalHistoryLimit,isOpenGoal} from './pull-goal.ts'

// Enrichment is separate from the dashboard query so an inaccessible rule or a
// large check suite cannot suppress the normal issue and PR feeds.
const fields=`number headRefOid reviewDecision author{login}
  milestoneCommits:commits(last:1){totalCount pageInfo{hasPreviousPage} nodes{commit{oid
    statusCheckRollup{state contexts(first:30){totalCount pageInfo{hasNextPage} nodes{
      __typename ... on CheckRun{name startedAt completedAt status conclusion checkSuite{app{databaseId}}}
      ... on StatusContext{context state createdAt}
    }}}}}}
  milestoneReviews:reviews(first:30){totalCount pageInfo{hasNextPage} nodes{submittedAt state authorCanPushToRepository author{__typename login} commit{oid}}}
  milestoneHeadEvents:timelineItems(first:1,itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT]){pageInfo{hasNextPage} nodes{__typename}} `
const rules=`milestoneBase:defaultBranchRef{name
  branchProtectionRule{requiresStatusChecks requiredStatusChecks{context app{databaseId}} requiresApprovingReviews
    requiredApprovingReviewCount requiresCodeOwnerReviews requireLastPushApproval}
  refUpdateRule{requiredStatusCheckContexts requiredApprovingReviewCount requiresCodeOwnerReviews}
  rules(first:100){pageInfo{hasNextPage} nodes{type parameters{
    ... on RequiredStatusChecksParameters{requiredStatusChecks{context integrationId}}
    ... on PullRequestParameters{requiredApprovingReviewCount requireCodeOwnerReview requireLastPushApproval requiredReviewers{__typename}}
  }}}}`
type Pull={baseRefName:string;number:number;headRefOid:string;createdAt:string;mergedAt?:string;reviewDecision?:string|null;goalIssue?:{totalCount?:number};state?:string;isCrossRepository?:boolean;isDraft?:boolean;commits?:{totalCount?:number}}
type Detail=Pick<Pull,'number'|'headRefOid'|'reviewDecision'> & {milestoneCommits:{totalCount?:number};milestoneReviews:unknown;milestoneHeadEvents:unknown;author:unknown}
export type MilestoneCache=Map<number,{at:number;detail:Detail}>
type Repository={id:string;nameWithOwner:string;defaultBranchRef?:{name:string};open?:{nodes?:Pull[];pageInfo?:{hasNextPage:boolean}};goalHistory?:{nodes?:Pull[]};milestoneBase?:unknown}
type Reply={data:{viewer?:{id:string};repository:Repository};errors?:{path?:unknown[]}[]}

export async function enrichMilestones(reply:Reply,fetch:(document:string)=>Promise<Reply>,cache:MilestoneCache,extra?:Record<string,unknown>[]) {
  const repo=reply.data.repository, base=repo.defaultBranchRef?.name, now=Date.now()
  if (!base || (!extra && repo.open?.pageInfo?.hasNextPage!==false) || !Array.isArray(repo.open?.nodes) || !repo.id ||
      typeof repo.nameWithOwner!=='string' || !reply.data.viewer?.id) return
  const repository=repo.nameWithOwner.toLowerCase()
  const available=[...repo.open.nodes,...(extra ?? []) as Pull[]]
  const open=available.filter(p=>p?.commits?.totalCount && isOpenGoal(p,repository,base))
  const ordinary=available.filter(p=>p?.baseRefName===base && p.state==='OPEN' && p.isCrossRepository===false &&
    p.isDraft===false && p.commits?.totalCount && !open.includes(p)).slice(0,6)
  open.push(...ordinary)
  if (!open.length) return
  const recent=Array.isArray(repo.goalHistory?.nodes) ? repo.goalHistory.nodes.slice(0,goalHistoryLimit) : []
  const history=open.some(p=>!ordinary.includes(p)) ? recent.filter(p=>completedGoal(p,repository,base,now)).slice(0,36) : []
  if (ordinary.length) history.push(...recent.filter(p=>p?.state==='MERGED' && p.baseRefName===base &&
    p.isCrossRepository===false && p.goalIssue?.totalCount===0 && !history.includes(p)).slice(0,6))
  const targets=[...open,...history].filter(p=>Number.isSafeInteger(p.number) && p.number>0)
  const retained=new Set(history.map(p=>p.number))
  for (const id of cache.keys()) if (!retained.has(id)) cache.delete(id)
  const pending=targets.filter(p=>{
    const saved=cache.get(p.number)
    if (saved && now-saved.at<15*60_000 && saved.detail.headRefOid===p.headRefOid) {
      Object.assign(p,saved.detail)
      return false
    }
    return true
  })
  for (let start=0;start<pending.length;start+=6) {
    const batch=pending.slice(start,start+6)
    const document='query MilestoneDetails($owner:String!,$name:String!){viewer{id} repository(owner:$owner,name:$name){id nameWithOwner '+
      (start===0 ? rules : '')+batch.map(p=>' p'+p.number+':pullRequest(number:'+p.number+'){'+fields+'}').join(' ')+'}}'
    let response:Reply
    try {response=await fetch(document)} catch {break}
    const data=response?.data?.repository as Repository & Record<string,unknown> | undefined
    if (!data || data.id!==repo.id || response.data.viewer?.id!==reply.data.viewer.id) break
    const errors=Array.isArray(response.errors) ? response.errors : []
    if (errors.some(e=>!Array.isArray(e?.path) || e.path.length<2)) continue
    if (start===0 && !errors.some(e=>e.path?.[1]==='milestoneBase') && (data.milestoneBase as {name?:string})?.name===base)
      repo.milestoneBase=data.milestoneBase
    for (const p of batch) {
      const key='p'+p.number, detail=data[key] as Detail|undefined
      if (!detail || errors.some(e=>e.path?.[1]===key) || detail.number!==p.number || detail.headRefOid!==p.headRefOid ||
          p.reviewDecision!==undefined && p.reviewDecision!==detail.reviewDecision ||
          p.commits?.totalCount!==undefined && detail.milestoneCommits?.totalCount!==p.commits.totalCount) continue
      Object.assign(p,detail)
      if (retained.has(p.number)) cache.set(p.number,{at:now,detail})
    }
  }
}
