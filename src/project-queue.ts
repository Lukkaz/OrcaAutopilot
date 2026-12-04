import type { DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { comparePullAge } from './queue-order.ts'

type Pull=RepositoryActivity['pulls'][number] & {createdAt?:number;mergeStateStatus?:string}
type Issue=RepositoryActivity['issues'][number] & {blockedBy?:number[];blockersPartial?:true}
type Activity=Omit<RepositoryActivity,'issues'|'pulls'> & {
  issues:Issue[]; pulls:Pull[]; mergeQueueEntries?:{number:number;position?:number;title?:string}[]
}
type Inputs={
  activity?:Activity
  tasks:readonly DashboardTask[]
  /** Current claims and positively associated working issues for this project. */
  branchIssues:readonly number[]
  branches?:readonly {branch:string;issue?:number}[]
}
export type ProjectQueueRow={key:string;title:string;state:string;issue?:number;pr?:number;branch?:string;detail?:string}
type Item={
  row:ProjectQueueRow; priority:number; createdAt?:number; position?:number
  pull?:Pull; issues:Set<number>; before:Set<Item>; notes:Set<string>; admitted:boolean
}
const rank={admitted:0,ready:1,contender:2,pending:3,working:4,blocked:5}
const number=(n:unknown):n is number=>typeof n==='number' && Number.isSafeInteger(n) && n>0
const issueNumber=(ref:string)=>/^#[1-9]\d*$/.test(ref) ? Number(ref.slice(1)) : 0
const textOrder=(a:string,b:string)=>a<b ? -1 : a>b ? 1 : 0
function merged(task:DashboardTask) {
  return task.stage==='complete' || /^(MERGED|CLEANUP_PENDING|COMPLETE)$/i.test(task.state)
}
function ongoing(task:DashboardTask) {
  return !merged(task) && !/^(CANCELLED|Lease expired)$/i.test(task.state) &&
    (task.stage!=='queue' || !!task.workspace || !!task.pr || /CLAIMED|PROVISIONING/i.test(task.state))
}
function compare(a:Item,b:Item) {
  return a.priority-b.priority || (a.position ?? Infinity)-(b.position ?? Infinity) ||
    comparePullAge({number:a.row.pr ?? a.row.issue ?? Infinity,createdAt:a.createdAt},
      {number:b.row.pr ?? b.row.issue ?? Infinity,createdAt:b.createdAt}) || textOrder(a.row.key,b.row.key)
}
function describePull(item:Item,pull:Pull) {
  item.pull=pull
  item.createdAt=pull.createdAt
  const notes=item.notes
  if (pull.draft) notes.add('Draft PR')
  if (pull.baseStatus==='conflict') notes.add('Merge conflict')
  if (pull.baseStatus==='behind') notes.add('Base branch changed')
  if (pull.baseStatus==='blocked') notes.add('Merge blocked on GitHub')
  if (pull.review==='CHANGES_REQUESTED') notes.add('Changes requested')
  else if (pull.review!=='APPROVED') notes.add(pull.review==='UNKNOWN' ? 'Approval unknown' : 'Awaiting current-head approval')
  if (pull.checks==='FAILURE') notes.add('Checks failed')
  else if (pull.checks!=='SUCCESS') notes.add(pull.checks==='PENDING' ? 'Checks pending' : 'Passing checks unverified')
  if (pull.pathsPartial!==false || !pull.overlaps) notes.add('Changed-path coverage incomplete')
  if (!pull.baseStatus && pull.mergeStateStatus!=='CLEAN' && !pull.draft) notes.add('Clean merge unverified')
  if (!notes.size) {item.row.state='Ready candidate'; item.priority=rank.ready}
  else if (pull.baseStatus || pull.review==='CHANGES_REQUESTED' || pull.checks==='FAILURE') {item.row.state='Blocked';item.priority=rank.blocked}
  else if (pull.draft) {item.row.state='Draft';item.priority=rank.working}
}

/** Read-only projection of one project's observed work. Each open PR keeps its own identity. */
export function projectQueue({activity,tasks,branchIssues,branches=[]}:Inputs):ProjectQueueRow[] {
  const items=new Map<string,Item>()
  function item(key:string,row:Omit<ProjectQueueRow,'key'>,priority:number) {
    let found=items.get(key)
    if (!found) {
      found={row:{key,...row},priority,issues:new Set(),before:new Set(),notes:new Set(),admitted:false}
      items.set(key,found)
    }
    return found
  }
  const pulls=new Map<number,Item>()
  function pullItem(n:number,title?:string) {
    const result=item('pr:'+n,{pr:n,title:title || 'PR #'+n,state:'Pending'},rank.pending)
    pulls.set(n,result)
    return result
  }
  for (const pr of activity?.pulls ?? []) {
    if (pr.merged || !number(pr.number)) continue
    const node=pullItem(pr.number,pr.title)
    describePull(node,pr)
    for (const n of pr.issues.filter(number)) node.issues.add(n)
  }
  for (const entry of activity?.mergeQueueEntries ?? []) {
    if (!number(entry.number)) continue
    const node=pullItem(entry.number,entry.title)
    node.priority=rank.admitted
    node.admitted=true
    node.row.state='GitHub merge queue'
    if (entry.position!==undefined && Number.isSafeInteger(entry.position) && entry.position>=0) {
      node.position=entry.position
      node.notes.add('GitHub queue position '+entry.position)
    }
  }
  const issues=new Map(activity?.issues.map(i=>[i.number,i]))
  const closedPulls=new Set([...(activity?.closedPulls ?? []),...(activity?.pulls.filter(p=>p.merged) ?? [])].map(p=>p.number))
  const closedIssues=new Set(activity?.closedIssues?.map(i=>i.number))
  const complete=new Set(tasks.filter(merged).map(t=>issueNumber(t.issue)))
  for (const i of activity?.closedIssues ?? []) if (i.completedGoal) complete.add(i.number)
  const repository=activity?.repository.toLowerCase()
  const heads=new Map<string,Item[]>()
  for (const node of pulls.values()) {
    const pr=node.pull
    if (pr?.headRefName && repository && pr.headRepository?.toLowerCase()===repository) {
      heads.set(pr.headRefName,[...(heads.get(pr.headRefName) ?? []),node])
    }
  }
  const activeTasks=tasks.filter(ongoing)
  const taskPull=new Map<DashboardTask,Item>()
  for (const task of activeTasks) {
    const match=task.pr?.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)\/?$/i)
    const n=issueNumber(task.issue)
    if (match && repository===match[1].toLowerCase() && number(n) && number(Number(match[2])) && !closedPulls.has(Number(match[2]))) {
      const node=pullItem(Number(match[2]),task.title)
      if (!node.pull?.issues.length || node.pull.issues.includes(n)) {
        node.issues.add(n)
        taskPull.set(task,node)
      }
      if (!node.pull && !node.admitted) node.notes.add('Open PR details unverified')
    }
  }
  const workBranches=new Map<string,Set<number>>()
  for (const {branch,issue} of branches) {
    if (!branch || branch===activity?.base) continue
    const links=workBranches.get(branch) ?? new Set<number>()
    if (number(issue)) links.add(issue)
    workBranches.set(branch,links)
  }
  for (const [branch,links] of workBranches) {
    const matches=heads.get(branch)
    if (matches?.length===1 && links.size===1) {
      const [n]=links
      if (!matches[0].issues.size || matches[0].issues.has(n)) matches[0].issues.add(n)
    }
  }
  const byIssue=new Map<number,Item[]>()
  for (const node of pulls.values()) {
    for (const n of node.issues) byIssue.set(n,[...(byIssue.get(n) ?? []),node])
    if (node.issues.size===1) node.row.issue=[...node.issues][0]
  }
  function issueItems(n:number,title?:string) {
    if (!number(n)) return []
    const existing=byIssue.get(n)
    if (existing) return existing
    if (closedIssues.has(n) || complete.has(n) && !issues.has(n)) return []
    const node=item('issue:'+n,{issue:n,title:issues.get(n)?.title || title || 'Issue #'+n,state:'In progress'},rank.working)
    node.issues.add(n)
    byIssue.set(n,[node])
    return [node]
  }
  for (const t of activeTasks) {
    const bound=taskPull.get(t)
    for (const node of bound ? [bound] : issueItems(issueNumber(t.issue),t.title)) {
      if (!node.row.pr) node.row.state=t.state
      if ((!t.head || !node.pull || t.head===node.pull.head) && (t.stage==='blocked' || /^Paused\s*\//i.test(t.state))) {
        node.notes.add(t.validation || t.state)
        if (!node.admitted) {node.row.state='Blocked';node.priority=rank.blocked}
      }
    }
  }
  for (const n of branchIssues) issueItems(n)
  for (const i of issues.values()) {
    if (i.assignees.length && i.labels.some(label=>/^(?:(?:status|state)[:/ -]+)?(?:taken|working|in[ -]progress)$/i.test(label))) issueItems(i.number)
  }
  for (const [branch,links] of workBranches) {
    if (links.size===1) {const [n]=links; issueItems(n); continue}
    if (!heads.has(branch)) {
      const node=item('branch:'+branch,{branch,title:branch,state:'Working branch'},rank.working)
      if (links.size>1) node.notes.add('Issue association ambiguous')
    }
  }
  function dependency(node:Item,n:number,source:number) {
    if (complete.has(n) && !issues.has(n)) return
    if (source!==n && node.issues.has(n)) {node.notes.add('Includes prerequisite #'+n);return}
    node.notes.add('Depends on issue #'+n)
    for (const parent of byIssue.get(n) ?? []) node.before.add(parent)
    if (!node.admitted) {node.row.state='Waiting on dependency';node.priority=rank.blocked}
  }
  for (const task of tasks.filter(t=>!merged(t))) for (const node of byIssue.get(issueNumber(task.issue)) ?? []) {
    for (const ref of task.dependencies) {
      const n=issueNumber(ref)
      if (number(n)) dependency(node,n,issueNumber(task.issue))
      else if (ref) {
        node.notes.add('Unresolved dependency: '+ref)
        if (!node.admitted) {node.row.state='Waiting on dependency';node.priority=rank.blocked}
      }
    }
  }
  for (const i of issues.values()) for (const n of i.blockedBy ?? []) {
    if (number(n)) for (const node of byIssue.get(i.number) ?? []) dependency(node,n,i.number)
  }
  for (const node of pulls.values()) {
    const pr=node.pull
    if ([...node.issues].some(n=>!closedIssues.has(n) && (!issues.get(n)?.blockedBy || issues.get(n)?.blockersPartial))) {
      node.notes.add('Issue dependency coverage incomplete')
      if (node.priority===rank.ready) {node.priority=rank.pending;node.row.state='Pending'}
    }
    if (!pr || pr.base===activity?.base) continue
    const parents=(heads.get(pr.base) ?? []).filter(p=>p!==node)
    if (parents.length===1) {
      node.before.add(parents[0])
      node.notes.add('Stacked on PR #'+parents[0].row.pr)
      if (!node.admitted) {node.row.state='Waiting on base';node.priority=rank.blocked}
    } else if (parents.length) {
      node.notes.add('Multiple PRs share base branch '+pr.base)
      if (!node.admitted) {node.row.state='Base dependency unclear';node.priority=rank.blocked}
    } else {
      node.notes.add('Targets '+pr.base+' instead of '+activity?.base)
      if (!node.admitted) {node.row.state='Non-default base';node.priority=rank.blocked}
    }
  }
  orderPathContenders(pulls)
  return orderedRows([...items.values()])
}

