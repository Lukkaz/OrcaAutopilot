import { atom, Badge, Box, Button, Link, List, ListItem, read, RelativeTime, Row, set, Stack, Tab, Tabs, Text, type Tone } from 'orca'
import type { DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'

type Pull = RepositoryActivity['pulls'][number]
type Issue = RepositoryActivity['issues'][number]
export type RepositorySource = { activity:RepositoryActivity; tasks:DashboardTask[] }
const tab = atom<string | null>(null)
const page = atom(0)
const expandedItem=atom<string|null>(null)
const linkedPage=atom<{key:string;page:number}|null>(null)
export function resetRepositoryView() {
  set(expandedItem,null)
  set(tab,null)
  set(page,0)
  set(linkedPage,null)
}

export function pullState(pr:Pull):{label:string;priority:number} {
  if (pr.merged) return {label:'Merged',priority:5}
  if (pr.baseStatus==='conflict') return {label:'Merge conflict',priority:-1}
  if (pr.baseStatus==='behind') return {label:'Update branch',priority:0}
  if (pr.baseStatus==='blocked') return {label:'Merge blocked',priority:0}
  if (/fail|error|cancel/i.test(pr.checks)) return {label:'Checks failed',priority:0}
  if (/changes.requested/i.test(pr.review)) return {label:'Changes requested',priority:0}
  if (pr.draft) return {label:'Draft',priority:4}
  if (/required|requested|no_current_head_approval|commented|^none$/i.test(pr.review)) return {label:'Awaiting review',priority:1}
  if (/expected|pending|running|progress|queued/i.test(pr.checks)) return {label:'Checks pending',priority:2}
  if (/^approved$/i.test(pr.review)) return {label:'Approved',priority:3}
  return {label:'Open',priority:3}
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
type PullRow = {activity:RepositoryActivity; pr:Pull; tracked:Set<number>}
type IssueRow = {activity:RepositoryActivity; issue:Issue}
const activeLabel=/^(?:(?:status|state)[:/ -]+)?(?:taken|working|in[ -]progress)$/i

function itemHeading(key:string, open:boolean, title:string, owner:string, signal:string, tone?:Tone) {
  return <List><ListItem icon={open?'collapse':'next'} current={open}
    onPress={()=>set(expandedItem,open?null:key)}>
    <Text size="sm" weight="semibold" truncate={!open}>{title}</Text>
    <Row gap="sm" align="center">
      {tone ? <Badge tone={tone}>{signal}</Badge> : <Text size="xs">{signal}</Text>}
      <Box grow minWidth={0}><Text size="xs" muted truncate>{owner}</Text></Box>
    </Row>
  </ListItem></List>
}

function pullRow({activity,pr,tracked}:PullRow, showRepository:boolean, group:string) {
  const {repository}=activity
  const key=JSON.stringify([group,repository,pr.number,pr.head])
  const open=read(expandedItem)===key
  const state=pullState(pr)
  const overlaps=pr.overlaps ?? []
  const showOverlap=!pr.merged && state.priority>0 && overlaps.length>0
  const signal=showOverlap
    ? 'File overlap #'+overlaps[0]+(overlaps.length>1?' +'+(overlaps.length-1):'')
    : state.label
  const author=pr.author?'@'+pr.author:'Unknown author'
  const tone=pr.baseStatus==='conflict' || state.label==='Checks failed' ? 'danger' :
    showOverlap || state.priority===0 ? 'warning' : undefined
  return <Stack key={key} gap="xs">
    {itemHeading(key,open,'#'+pr.number+' '+pr.title,showRepository?author+' · '+repository:author,signal,tone)}
    {open && <Box gap="xs" paddingX="sm">
      <Text size="xs" muted>{[repository,author,'Base '+pr.base].join(' · ')}</Text>
      <Text size="xs">{'Head '+pr.head}</Text>
      <Text size="sm">{reviewEvidence(pr)}</Text>
      <Text size="sm">{checkEvidence(pr)}</Text>
      {showOverlap && pr.draft && <Text size="xs">Draft</Text>}
      <Row gap="sm" wrap>
        <Link href={itemUrl(repository,'pull',pr.number)}>{'PR #'+pr.number}</Link>
        {pr.issues.map(n=><Link key={n} href={itemUrl(repository,'issues',n)}>{(tracked.has(n)?'Pipeline #':'Issue #')+n}</Link>)}
      </Row>
      {overlaps.length>0 && <Row gap="sm" wrap><Text size="xs">Files also changed in</Text>
        {overlaps.map(n=><Link key={n} href={itemUrl(repository,'pull',n)}>{'PR #'+n}</Link>)}</Row>}
      {pr.pathsPartial && <Text muted size="xs">File overlap check incomplete</Text>}
      {activity.partial && <Text muted size="xs">Repository evidence is incomplete</Text>}
    </Box>}
  </Stack>
}

function issueRow({activity,issue}:IssueRow, showRepository:boolean) {
  const {repository}=activity
  const key=JSON.stringify(['issues',repository,issue.number])
  const open=read(expandedItem)===key
  const linked=activity.pulls.filter(pr=>pr.issues.includes(issue.number))
  const signal=linked.length ? linked.length+(linked.length===1?' linked PR':' linked PRs') :
    issue.labels.find(label=>activeLabel.test(label)) ?? 'Open'
  const owner=issue.assignees.length ? '@'+issue.assignees[0]+(issue.assignees.length>1?' +'+(issue.assignees.length-1):'') : 'Unassigned'
  return <Stack key={key} gap="xs">
    {itemHeading(key,open,'#'+issue.number+' '+issue.title,showRepository?owner+' · '+repository:owner,signal)}
    {open && <Box gap="xs" paddingX="sm">
      <Text size="xs" muted>{[repository,...issue.assignees.map(name=>'@'+name)].join(' · ')}</Text>
      {issue.labels.length>0 && <Text size="xs">{issue.labels.join(' · ')}</Text>}
      <Row wrap gap="sm">
        <Link href={itemUrl(repository,'issues',issue.number)}>{'Issue #'+issue.number}</Link>
        {linked.map(pr=><Link key={pr.number} href={itemUrl(repository,'pull',pr.number)}>{'PR #'+pr.number}</Link>)}
      </Row>
      {activity.partial && <Text muted size="xs">Repository evidence is incomplete</Text>}
    </Box>}
  </Stack>
}
export function collectRepositoryWork(sources:RepositorySource[], unavailable?:string, loading=false) {
  const pulls:PullRow[]=[]
  const issues:IssueRow[]=[]
  const taskPulls=new Map<DashboardTask,PullRow[]>()
  const totals={Queued:0,Active:0,Review:0,Merged:0}
  for (const {activity,tasks} of sources) {
    const tracked=new Set(tasks.map(t=>Number(t.issue.replace(/^#/,''))))
    const closing=new Set(activity.pulls.flatMap(pr=>pr.issues))
    for (const issue of activity.issues) {
      if (tracked.has(issue.number)) continue
      issues.push({activity,issue})
      if (!closing.has(issue.number) && issue.assignees.length && issue.labels.some(label=>activeLabel.test(label))) totals.Active++
    }
    for (const pr of activity.pulls) {
      const row={activity,pr,tracked}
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
  if (!expanded || !linked.length) return null
  const key=linked[0].activity.repository+'/'+task.id
  const saved=read(linkedPage)
  const current=saved?.key===key ? Math.min(saved.page,linked.length-1) : 0
  const row=linked[current]
  return <Stack gap="xs">
    {pullRow(row,false,'task/'+key)}
    {linked.length>1 && <Row gap="xs" align="center">
      <Button size="xs" variant="ghost" disabled={!current} onPress={()=>set(linkedPage,{key,page:current-1})}>Previous PR</Button>
      <Text muted size="xs">{current+1} / {linked.length}</Text>
      <Button size="xs" variant="ghost" disabled={current+1===linked.length} onPress={()=>set(linkedPage,{key,page:current+1})}>Next PR</Button>
    </Row>}
  </Stack>
}
export function repositoryWork(work:RepositoryWork, hasTasks:boolean) {
  const {sources,unavailable,loading,open,issues,merged}=work
  if (!sources.length && !unavailable && !loading) return null
  const groups=[{key:'open',name:'Open PRs',count:open.length},{key:'issues',name:'Issues',count:issues.length},{key:'merged',name:'Merged',count:merged.length}]
  const group=groups.find(g=>g.key===read(tab) && g.count) ?? groups.find(g=>g.count)
  const pages=group ? Math.ceil(group.count/3) : 1
  const current=Math.min(read(page),pages-1)
  function changePage(next:number) { set(expandedItem,null); set(page,next) }
  const start=current*3
  const many=sources.length>1
  const single=sources.length===1 && sources[0].activity
  return <Stack gap="sm">
    {single && <Row gap="xs" wrap><Text size="xs" muted>{single.repository+' · '+single.base}</Text><RelativeTime at={single.observedAt} format="short"/></Row>}
    {loading && <Text muted>Reading repository work…</Text>}
    {unavailable && <Text muted size="sm">{unavailable}</Text>}
    {work.partial && <Text muted size="xs">Partial repository activity</Text>}
    {group && <Tabs label="Repository work" value={group.key} onChange={value=>{set(expandedItem,null);set(tab,value);set(page,0)}}>
      {groups.filter(g=>g.count).map(g=><Tab key={g.key} value={g.key} label={g.name+' '+g.count}>
        {group.key===g.key && <Stack gap="sm">
          {g.key==='issues' ? issues.slice(start,start+3).map(row=>issueRow(row,many)) :
            (g.key==='merged'?merged:open).slice(start,start+3).map(row=>pullRow(row,many,g.key))}
          {pages>1 && <Row justify="between" align="center">
            <Button size="xs" variant="ghost" disabled={!current} onPress={()=>changePage(current-1)}>Previous items</Button>
            <Text size="xs" muted>{current+1} / {pages}</Text>
            <Button size="xs" variant="ghost" disabled={current+1>=pages} onPress={()=>changePage(current+1)}>Next items</Button>
          </Row>}
        </Stack>}
      </Tab>)}
    </Tabs>}
    {!group && !hasTasks && !loading && sources.length>0 && <Text muted size="sm">No repository items observed.</Text>}
  </Stack>
}
