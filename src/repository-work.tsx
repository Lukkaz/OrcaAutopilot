import { atom, Badge, Box, Button, Link, read, RelativeTime, Row, set, Stack, Tab, Tabs, Text, type Tone } from 'orca'
import type { DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'

type Pull = RepositoryActivity['pulls'][number]
type Issue = RepositoryActivity['issues'][number]
export type RepositorySource = { activity:RepositoryActivity; tasks:DashboardTask[] }
const tab = atom<string | null>(null)
const page = atom(0)
const linkedPage=atom<{key:string;page:number}|null>(null)
export function resetRepositoryView() {
  set(tab,null)
  set(page,0)
  set(linkedPage,null)
}

function pullState(pr:Pull):{label:string;tone:Tone;priority:number} {
  if (pr.merged) return {label:'Merged',tone:'success',priority:5}
  if (pr.baseStatus==='conflict') return {label:'Merge conflict',tone:'danger',priority:-1}
  if (pr.baseStatus==='behind') return {label:'Update branch',tone:'warning',priority:0}
  if (pr.baseStatus==='blocked') return {label:'Merge blocked',tone:'warning',priority:0}
  if (/fail|error|cancel/i.test(pr.checks)) return {label:'Checks failed',tone:'danger',priority:0}
  if (/changes.requested/i.test(pr.review)) return {label:'Changes requested',tone:'warning',priority:0}
  if (pr.draft) return {label:'Draft',tone:'neutral',priority:4}
  if (/required|requested|no_current_head_approval|commented|^none$/i.test(pr.review)) return {label:'Awaiting review',tone:'warning',priority:1}
  if (/expected|pending|running|progress|queued/i.test(pr.checks)) return {label:'Checks pending',tone:'accent',priority:2}
  if (/^approved$/i.test(pr.review)) return {label:'Approved',tone:'success',priority:3}
  return {label:'Open',tone:'neutral',priority:3}
}
function itemUrl(repository:string, kind:'issues'|'pull', number:number) {
  if (/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository) && Number.isSafeInteger(number) && number>0)
    return 'https://github.com/'+repository+'/'+kind+'/'+number
}
function evidence(value:string) { return (value || 'unknown').toLowerCase().replace(/[_-]/g,' ') }
function reviewEvidence(pr:Pull) {
  const decision=evidence(pr.review)
  const reviewers=pr.reviewers?.map(name=>'@'+name).join(', ')
  const labels:Record<string,string>={none:'No review recorded','review required':'Review required',unknown:'Review unknown',
    'no current head approval':'Current head awaits approval',approved:'Approved',commented:'Commented','changes requested':'Changes requested'}
  const label=labels[decision] ?? decision
  return [label,reviewers].filter(Boolean).join(' · ')
}
function checkEvidence(pr:Pull) {
  const labels:Record<string,string>={SUCCESS:'Checks passed',FAILURE:'Checks failed',PENDING:'Checks pending',SKIPPED:'Checks skipped',
    SOME_SKIPPED:'Some checks skipped',NEUTRAL:'Neutral checks',UNKNOWN:'Checks unknown'}
  return (labels[pr.checks] ?? 'Checks '+evidence(pr.checks))+(pr.checkNote?' ('+pr.checkNote+')':'')
}
function pullRow(repository:string, pr:Pull, showRepository:boolean, trackedIssues: Set<number>) {
  const state=pullState(pr)
  return <Stack key={repository+'/'+pr.number} gap="xs">
    <Row justify="between" gap="sm" align="start">
      <Box grow minWidth={0}><Text weight="semibold"><Link href={itemUrl(repository,'pull',pr.number)}>{'#'+pr.number}</Link>{' '+pr.title}</Text></Box>
      <Box shrink={false}><Badge tone={state.tone}>{state.label}</Badge></Box>
    </Row>
    <Text size="sm">{(pr.author?'@'+pr.author:'Unknown author')+' → '+pr.base+(showRepository?' · '+repository:'')}</Text>
    <Text muted size="xs">{reviewEvidence(pr)+' · '+checkEvidence(pr)+' · '+pr.head.slice(0,7)}</Text>
    {pr.issues.length>0 && <Row gap="xs" wrap>{pr.issues.map(n=><Link key={n} href={itemUrl(repository,'issues',n)}>{(trackedIssues.has(n)?'Pipeline #':'Issue #')+n}</Link>)}</Row>}
    {!!pr.overlaps?.length && <Row gap="xs" wrap><Text tone="warning" size="xs">Files also changed in</Text>
      {pr.overlaps.map(n=><Link key={n} href={itemUrl(repository,'pull',n)}>{'PR #'+n}</Link>)}</Row>}
    {pr.pathsPartial && <Text muted size="xs">File overlap check incomplete</Text>}
  </Stack>
}

