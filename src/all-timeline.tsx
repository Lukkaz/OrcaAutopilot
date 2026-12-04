import { Badge, Box, Button, Link, List, ListItem, RelativeTime, Row, Stack, Text, type Tone } from 'orca'
import type { DashboardTask, OverviewProject } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { pullState } from './repository-work'

type Issue = RepositoryActivity['issues'][number]
type Pull = RepositoryActivity['pulls'][number]
type FeedRow = {
  key:string; projectId:string; repository:string; number:number; kind:'issue'|'pr'
  title:string; status:string; tone:Tone; updatedAt?:number; pulls?:number[]
}
type Repo = {
  projectId:string; repository:string; tasks:Map<number,{task:DashboardTask;projectId:string}>; activity?:RepositoryActivity
}
const validRepo=/^[\w.-]+\/[\w.-]+$/
const taskTones:Record<DashboardTask['stage'],Tone>={queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',blocked:'danger',complete:'success'}

function time(value:number|undefined) {
  return typeof value==='number' && Number.isFinite(value) && value>0 ? value : 0
}
function prettyState(task:DashboardTask) {
  if (task.stage==='complete' || task.state==='MERGED' || task.state==='CLEANUP_PENDING') return 'Merged'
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
    if (activity?.repository.toLowerCase()===key && (!repo.activity || activity.observedAt>repo.activity.observedAt)) repo.activity=activity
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
          if (!tasks.has(issue.number)) {
            issue.status=pr.merged?'PR merged':closed?'PR closed':signal.label
            issue.tone=tone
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

export function timelineList(rows:FeedRow[],projectNames:Map<string,string>,expanded:string|null,
    expand:(key:string|null)=>void,openProject:(id:string)=>void) {
  return <Stack gap="xs">{rows.map(row=>{
    const open=expanded===row.key
    const project=projectNames.get(row.projectId) || row.repository
    const ref=(row.kind==='pr'?'PR #':'#')+row.number
    const url='https://github.com/'+row.repository
    return <Stack key={row.key} gap="xs"><List><ListItem current={open} onPress={()=>expand(open?null:row.key)}>
      <Row gap="sm" align="center">
        <Box grow minWidth={0}><Text size="sm" weight="semibold" truncate={!open}>{row.title}</Text></Box>
        <Box shrink={false}><Badge tone={row.tone}>{row.status}</Badge></Box>
      </Row>
      <Row gap="xs" align="center">
        <Box grow minWidth={0}><Text size="xs" muted truncate>{project+' · '+ref}</Text></Box>
        {row.updatedAt && <RelativeTime at={row.updatedAt} format="short" muted/>}
      </Row>
      </ListItem></List>
      {open && <Stack gap="xs">
        <Text size="xs" muted>{row.repository}{!row.updatedAt?' · Update time unavailable':''}</Text>
        <Row gap="sm" wrap>
          <Link href={url+(row.kind==='pr'?'/pull/':'/issues/')+row.number}>{row.kind==='pr'?'Open PR':'Open issue'}</Link>
          {row.pulls?.map(n=><Link key={n} href={url+'/pull/'+n}>{'PR #'+n}</Link>)}
          <Button variant="ghost" size="xs" onPress={()=>openProject(row.projectId)}>Open project</Button>
        </Row>
      </Stack>}
    </Stack>
  })}</Stack>
}
