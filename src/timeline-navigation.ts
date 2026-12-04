import {createHash} from 'node:crypto'
import type {OrcaWorkerApi} from 'orca/worker'
import type {DashboardTask} from './protocol'
import {timelineUrl,type TimelineItem} from './timeline-item'
import type {TasksReturn} from './tasks-navigation'
import {githubRead} from './policy'
import {focusTimelineAgent,resolveTimelineAgent} from './timeline-agent'
import {revealTaskDetail} from './native-task-detail'

type VerifiedItem = {
  title:string
  state:'open'|'closed'|'merged'
}
type GitHubItem = {number:number;html_url:string;title:string;state:string;pull_request?:{merged_at?:string|null}}

async function readItem(item:TimelineItem):Promise<VerifiedItem> {
  const observed=await githubRead<GitHubItem>(item.repository,'issues/'+item.number)
  const url=timelineUrl(item)
  if (!url || observed.html_url?.toLowerCase()!==url.toLowerCase() || observed.number!==item.number ||
      !!observed.pull_request!==(item.kind==='pr') || !['open','closed'].includes(observed.state) ||
      typeof observed.title!=='string' || !observed.title.trim()) throw new Error('GitHub item identity changed.')
  const state=observed.pull_request?.merged_at?'merged':observed.state==='closed'?'closed':'open'
  return {title:observed.title,state}
}
const native={resolve:resolveTimelineAgent,focus:focusTimelineAgent,detail:revealTaskDetail,readItem}
type Scope = {
  project(item:TimelineItem):Promise<{name:string}>
  journal(item:TimelineItem):Promise<DashboardTask[]>
}

export function registerTimelineNavigation(orca:OrcaWorkerApi,scope:Scope,openTasks:(target:TasksReturn)=>Promise<{ran:true}>,adapter=native) {
  async function project(item:TimelineItem) {
    if (!timelineUrl(item) || !orca.grantedCapabilities.includes('workspace:read')) throw new Error('Project unavailable.')
    return scope.project(item)
  }
  async function agent(item:TimelineItem) {
    await project(item)
    if (!orca.grantedCapabilities.includes('workspace:write') || !orca.grantedCapabilities.includes('agent:read')) return null
    const match=await adapter.resolve(orca,item,await scope.journal(item))
    if (!match) return null
    await project(item)
    const pane=match.kind==='chat'
      ? ['chat',match.workspace,match.worktreeId,match.session,match.paneKey,match.provider,match.title]
      : ['terminal',match.workspace,match.terminal,match.session ?? null]
    const token=createHash('sha256').update(JSON.stringify([item.projectId,item.repository.toLowerCase(),item.kind,item.number,pane])).digest('hex')
    return {match,token}
  }
  orca.panels.handle('timeline.agent',async item=>(await agent(item))?.token ?? null)
  orca.panels.handle('timeline.focusAgent',async ({item,token})=>{
    if (typeof token!=='string' || !/^[0-9a-f]{64}$/.test(token)) return false
    const current=await agent(item)
    return !!current && token===current.token && adapter.focus(orca,current.match)
  })
  let opening=false
  orca.panels.handle('timeline.openTask',async ({item,page}):Promise<{opened:'item'|'module'}>=>{
    if (opening || !Number.isSafeInteger(page) || page<0) throw new Error('Task navigation unavailable.')
    opening=true
    try {
      await project(item)
      const {title,state}=await adapter.readItem(item)
      const {name}=await project(item)
      const group=item.kind==='issue'?'issues':state==='merged'?'merged':'open'
      await openTasks({projectId:item.projectId,repository:item.repository,number:item.number,group,page,surface:'all'})
      const matched=await adapter.detail({repository:item.repository,number:item.number,kind:item.kind,title,state,projectName:name})
        .catch(()=>false)
      return {opened:matched?'item':'module'}
    } finally { opening=false }
  })
}