function issueRow(repository:string, issue:Issue, showRepository:boolean) {
  return <Stack key={repository+'/'+issue.number} gap="xs">
    <Text weight="semibold"><Link href={itemUrl(repository,'issues',issue.number)}>{'#'+issue.number}</Link>{' '+issue.title}</Text>
    <Text size="sm">{[issue.assignees.map(name=>'@'+name).join(', ') || 'Unassigned',showRepository?repository:''].filter(Boolean).join(' · ')}</Text>
    {issue.labels.length>0 && <Text size="xs" muted>{issue.labels.join(' · ')}</Text>}
  </Stack>
}
export function collectRepositoryWork(sources:RepositorySource[], unavailable?:string, loading=false) {
  const pulls:{repository:string;pr:Pull;tracked:Set<number>}[]=[]
  const issues:{repository:string;issue:Issue}[]=[]
  const taskPulls=new Map<DashboardTask,{repository:string;pr:Pull;tracked:Set<number>}[]>()
  const totals={Queued:0,Active:0,Review:0,Merged:0}
  for (const {activity,tasks} of sources) {
    const tracked=new Set(tasks.map(t=>Number(t.issue.replace(/^#/,''))))
    const closing=new Set(activity.pulls.flatMap(pr=>pr.issues))
    for (const issue of activity.issues) {
      if (tracked.has(issue.number)) continue
      issues.push({repository:activity.repository,issue})
      if (!closing.has(issue.number) && issue.assignees.length && issue.labels.some(label=>/^(?:(?:status|state)[:/ -]+)?(?:taken|working|in[ -]progress)$/i.test(label))) totals.Active++
    }
    for (const pr of activity.pulls) {
      const row={repository:activity.repository,pr,tracked}
      const owner=tasks.find(t=>t.pr?.toLowerCase()===pr.url.toLowerCase()) ??
        tasks.find(t=>pr.issues.includes(Number(t.issue.replace(/^#/,''))))
      if (owner) {
        taskPulls.set(owner,[...(taskPulls.get(owner) ?? []),row])
      } else {
        pulls.push(row)
        if (pr.merged) totals.Merged++
        else if (pr.draft || /changes.requested/i.test(pr.review)) totals.Active++
        else totals.Review++
      }
    }
  }
  const byPriority=(a:typeof pulls[number],b:typeof pulls[number])=>pullState(a.pr).priority-pullState(b.pr).priority
  const open=pulls.filter(row=>!row.pr.merged).sort(byPriority)
  const merged=pulls.filter(row=>row.pr.merged)
  issues.sort((a,b)=>Number(!!b.issue.assignees.length)-Number(!!a.issue.assignees.length))
  const partial=sources.some(source=>source.activity.partial)
  return {sources,taskPulls,totals,partial,unavailable,loading,open,issues,merged}
}
export type RepositoryWork = ReturnType<typeof collectRepositoryWork>
export function linkedPulls(work:RepositoryWork, task:DashboardTask, expanded:boolean) {
  const linked=work.taskPulls.get(task) ?? []
  if (!linked.length) return null
  const key=linked[0].repository+'/'+task.issue
  const saved=read(linkedPage)
  const current=expanded && saved?.key===key ? Math.min(saved.page,linked.length-1) : 0
  const row=linked[current]
  return <Stack gap="xs">
    {pullRow(row.repository,row.pr,false,row.tracked)}
    {linked.length>1 && (expanded ? <Row gap="xs" align="center">
      <Button size="xs" variant="ghost" disabled={!current} onPress={()=>set(linkedPage,{key,page:current-1})}>Previous PR</Button>
      <Text muted size="xs">{current+1} / {linked.length}</Text>
      <Button size="xs" variant="ghost" disabled={current+1===linked.length} onPress={()=>set(linkedPage,{key,page:current+1})}>Next PR</Button>
    </Row> : <Text muted size="xs">{linked.length+' linked PRs · Expand task to inspect'}</Text>)}
  </Stack>
}
export function repositoryWork(work:RepositoryWork, hasTasks:boolean) {
  const {sources,unavailable,loading,open,issues,merged}=work
  if (!sources.length && !unavailable && !loading) return null
  const groups=[{key:'open',name:'Open PRs',count:open.length},{key:'issues',name:'Issues',count:issues.length},{key:'merged',name:'Merged',count:merged.length}]
  const group=groups.find(g=>g.key===read(tab) && g.count) ?? groups.find(g=>g.count)
  const pages=group ? Math.ceil(group.count/3) : 1
  const current=Math.min(read(page),pages-1)
  const start=current*3
  const many=sources.length>1
  const single=sources.length===1 && sources[0].activity
  return <Stack gap="sm">
    {single && <Row gap="xs" wrap><Text size="xs" muted>{single.repository+' · '+single.base}</Text><RelativeTime at={single.observedAt} format="short"/></Row>}
    {loading && <Text muted>Reading repository work…</Text>}
    {unavailable && <Text muted size="sm">{unavailable}</Text>}
    {work.partial && <Text muted size="xs">Partial repository activity</Text>}
    {group && <Tabs label="Repository work" value={group.key} onChange={value=>{set(tab,value);set(page,0)}}>
      {groups.filter(g=>g.count).map(g=><Tab key={g.key} value={g.key} label={g.name+' '+g.count}>
        {group.key===g.key && <Stack gap="sm">
          {g.key==='issues' ? issues.slice(start,start+3).map(row=>issueRow(row.repository,row.issue,many)) :
            (g.key==='merged'?merged:open).slice(start,start+3).map(row=>pullRow(row.repository,row.pr,many,row.tracked))}
          {pages>1 && <Row justify="between" align="center">
            <Button size="xs" variant="ghost" disabled={!current} onPress={()=>set(page,current-1)}>Previous items</Button>
            <Text size="xs" muted>{current+1} / {pages}</Text>
            <Button size="xs" variant="ghost" disabled={current+1>=pages} onPress={()=>set(page,current+1)}>Next items</Button>
          </Row>}
        </Stack>}
      </Tab>)}
    </Tabs>}
    {!group && !hasTasks && !loading && sources.length>0 && <Text muted size="sm">No repository items observed.</Text>}
  </Stack>
}
