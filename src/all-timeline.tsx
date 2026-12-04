import { atom, Badge, Box, Button, host, List, ListItem, plugin, read, RelativeTime, Row, set, Stack, Text, type Tone } from 'orca'
import type { DashboardTask, OverviewProject } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { pullState } from './repository-work'
import { timelineUrl, type TimelineItem } from './timeline-item'

type Issue = RepositoryActivity['issues'][number]
type Pull = RepositoryActivity['pulls'][number]
type FeedRow = TimelineItem & {
  key:string
  title:string; status:string; tone:Tone; updatedAt?:number; pulls?:number[]
}
type Repo = {
  projectId:string; repository:string; tasks:Map<number,{task:DashboardTask;projectId:string}>; activity?:RepositoryActivity
}
const validRepo=/^[\w.-]+\/[\w.-]+$/
const taskTones:Record<DashboardTask['stage'],Tone>={queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',blocked:'danger',complete:'success'}
const beforeMerge=new Set(['IMPLEMENTING','REMEDIATING','IMPLEMENTATION_VALIDATION','PR_CREATED','REVIEWING',
  'CI_PENDING','REMEDIATION_REQUIRED','READY_TO_MERGE','MERGING'])

function time(value:number|undefined) {
  return typeof value==='number' && Number.isFinite(value) && value>0 ? value : 0
}
function prettyState(task:DashboardTask) {
  if (task.state==='CLEANUP_PENDING') return 'Cleanup pending'
  if (task.stage==='complete' || task.state==='MERGED') return 'Merged'
  return task.state.slice(0,1).toUpperCase()+task.state.slice(1).toLowerCase().replace(/_/g,' ')
}
function groupRepositories(projects:readonly OverviewProject[]) {
  const repos=new Map<string,Repo>()
  for (const project of projects) {
    if (!validRepo.test(project.repository)) continue
    const key=project.repository.toLowerCase()
    const repo:Repo=repos.get(key) ?? {projectId:project.projectId,repository:project.repository,tasks:new Map()}
    for (const task of project.tasks) {
      if (!/^#[1-9]\d*$/.test(task.issue)) continue
      const number=Number(task.issue.slice(1))
      const previous=repo.tasks.get(number)?.task
      if (!previous || time(task.activityAt)>time(previous.activityAt) ||
        (time(task.activityAt)===time(previous.activityAt) && task.journal && !previous.journal)) repo.tasks.set(number,{task,projectId:project.projectId})
    }
    const activity=project.repositoryActivity
    if (activity?.repository.toLowerCase()===key && (!repo.activity || activity.observedAt>repo.activity.observedAt)) {
      repo.activity=activity
      repo.projectId=project.projectId
    }
    repos.set(key,repo)
  }
  return repos.values()
}
/** Rank work by the last change to the item. A poll, lease heartbeat or directory refresh cannot move it. */
export function timelineRows(projects:readonly OverviewProject[]):FeedRow[] {
  const rows:FeedRow[]=[]
  for (const repo of groupRepositories(projects)) {
    const {projectId,repository,activity,tasks}=repo
    const issues=new Map<number,{issue:Issue;closed:boolean}>()
    const pulls=new Map<number,{pr:Pull;closed:boolean}>()
    for (const issue of activity?.closedIssues ?? []) issues.set(issue.number,{issue,closed:true})
    for (const issue of activity?.issues ?? []) issues.set(issue.number,{issue,closed:false})
    for (const pr of activity?.closedPulls ?? []) pulls.set(pr.number,{pr,closed:true})
    for (const pr of activity?.pulls ?? []) pulls.set(pr.number,{pr,closed:false})
    const issueRows=new Map<number,FeedRow>()
    const explicit=new Map<string,number>()
    for (const number of new Set([...tasks.keys(),...issues.keys()])) {
      const source=tasks.get(number)
      const task=source?.task
      const observed=issues.get(number)
      if (task?.pr) explicit.set(task.pr.toLowerCase(),number)
      const row:FeedRow={key:repository.toLowerCase()+'/issues/'+number,projectId:source?.projectId ?? projectId,repository,number,kind:'issue',
        title:task?.title || observed?.issue.title || 'Issue #'+number, status:task ? prettyState(task) : observed?.closed ? 'Closed':'Open',
        tone:task ? taskTones[task.stage]:'neutral',updatedAt:Math.max(time(task?.activityAt),time(observed?.issue.updatedAt)) || undefined}
      issueRows.set(number,row)
      rows.push(row)
    }
    // Attach the newest linked PR once. An explicit task binding takes precedence over closing references.
    const newest=[...pulls.values()].sort((a,b)=>time(b.pr.updatedAt)-time(a.pr.updatedAt) || b.pr.number-a.pr.number)
    for (const {pr,closed} of newest) {
      const url='https://github.com/'+repository.toLowerCase()+'/pull/'+pr.number
      const linked=explicit.get(url) ?? pr.issues.find(n=>issueRows.has(n) && !tasks.get(n)?.task.pr)
      const issue=linked===undefined ? undefined : issueRows.get(linked)
      const signal=closed ? {label:'Closed',priority:4} : pullState(pr)
      const tone:Tone=pr.merged?'success':closed?'neutral':signal.priority<1?'danger':signal.priority===1?'warning':'accent'
      if (issue) {
        if (!issue.pulls) {
          issue.pulls=[]
          const managed=tasks.get(issue.number)?.task
          if (!managed) {
            issue.status=pr.merged?'PR merged':closed?'PR closed':signal.label
            issue.tone=tone
          } else if (pr.merged && managed.pr?.toLowerCase()===url && (!pr.url || pr.url.toLowerCase()===url) &&
              managed.head===pr.head && /^[a-f0-9]{40}$/.test(pr.head) && beforeMerge.has(managed.state) &&
              ['active','review','ci','merge'].includes(managed.stage) &&
              time(managed.activityAt)>0 && time(pr.updatedAt)>time(managed.activityAt)) {
            issue.status='PR merged'
            issue.tone='success'
          }
        }
        issue.pulls.push(pr.number)
        if (!tasks.has(issue.number) && issue.pulls.length>1) {
          const open=issue.pulls.map(n=>pulls.get(n)!).filter(item=>!item.closed && !item.pr.merged)
          const urgent=open.map(item=>pullState(item.pr)).filter(state=>state.priority<=0).sort((a,b)=>a.priority-b.priority)[0]
          issue.status=urgent?.label ?? (open.length ? open.length+(open.length===1?' open PR':' open PRs') : issue.pulls.length+' linked PRs')
          issue.tone=urgent?'danger':open.length?'accent':'neutral'
        }
        issue.updatedAt=Math.max(time(issue.updatedAt),time(pr.updatedAt)) || undefined
        continue
      }
      rows.push({key:repository.toLowerCase()+'/pull/'+pr.number,projectId,repository,number:pr.number,kind:'pr',
        title:pr.title,status:signal.label,tone,updatedAt:time(pr.updatedAt) || undefined})
    }
  }
  return rows.sort((a,b)=>time(b.updatedAt)-time(a.updatedAt) || a.key.localeCompare(b.key,'en'))
}

type ActionState={identity:string; checking:boolean; token:string|null; pending?:boolean; message?:string}
const actions=atom<ActionState|null>(null)
export function resetTimelineActions() { set(actions,null) }
function identity(item:TimelineItem) { return JSON.stringify([item.projectId,item.repository,item.kind,item.number]) }
export async function inspectTimelineAgent(item:TimelineItem) {
  const request:ActionState={identity:identity(item),checking:true,token:null}
  set(actions,request)
  try {
    const token=await plugin.request('timeline.agent',item)
    if (read(actions)===request) set(actions,{...request,checking:false,token})
  } catch {
    if (read(actions)===request) set(actions,{...request,checking:false,message:'Agent lookup unavailable. Reopen this row to retry.'})
  }
}
function itemActions(item:TimelineItem,page:number) {
  const url=timelineUrl(item)
  if (!url) return null
  const current=read(actions)
  const state=current?.identity===identity(item) ? current : null
  const reason=state?.checking ? 'Looking for the linked agent…' : 'No verified local agent for this item'
  async function act(kind:'agent'|'task') {
    if (read(actions)?.pending || (kind==='agent' && !state?.token)) return
    const request:ActionState={identity:identity(item),checking:false,token:state?.token ?? null,pending:true}
    set(actions,request)
    try {
      let message=''
      if (kind==='agent') {
        const focused=await plugin.request('timeline.focusAgent',{item,token:request.token!})
        if (!focused) message='Agent changed or is unavailable. Reopen this row to check again.'
      } else {
        const {opened}=await plugin.request('timeline.openTask',{item,page})
        if (opened==='module') message='Select '+item.repository+' #'+item.number+' in Orca Tasks.'
      }
      if (read(actions)===request) set(actions,{...request,pending:false,token:kind==='agent' && message ? null : request.token,message})
    } catch {
      if (read(actions)===request) set(actions,{...request,pending:false,message:kind==='agent'?'Could not open this agent.':'Could not open this task.'})
    }
  }
  return <Stack gap="xs">
    <Row gap="xs" wrap>
      <Button size="xs" disabled={!state?.token || state.pending} tooltip={state?.token?'Focus this agent in Orca':reason}
        onPress={()=>act('agent')}>Open agent</Button>
      <Button size="xs" onPress={()=>host.call('shell.openExternal',{url})}>View on GitHub</Button>
      <Button size="xs" disabled={state?.pending} tooltip={'Open '+item.repository+' #'+item.number+' in Orca Tasks'}
        onPress={()=>act('task')}>Orca Tasks</Button>
    </Row>
    {state?.message && <Text muted size="xs">{state.message}</Text>}
  </Stack>
}

export function timelineList(rows:FeedRow[],projectNames:Map<string,string>,expanded:string|null,
    expand:(key:string|null)=>void,page:number) {
  return <Stack gap="xs">{rows.map(row=>{
    const open=expanded===row.key
    const project=projectNames.get(row.projectId) || row.repository
    const ref=(row.kind==='pr'?'PR #':'#')+row.number
    const item:TimelineItem={projectId:row.projectId,repository:row.repository,kind:row.kind,number:row.number}
    return <Stack key={row.key} gap="xs"><List><ListItem current={open} onPress={()=>{
      expand(open?null:row.key)
      if (open) resetTimelineActions()
      else void inspectTimelineAgent(item)
    }}>
      <Row gap="sm" align="center">
        <Box grow minWidth={0}><Text size="sm" weight="semibold" truncate={!open}>{row.title}</Text></Box>
        <Box shrink={false}><Badge tone={row.tone}>{row.status}</Badge></Box>
      </Row>
      <Row gap="xs" align="center">
        <Box grow minWidth={0}><Text size="xs" muted truncate>{project+' · '+ref}</Text></Box>
        {row.updatedAt && <RelativeTime at={row.updatedAt} format="short" muted/>}
      </Row>
      </ListItem></List>
      {open && itemActions(item,page)}
    </Stack>
  })}</Stack>
}