function orderPathContenders(pulls:Map<number,Item>) {
  // Normalize positive overlap evidence. A bounded response may retain only
  // one side, but the same changed path belongs to both PRs.
  const overlaps=new Map<number,Set<number>>()
  function overlap(a:number,b:number) {
    const peers=overlaps.get(a) ?? new Set<number>()
    peers.add(b)
    overlaps.set(a,peers)
  }
  for (const node of pulls.values()) for (const peer of node.pull?.overlaps ?? []) {
    const n=node.row.pr!
    if (number(peer) && peer!==n && (!pulls.get(peer)?.pull || pulls.get(peer)?.pull?.base===node.pull?.base)) {
      overlap(n,peer)
      overlap(peer,n)
    }
  }
  // Choose one ready contender per observed same-base path conflict. A draft
  // cannot reserve paths. Keep GitHub's order for already-admitted changes.
  const leaders=new Set([...pulls.values()].filter(p=>p.admitted).map(p=>p.row.pr!))
  for (const node of [...pulls.values()].sort(compare)) {
    const conflicts=[...(overlaps.get(node.row.pr!) ?? [])].sort((a,b)=>a-b)
    if (!conflicts.length) continue
    node.notes.add('Changed paths overlap '+conflicts.map(n=>'PR #'+n).join(', '))
    if (node.priority!==rank.ready) continue
    const prior=conflicts.filter(n=>leaders.has(n))
    if (prior.length || conflicts.some(n=>!pulls.has(n))) {
      node.row.state='Waiting on shared paths'
      node.priority=rank.blocked
      for (const n of prior) node.before.add(pulls.get(n)!)
      if (prior.length) node.notes.add('Recheck after '+prior.map(n=>'PR #'+n).join(', '))
      else node.notes.add('Conflicting PR details unavailable')
    } else {
      node.priority=rank.contender
      leaders.add(node.row.pr!)
    }
  }
}

function orderedRows(items:Item[]) {
  // Identify members of dependency cycles, including self-dependencies. Rows
  // downstream of a cycle still follow their prerequisite.
  const ancestors=new Map<Item,Set<Item>>()
  for (const start of items) {
    const pending=[...start.before],seen=new Set<Item>()
    while (pending.length) {
      const next=pending.pop()!
      if (!seen.has(next)) {seen.add(next);pending.push(...next.before)}
    }
    ancestors.set(start,seen)
  }
  for (const node of items) if (ancestors.get(node)!.has(node)) {
    node.notes.add('Dependency cycle')
    if (!node.admitted) node.row.state='Dependency cycle'
  }
  const remaining=new Set(items.sort(compare))
  const rows:ProjectQueueRow[]=[]
  while (remaining.size) {
    const next=[...remaining].find(n=>n.admitted || [...n.before].every(p=>!remaining.has(p) || ancestors.get(p)!.has(n)))!
    remaining.delete(next)
    const notes=[...next.notes].sort(textOrder)
    rows.push(notes.length ? {...next.row,detail:notes.join(' · ')} : next.row)
  }
  return rows
}
