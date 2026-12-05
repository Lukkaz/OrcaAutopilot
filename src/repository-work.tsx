import {createPageBrowser,pageSize,type PageWindow} from './repository-page-browser'
import {pageControls} from './item-pager'
import { atom, Badge, Box, Button, host, Link, List, ListItem, plugin, read, Row, set, Stack, Tab, Tabs, Text, type Tone } from 'orca'
import type { DashboardTask } from './protocol'
import type { IssuePageResult, MergedPageResult, RepositoryActivity } from './repository-activity'
import { itemUrl, type TasksReturn } from './tasks-navigation'
import { latestTime } from './activity-time'

type Pull = RepositoryActivity['pulls'][number]
type Issue = RepositoryActivity['issues'][number]
export type RepositorySource = { activity:RepositoryActivity; tasks:DashboardTask[] }
const tab = atom<string | null>(null)
const page = atom(0)
const expandedItem=atom<string|null>(null)
const linkedPage=atom<{key:string;page:number}|null>(null)
const tasksNavigation=atom<{key:string;pending:boolean;error?:string}|null>(null)
function movePage(next:number) {set(expandedItem,null);set(page,next)}
function anchorNumber() {
  const row=read(expandedItem)
  return row ? JSON.parse(row)[2] as number : undefined
}
function issueWindow(activity:RepositoryActivity):PageWindow<Issue>|undefined {
  return activity.issuePage && {repository:activity.repository,info:activity.issuePage,items:activity.issues}
}
function mergedWindow(activity:RepositoryActivity):PageWindow<Pull>|undefined {
  return activity.mergedPage && {repository:activity.repository,info:activity.mergedPage,items:activity.pulls.filter(pr=>pr.merged)}
}
const issueBrowser=createPageBrowser('issue',issueWindow,async input=>{
  const result=await plugin.request('dashboard.issuePage',input)
  return {repository:result.repository,info:result.issuePage,items:result.issues}
},()=>read(tab)==='issues',()=>read(page),movePage,anchorNumber)
const mergedBrowser=createPageBrowser('merged PR',mergedWindow,async input=>{
  const result=await plugin.request('dashboard.mergedPage',input)
  return {repository:result.repository,info:result.mergedPage,items:result.pulls}
},()=>read(tab)==='merged',()=>read(page),movePage,anchorNumber)
function rowKey(group:string,repository:string,item:{number:number;head?:string}) {
  return JSON.stringify(item.head===undefined ? [group,repository,item.number] : [group,repository,item.number,item.head])
}
export function restoreRepositoryView(target:TasksReturn,activity?:RepositoryActivity,continuation?:IssuePageResult,merged?:MergedPageResult) {
  const issues=activity && issueWindow(activity), pulls=activity && mergedWindow(activity)
  const issueLocation=target.issueWindow, mergedLocation=target.mergedWindow
  if (issueLocation && (target.repository!==issues?.repository || !issues || !continuation || !issueBrowser.restore(target.projectId,issues,issueLocation,
      {repository:continuation.repository,info:continuation.issuePage,items:continuation.issues},i=>i.number===target.number)) ||
      mergedLocation && (target.repository!==pulls?.repository || !pulls || !merged || !mergedBrowser.restore(target.projectId,pulls,mergedLocation,
        {repository:merged.repository,info:merged.mergedPage,items:merged.pulls},p=>p.number===target.number && p.head===target.head))) {
    set(tab,target.group)
    set(page,0)
    set(expandedItem,rowKey(target.group,target.repository,target))
    return
  }
  set(tab,target.group)
  set(page,target.page)
  set(expandedItem,rowKey(target.group,target.repository,target))
}
export function resetRepositoryView() {
  issueBrowser.cancel(true)
  mergedBrowser.cancel(true)
  set(tasksNavigation,null)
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
function tasksHandoff(key:string, repository:string, number:number, group:TasksReturn['group'], projectId?:string|null, head?:string, issueWindow?:TasksReturn['issueWindow']) {
  const kind=group==='issues' ? 'issues' : 'pull'
  const url=itemUrl(repository,kind,number)
  if (!url) return null
  const state=read(tasksNavigation)
  async function openTasks() {
    if (read(tasksNavigation)?.pending) return
    const request={key,pending:true}
    set(tasksNavigation,request)
    try {
      const target=projectId ? {projectId,repository,number,group,page:read(page),...(head ? {head} : {}),...(issueWindow ? group==='merged' ? {mergedWindow:issueWindow} : {issueWindow} : {})} : undefined
      await plugin.request('dashboard.openTasks',target)
      if (read(tasksNavigation)===request) set(tasksNavigation,null)
    } catch (error) {
      if (read(tasksNavigation)===request) set(tasksNavigation,{key,pending:false,
        error:'Could not open Orca Tasks. '+(error instanceof Error ? error.message : String(error))})
    }
  }
  return <Stack gap="xs">
    <Row gap="sm" wrap>
      <Button size="xs" disabled={state?.pending} onPress={openTasks}>Open Orca Tasks</Button>
      <Button size="xs" onPress={()=>host.call('shell.openExternal',{url})}>View on GitHub</Button>
    </Row>
    {state?.key===key && state.error && <Text size="xs" tone="danger">{state.error}</Text>}
  </Stack>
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

function itemHeading(key:string, group:string, open:boolean, title:string, owner:string, signal:string, tone?:Tone) {
  return <ListItem key={key} icon={open?'collapse':'next'} current={open}
    onPress={()=>{
      if (group==='open' || group==='issues' || group==='merged') set(tab,group)
      set(expandedItem,open?null:key)
    }}>
    <Text size="sm" weight="semibold" truncate={!open}>{title}</Text>
    <Row gap="sm" align="center">
      {tone ? <Badge tone={tone}>{signal}</Badge> : <Text size="xs">{signal}</Text>}
      <Box grow minWidth={0}><Text size="xs" muted truncate>{owner}</Text></Box>
    </Row>
  </ListItem>
}

function pullRow({activity,pr,tracked}:PullRow, showRepository:boolean, group:string, projectId?:string|null, location?:TasksReturn['issueWindow']) {
  const {repository}=activity
  const key=rowKey(group,repository,pr)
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
  return <>
    {itemHeading(key,group,open,'#'+pr.number+' '+pr.title,showRepository?author+' · '+repository:author,signal,tone)}
    {open && <ListItem key={key+'-details'}>{group==='open' || group==='merged'
      ? tasksHandoff(key,repository,pr.number,group,projectId,pr.head,location)
      : <Stack gap="xs">
      <Text size="xs" muted>{[repository,author,'Base '+pr.base].join(' · ')}</Text>
      <Text size="xs">{'Head '+pr.head}</Text>
      <Text size="sm">{reviewEvidence(pr)}</Text>
      <Text size="sm">{checkEvidence(pr)}</Text>
      {showOverlap && pr.draft && <Text size="xs">Draft</Text>}
      <Link href={itemUrl(repository,'pull',pr.number)}>{'PR #'+pr.number}</Link>
      {pr.issues.length>0 && <Row gap="sm" wrap>
        {pr.issues.map(n=><Link key={n} href={itemUrl(repository,'issues',n)}>{(tracked.has(n)?'Pipeline #':'Issue #')+n}</Link>)}
      </Row>}
      {overlaps.length>0 && <Row gap="sm" wrap><Text size="xs">Files also changed in</Text>
        {overlaps.map(n=><Link key={n} href={itemUrl(repository,'pull',n)}>{'PR #'+n}</Link>)}</Row>}
      {pr.pathsPartial && <Text muted size="xs">File overlap check incomplete</Text>}
    </Stack>}</ListItem>}
  </>
}

function issueRow({activity,issue}:IssueRow, showRepository:boolean, projectId?:string|null, issueWindow?:TasksReturn['issueWindow']) {
  const {repository}=activity
  const key=rowKey('issues',repository,issue)
  const open=read(expandedItem)===key
  const linked=activity.pulls.filter(pr=>pr.issues.includes(issue.number))
  const signal=linked.length ? linked.length+(linked.length===1?' linked PR':' linked PRs') :
    issue.labels.find(label=>activeLabel.test(label)) ?? 'Open'
  const owner=issue.assignees.length ? '@'+issue.assignees[0]+(issue.assignees.length>1?' +'+(issue.assignees.length-1):'') : 'Unassigned'
  return <>
    {itemHeading(key,'issues',open,'#'+issue.number+' '+issue.title,showRepository?owner+' · '+repository:owner,signal)}
    {open && <ListItem key={key+'-details'}>{tasksHandoff(key,repository,issue.number,'issues',projectId,undefined,issueWindow)}</ListItem>}
  </>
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
      issues.push({activity,issue})
      if (!tracked.has(issue.number) && !closing.has(issue.number) && issue.assignees.length && issue.labels.some(label=>activeLabel.test(label))) totals.Active++
    }
    for (const pr of activity.pulls) {
      const row={activity,pr,tracked}
      pulls.push(row)
      const owner=tasks.find(t=>t.pr?.toLowerCase()===pr.url.toLowerCase()) ??
        tasks.find(t=>pr.issues.includes(Number(t.issue.replace(/^#/,''))))
      if (owner) {
        taskPulls.set(owner,[...(taskPulls.get(owner) ?? []),row])
      } else {
        if (pr.merged) totals.Merged++
        else if (pr.draft || /changes.requested/i.test(pr.review)) totals.Active++
        else totals.Review++
      }
    }
  }
  function newestFirst(a:PullRow|IssueRow,b:PullRow|IssueRow) {
    const left='pr' in a ? a.pr : a.issue
    const right='pr' in b ? b.pr : b.issue
    const leftTime=latestTime(left.updatedAt), rightTime=latestTime(right.updatedAt)
    if (leftTime===undefined) return rightTime===undefined ? 0 : 1
    if (rightTime===undefined) return -1
    return rightTime-leftTime || a.activity.repository.localeCompare(b.activity.repository,'en') || right.number-left.number
  }
  pulls.sort(newestFirst)
  const open=pulls.filter(row=>!row.pr.merged)
  const merged=pulls.filter(row=>row.pr.merged)
  issues.sort(newestFirst)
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
    <List label={'Pull requests for '+task.issue}>{pullRow(row,false,'task/'+key)}</List>
    {linked.length>1 && <Row gap="xs" align="center">
      <Button size="xs" variant="ghost" disabled={!current} onPress={()=>set(linkedPage,{key,page:current-1})}>Previous PR</Button>
      <Text muted size="xs">{current+1} / {linked.length}</Text>
      <Button size="xs" variant="ghost" disabled={current+1===linked.length} onPress={()=>set(linkedPage,{key,page:current+1})}>Next PR</Button>
    </Row>}
  </Stack>
}
export function syncRepositoryPages(projectId:string,activity?:RepositoryActivity,refresh=false,isVisible=()=>true,previous?:RepositoryActivity) {
  const issues=issueBrowser.sync(projectId,activity,refresh,isVisible)
  const merged=mergedBrowser.sync(projectId,activity,refresh,isVisible,true,previous)
  return issues ?? merged
}
function exactTotal(loaded:number,...values:(number|undefined)[]) {
  return values.find((n):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>=loaded)
}
export function mergedTotal(activity:RepositoryActivity,loaded:number) {
  return exactTotal(loaded,activity.mergedPullTotal,activity.mergedPage?.total)
}
function pageable<T>(w:PageWindow<T>|undefined,total:number|undefined) {
  if (w && w.info.total===total && w.info.repositoryId && w.info.viewerId &&
      (total===w.items.length ? w.info.after===null : typeof w.info.after==='string' && w.info.after)) return w
}
export function repositoryWork(work:RepositoryWork, projectId?:string|null, visible=()=>true) {
  const {sources,unavailable,loading,open,issues,merged}=work
  const selected=projectId && sources.length===1 ? sources[0].activity : undefined
  const reported=selected?.issuePage
  const exactIssueTotal=exactTotal(issues.length,selected?.openIssueTotal,reported?.total)
  const exactMerged=selected ? mergedTotal(selected,merged.length) : undefined
  const exactOpen=exactTotal(open.length,selected?.openPullTotal)
  const iw=selected && pageable(issueWindow(selected),exactIssueTotal)
  const mw=selected && pageable(mergedWindow(selected),exactMerged)
  const issueView=projectId && iw ? issueBrowser.view(projectId,iw) : undefined
  const mergedView=projectId && mw ? mergedBrowser.view(projectId,mw) : undefined
  const incompleteIssues=!!selected && !iw && (exactIssueTotal!==undefined
    ? exactIssueTotal>issues.length : selected.issuePageUnavailable || !!reported)
  const shownIssueTotal=exactIssueTotal ?? (incompleteIssues ? undefined : issues.length)
  const issueCount=issueView?.total ?? issues.length
  const groups=[
    {key:'open',name:'Open PRs',count:open.length,empty:'No open pull requests to show.',missing:'Open pull requests unavailable.'},
    {key:'issues',name:'Issues',count:issueCount,empty:'No open issues to show.',missing:'Open issues unavailable.'},
    {key:'merged',name:'Merged',count:mergedView?.total ?? merged.length,empty:'No merged pull requests to show.',missing:'Merged pull requests unavailable.'}
  ] as const
  const missing=new Set(sources.flatMap(source=>source.activity.unavailableGroups ?? []))
  const group=groups.find(g=>g.key===read(tab)) ?? groups.find(g=>g.count>0) ?? groups[0]
  const pages=Math.max(1,Math.ceil(group.count/pageSize))
  const expanded=read(expandedItem)
  const rows=group.key==='issues' ? issues : group.key==='merged' ? merged : open
  const browser=group.key==='issues' ? issueView : group.key==='merged' ? mergedView : undefined
  const index=expanded ? browser && selected ? browser.indexOf(i=>rowKey(group.key,selected.repository,i)===expanded) :
    rows.findIndex(row=>rowKey(group.key,row.activity.repository,'pr' in row ? row.pr : row.issue)===expanded) : -1
  const current=index>=0 ? Math.floor(index/pageSize) : Math.min(read(page),pages-1)
  function changePage(next:number,category:string) {
    issueBrowser.cancel(category!=='issues' || !next)
    mergedBrowser.cancel(category!=='merged' || !next)
    set(tab,category)
    const target=category==='issues' ? issueView : category==='merged' ? mergedView : undefined
    if (target && Array.from({length:Math.min(pageSize,target.total-next*pageSize)},(_,i)=>i+next*pageSize).some(i=>!target.at(i)))
      return target.load(next,visible)
    movePage(next)
  }
  const start=current*pageSize
  const many=sources.length>1
  const countFor=(g:typeof group)=>g.key==='issues' ? shownIssueTotal : !selected ? g.count : g.key==='merged' ? exactMerged : exactOpen
  function tabLabel(g:typeof group) {
    const count=countFor(g)
    const known=sources.length>0 && (!missing.has(g.key) || (g.key==='issues' ? exactIssueTotal!==undefined : selected && count!==undefined))
    return known && count!==undefined ? g.name+' '+count : g.name
  }
  const pagedItems=browser && selected ? Array.from({length:Math.min(pageSize,group.count-start)},(_,i)=>{
    const found=browser.at(start+i)
    if (!found) return null
    if ('head' in found.item) return pullRow({activity:selected,pr:found.item,tracked:new Set()},false,'merged',projectId,found.location)
    return issueRow({activity:selected,issue:found.item},false,projectId,found.location)
  }) : undefined
  return <Stack gap="sm">
      <Row justify="center">
        <Tabs label="Repository work" value={group.key} onChange={value=>changePage(0,value)}>
          {groups.map(g=><Tab key={g.key} value={g.key} label={tabLabel(g)}>
            {/* Screen readers encounter the selected page range before the full-width list. */}
            {g.key===group.key && g.count>0 && <Box width={0} height={0}><Text truncate>
              {g.name+', results '+(start+1)+' to '+Math.min(start+pageSize,g.count)+(countFor(g)!==undefined?' of '+countFor(g):'')}
            </Text></Box>}
          </Tab>)}
        </Tabs>
      </Row>
      <Box height={284} gap="sm" shrink={false}>
        <Box key={group.key+'-'+current} grow minHeight={0} minWidth={0} scroll="y" gap="sm">
          {loading && <Text muted>Reading repository work…</Text>}
          {sources.some(s=>s.activity.registeredOrigin) && <Text muted size="xs">Showing GitHub activity from Orca’s saved origin. Check the registered checkout before starting automation.</Text>}
          {unavailable && <Text muted size="sm">{unavailable}</Text>}
          {unavailable?.includes('Install GitHub CLI') && <Link href="https://cli.github.com/">Install GitHub CLI</Link>}
          {unavailable?.includes('Install Git on') && <Link href="https://git-scm.com/downloads">Install Git</Link>}
          {!loading && !unavailable && missing.has(group.key) && <Text muted size="sm">{group.missing}</Text>}
          {!group.count && !loading && !unavailable && !missing.has(group.key) && !(group.key==='issues' && incompleteIssues) && !(selected && group.key!=='issues' && countFor(group)!==0) && <Text muted size="sm">{sources.length ? group.empty : 'Repository activity unavailable.'}</Text>}
          {group.count>0 && <List label={group.name+' results'}>
            {pagedItems ?? (group.key==='issues' ? issues.slice(start,start+pageSize).map(row=>issueRow(row,many,projectId)) :
              (group.key==='merged'?merged:open).slice(start,start+pageSize).map(row=>pullRow(row,many,group.key,projectId)))}
          </List>}
          {group.key==='issues' && incompleteIssues && current+1===pages && !unavailable && !missing.has('issues') && <Text muted size="xs">{shownIssueTotal===undefined
              ? 'GitHub’s open-issue total is unavailable. Refresh the project to try again.'
              : 'Loaded '+issues.length+' of '+shownIssueTotal+' open issues. Refresh the project to load more.'}</Text>}
          {group.key==='merged' && selected && !mergedView && exactMerged!==undefined && exactMerged>merged.length && current+1===pages &&
            <Text muted size="xs">{'Loaded '+merged.length+' of '+exactMerged+' merged pull requests. Refresh the project to load more.'}</Text>}
          {group.key==='open' && exactOpen!==undefined && exactOpen>open.length && current+1===pages &&
            <Text muted size="xs">{'Showing the latest '+open.length+' of '+exactOpen+' open pull requests.'}</Text>}
          {browser?.error && <Text size="xs" tone="warning">{browser.error}</Text>}
        </Box>
        {pageControls(current,pages,next=>changePage(next,group.key),'items',browser?.pending)}
      </Box>
  </Stack>
}
