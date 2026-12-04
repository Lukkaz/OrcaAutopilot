import { atom, Badge, Box, Button, host, Link, List, ListItem, plugin, read, Row, set, Stack, Tab, Tabs, Text, type Tone } from 'orca'
import type { DashboardTask } from './protocol'
import type { IssuePageResult, RepositoryActivity } from './repository-activity'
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
const pageSize=5
type IssueChunk = {offset:number; requestedAfter:string|null; after:string|null; issues:Issue[]}
type IssueBrowser = {key:string; first:IssueChunk; total:number; chunks:IssueChunk[]; pending?:boolean; error?:string}
const issueBrowser=atom<IssueBrowser|null>(null)

function issueSourceKey(projectId:string,activity:RepositoryActivity) {
  const info=activity.issuePage
  return JSON.stringify([projectId,activity.repository,info?.viewerId,info?.repositoryId])
}
function issueAt(chunks:IssueChunk[],index:number) {
  const chunk=chunks.find(c=>index>=c.offset && index<c.offset+c.issues.length)
  return chunk && {issue:chunk.issues[index-chunk.offset],chunk}
}
function firstWindow(activity:RepositoryActivity):IssueChunk {
  return {offset:0,requestedAfter:null,after:activity.issuePage!.after,issues:activity.issues}
}
function rowKey(group:string,repository:string,item:{number:number;head?:string}) {
  return JSON.stringify(item.head===undefined ? [group,repository,item.number] : [group,repository,item.number,item.head])
}
export function restoreRepositoryView(target:TasksReturn,activity?:RepositoryActivity,continuation?:IssuePageResult) {
  if (activity?.issuePage && target.issueWindow && continuation) {
    const {offset,after,viewerId,repositoryId}=target.issueWindow
    const index=continuation.issues.findIndex(i=>i.number===target.number)
    if (target.repository===activity.repository && continuation.repository===activity.repository &&
        [activity.issuePage,continuation.issuePage].every(info=>info.viewerId===viewerId && info.repositoryId===repositoryId) &&
        index>=0 && offset+continuation.issues.length<=activity.issuePage.total && !activity.issues.some(i=>i.number===target.number)) {
      set(issueBrowser,{key:issueSourceKey(target.projectId,activity),first:firstWindow(activity),total:activity.issuePage.total,chunks:[{offset,requestedAfter:after,
        after:continuation.issuePage.after,issues:continuation.issues}]})
    } else {
      set(tab,'issues')
      set(page,0)
      set(expandedItem,rowKey('issues',target.repository,target))
      return
    }
  }
  set(tab,target.group)
  set(page,target.page)
  set(expandedItem,rowKey(target.group,target.repository,target))
}
export function resetRepositoryView() {
  set(issueBrowser,null)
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
      const target=projectId ? {projectId,repository,number,group,page:read(page),...(head ? {head} : {}),...(issueWindow ? {issueWindow} : {})} : undefined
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

function pullRow({activity,pr,tracked}:PullRow, showRepository:boolean, group:string, projectId?:string|null) {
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
      ? tasksHandoff(key,repository,pr.number,group,projectId,pr.head)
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
export async function syncIssueSource(projectId:string,activity?:RepositoryActivity,refresh=false,isVisible=()=>true) {
  const saved=read(issueBrowser)
  const info=activity?.issuePage
  const windowChanged=refresh && saved && activity && (saved.first.after!==info?.after || saved.total!==info?.total ||
    saved.first.issues.map(i=>i.number).join(',')!==activity.issues.map(i=>i.number).join(','))
  if (saved && (!activity || !info || saved.key!==issueSourceKey(projectId,activity) || windowChanged)) {
    set(issueBrowser,null)
    if (read(tab)==='issues') {
      set(expandedItem,null)
      set(page,0)
    }
    return
  }
  if (!refresh || !isVisible() || !activity || !info || !saved || saved.pending || read(tab)!=='issues') return
  const start=read(page)*pageSize
  const visible=saved.chunks.find(c=>c.requestedAfter && start<c.offset+c.issues.length && c.offset<start+pageSize)
  if (visible?.requestedAfter) {
    // Refresh only the continuation currently visible. A new first-page item
    // must not displace the user's open disclosure near the end of the list.
    await plugin.request('dashboard.issuePage',{projectId,repository:activity.repository,
      repositoryId:info.repositoryId,viewerId:info.viewerId,after:visible.requestedAfter}).then(result=>{
      if (!isVisible() || read(issueBrowser)!==saved || read(tab)!=='issues' || read(page)*pageSize!==start ||
          result.repository!==activity.repository || result.issuePage.viewerId!==info.viewerId ||
          result.issuePage.repositoryId!==info.repositoryId || result.issuePage.total!==info.total) return
      if (!saved.error && result.issuePage.after===visible.after && JSON.stringify(visible.issues)===JSON.stringify(result.issues)) return
      const chunks=saved.chunks.filter(c=>c!==visible && (c.offset<visible.offset || result.issuePage.after===visible.after))
      chunks.push({...visible,issues:result.issues,after:result.issuePage.after})
      set(issueBrowser,{...saved,chunks,error:undefined})
    }).catch(()=>{
      if (isVisible() && read(issueBrowser)===saved && read(page)*pageSize===start && read(tab)==='issues' && !saved.error)
        set(issueBrowser,{...saved,error:'Could not refresh this issue page. Refresh the project to try again.'})
    })
  }
}

async function loadIssueSlice(projectId:string,activity:RepositoryActivity,next:number,visible:()=>boolean) {
  const info=activity.issuePage!
  const key=issueSourceKey(projectId,activity)
  const saved=read(issueBrowser)
  if (saved?.key===key && saved.pending) return
  const priorState=saved?.key===key ? saved : undefined
  const chunks=priorState?.chunks.slice() ?? []
  const first=priorState?.first ?? firstWindow(activity)
  const total=priorState?.total ?? info.total
  const ticket={key,first,total,chunks:chunks.slice(),pending:true}
  set(issueBrowser,ticket)
  try {
    let reads=0
    const targetStart=next*pageSize, end=Math.min(total,targetStart+pageSize)
    for (let i=targetStart;i<end;i++) {
      while (!issueAt([first,...chunks],i)) {
        if (!visible() || read(issueBrowser)!==ticket || read(tab)!=='issues') {
          if (read(issueBrowser)===ticket) set(issueBrowser,priorState ?? null)
          return
        }
        // Returning from native Tasks can leave a gap before a restored cursor.
        // Each press advances that gap by at most three GitHub requests.
        if (++reads>3) {
          if (read(issueBrowser)===ticket) set(issueBrowser,{key,first,total,chunks,error:'More issues are available. Select the page button again to continue.'})
          return
        }
        const prior=[first,...chunks].filter(c=>c.offset+c.issues.length<=i)
          .sort((a,b)=>b.offset+b.issues.length-a.offset-a.issues.length)[0]
        if (!prior?.after) throw Error('unavailable cursor')
        const result=await plugin.request('dashboard.issuePage',{projectId,repository:activity.repository,
          repositoryId:info.repositoryId,viewerId:info.viewerId,after:prior.after})
        if (read(issueBrowser)!==ticket) return
        if (result.repository!==activity.repository || result.issuePage.repositoryId!==info.repositoryId ||
            result.issuePage.viewerId!==info.viewerId || result.issuePage.total!==total ||
            !result.issues.length || result.issuePage.after===prior.after) throw Error('changed issue list')
        const offset=prior.offset+prior.issues.length
        if (result.issuePage.after===null ? offset+result.issues.length!==total : offset+result.issues.length>=total)
          throw Error('changed issue count')
        const seen=new Set([first,...chunks].filter(c=>c.offset+c.issues.length<=offset).flatMap(c=>c.issues.map(issue=>issue.number)))
        for (const issue of result.issues) {
          if (seen.has(issue.number)) throw Error('changed issue order')
          seen.add(issue.number)
        }
        chunks.push({offset,requestedAfter:prior.after,after:result.issuePage.after,issues:result.issues})
      }
    }
    if (read(issueBrowser)!==ticket || read(tab)!=='issues') return
    set(issueBrowser,{key,first,total,chunks})
    set(expandedItem,null)
    set(page,next)
  } catch {
    if (read(issueBrowser)===ticket) set(issueBrowser,{key,first,total,chunks,error:'Could not load that issue page. Try again or refresh the project.'})
  }
}

export function repositoryWork(work:RepositoryWork, projectId?:string|null, visible=()=>true) {
  const {sources,unavailable,loading,open,issues,merged}=work
  const selected=projectId && sources.length===1 ? sources[0].activity : undefined
  const reported=selected?.issuePage
  const exactIssueTotal=[selected?.openIssueTotal,reported?.total].find((n):n is number=>
    typeof n==='number' && Number.isSafeInteger(n) && n>=issues.length)
  const canPage=reported && reported.total===exactIssueTotal && !!reported.repositoryId && !!reported.viewerId &&
    (reported.total===issues.length ? reported.after===null : typeof reported.after==='string' && !!reported.after)
  const activity=canPage ? selected : undefined
  const info=activity?.issuePage
  const incompleteIssues=!!selected && !canPage && (exactIssueTotal!==undefined
    ? exactIssueTotal>issues.length : selected.issuePageUnavailable || !!reported)
  const shownIssueTotal=exactIssueTotal ?? (incompleteIssues ? undefined : issues.length)
  const last=read(issueBrowser)
  const saved=projectId && activity && last?.key===issueSourceKey(projectId,activity) ? last : null
  const chunks:IssueChunk[]=activity && info ? [saved?.first ?? firstWindow(activity),...(saved?.chunks ?? [])] : []
  const issueCount=saved?.total ?? info?.total ?? issues.length
  const groups=[
    {key:'open',name:'Open PRs',count:open.length,empty:'No open pull requests to show.',missing:'Open pull requests unavailable.'},
    {key:'issues',name:'Issues',count:issueCount,empty:'No open issues to show.',missing:'Open issues unavailable.'},
    {key:'merged',name:'Merged',count:merged.length,empty:'No merged pull requests to show.',missing:'Merged pull requests unavailable.'}
  ] as const
  const missing=new Set(sources.flatMap(source=>source.activity.unavailableGroups ?? []))
  const group=groups.find(g=>g.key===read(tab)) ?? groups.find(g=>g.count>0) ?? groups[0]
  const pages=Math.max(1,Math.ceil(group.count/pageSize))
  const expanded=read(expandedItem)
  const rows=group.key==='issues' ? issues : group.key==='merged' ? merged : open
  const issueChunk=group.key==='issues' && expanded && activity ? chunks.find(c=>c.issues.some(i=>rowKey('issues',activity.repository,i)===expanded)) : undefined
  const index=issueChunk && activity ? issueChunk.offset+issueChunk.issues.findIndex(i=>rowKey('issues',activity.repository,i)===expanded) :
    expanded ? rows.findIndex(row=>rowKey(group.key,row.activity.repository,'pr' in row ? row.pr : row.issue)===expanded) : -1
  const current=index>=0 ? Math.floor(index/pageSize) : Math.min(read(page),pages-1)
  function changePage(next:number,category:string) {
    const inflight=read(issueBrowser)
    if (next===0 || category!=='issues') set(issueBrowser,null)
    else if (inflight?.pending) set(issueBrowser,{...inflight,pending:false})
    if (category==='issues' && projectId && activity && info &&
        Array.from({length:Math.min(pageSize,issueCount-next*pageSize)},(_,i)=>i+next*pageSize).some(i=>!issueAt(chunks,i))) {
      set(tab,'issues')
      return loadIssueSlice(projectId,activity,next,visible)
    }
    set(tab,category); set(expandedItem,null); set(page,next)
  }
  const start=current*pageSize
  const many=sources.length>1
  const countFor=(g:typeof group)=>g.key==='issues' ? shownIssueTotal : g.count
  function tabLabel(g:typeof group) {
    const count=countFor(g)
    const known=sources.length>0 && (!missing.has(g.key) || (g.key==='issues' && exactIssueTotal!==undefined))
    return known && count!==undefined ? g.name+' '+count : g.name
  }
  const issueItems=group.key==='issues' && activity && info ? Array.from({length:Math.min(pageSize,issueCount-start)},(_,i)=>{
    const found=issueAt(chunks,start+i)
    if (!found) return null
    const {issue,chunk}=found
    const issueWindow=chunk.requestedAfter ? {after:chunk.requestedAfter,offset:chunk.offset,
      repositoryId:info.repositoryId,viewerId:info.viewerId} : undefined
    return issueRow({activity,issue},false,projectId,issueWindow)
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
      {loading && <Text muted>Reading repository work…</Text>}
      {sources.some(s=>s.activity.registeredOrigin) && <Text muted size="xs">Showing GitHub activity from Orca’s saved origin. Check the registered checkout before starting automation.</Text>}
      {unavailable && <Text muted size="sm">{unavailable}</Text>}
      {unavailable?.includes('Install GitHub CLI') && <Link href="https://cli.github.com/">Install GitHub CLI</Link>}
      {unavailable?.includes('Install Git on') && <Link href="https://git-scm.com/downloads">Install Git</Link>}
      {!loading && !unavailable && missing.has(group.key) && <Text muted size="sm">{group.missing}</Text>}
      {!group.count && !loading && !unavailable && !missing.has(group.key) && !(group.key==='issues' && incompleteIssues) && <Text muted size="sm">{sources.length ? group.empty : 'Repository activity unavailable.'}</Text>}
      {group.count>0 && <List label={group.name+' results'}>
        {group.key==='issues' ? (issueItems ?? issues.slice(start,start+pageSize).map(row=>issueRow(row,many,projectId))) :
          (group.key==='merged'?merged:open).slice(start,start+pageSize).map(row=>pullRow(row,many,group.key,projectId))}
      </List>}
      {group.key==='issues' && incompleteIssues && current+1===pages && !unavailable && !missing.has('issues') && <Text muted size="xs">{shownIssueTotal===undefined
          ? 'GitHub’s open-issue total is unavailable. Refresh the project to try again.'
          : 'Loaded '+issues.length+' of '+shownIssueTotal+' open issues. Refresh the project to load more.'}</Text>}
      {group.key==='issues' && saved?.error && <Text size="xs" tone="warning">{saved.error}</Text>}
      {pages>1 && <Row justify="between" align="center">
        <Button size="xs" variant="ghost" disabled={!current || (group.key==='issues' && saved?.pending)} onPress={()=>changePage(current-1,group.key)}>Previous items</Button>
        <Text size="xs" muted>{current+1} / {pages}</Text>
        <Button size="xs" variant="ghost" disabled={current+1>=pages || (group.key==='issues' && saved?.pending)} onPress={()=>changePage(current+1,group.key)}>Next items</Button>
      </Row>}
  </Stack>
}
