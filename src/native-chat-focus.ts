import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'

export type ChatReference = {session:string; paneKey:string; provider:string; worktreeId:string}
export type NativeChat = ChatReference & {kind:'chat'; workspace:string; projectId:string; repository:string; title:string; terminal?:never}
export type LocalQuery = (args:string[])=>Promise<unknown>

export async function localQuery(args:string[]):Promise<unknown> {
  const {stdout}=await promisify(execFile)(orcaExecutable(),[...args,'--environment','local','--json'],
    {windowsHide:true,timeout:8000,maxBuffer:1024*1024,encoding:'utf8'})
  return JSON.parse(stdout)
}
export function record(value:unknown):value is Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value)
}
function result(response:unknown) {
  return record(response) && response.ok===true && record(response.result) ? response.result : null
}
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export function chatHandle(session:unknown,pane:unknown) {
  if (typeof session!=='string' || !uuid.test(session) || typeof pane!=='string') return false
  const prefix='structured-agent-session-'+session+':'
  return pane.startsWith(prefix) && uuid.test(pane.slice(prefix.length))
}

export async function readChat(ref:ChatReference,query:LocalQuery) {
  if (!chatHandle(ref.session,ref.paneKey)) return null
  const [show,listing]=await Promise.all([
    query(['agent','show','orca_session_id:'+ref.session]).then(result),
    query(['agent','list','--worktree','id:'+ref.worktreeId]).then(result)
  ])
  // Windows exposes each sidebar agent's title beneath its exact checkout, without a pane
  // ID on the leaf. A complete one-agent inventory makes that leaf unambiguous.
  if (show?.kind!=='chat' || show.orcaSessionId!==ref.session || !Array.isArray(show.places) ||
      show.places.length!==1 || listing?.truncated!==false || !Array.isArray(listing.agents) ||
      listing.agents.length!==1) return null
  for (const place of [show.places[0],listing.agents[0]]) {
    if (!record(place) || place.kind!=='chat' || place.orcaSessionId!==ref.session || place.hostId!=='local' ||
        place.paneKey!==ref.paneKey || place.agent!==ref.provider || typeof place.worktreeId!=='string' ||
        place.worktreeId.replaceAll('\\','/')!==ref.worktreeId || typeof place.title!=='string' ||
        !place.title.trim() || place.title.length>256 || /[\x00-\x1f\x7f]/.test(place.title) ||
        !['working','waiting','blocked','done'].includes(String(place.state))) return null
  }
  const title:string=show.places[0].title
  return title===listing.agents[0].title ? title : null
}

function tree(response:unknown) {
  const snapshot=result(response)?.snapshot
  return record(snapshot) && record(snapshot.truncation) && snapshot.truncation.truncated===false &&
    !snapshot.treeDiff && typeof snapshot.treeText==='string' ? snapshot.treeText.split(/\r?\n/) : null
}
function optionIndex(lines:string[],option:string) {
  const rows=lines.flatMap(line=>{
    const entry=/^\t*(\d+) option (.+), Secondary Actions: Select$/.exec(line)
    return entry && entry[2]===option ? [entry[1]] : []
  })
  return rows.length===1 ? rows[0] : null
}
function rowIndex(lines:string[],title:string,index:string,option:string) {
  const root=lines.indexOf(index+' option '+option+', Secondary Actions: Select')
  if (root<0 || lines.slice(root+1).some(line=>/^\d+ /.test(line))) return null
  lines=lines.slice(root+1)
  const trees=lines.filter(line=>/^\t*\d+ tree Agents$/.test(line))
  const rows=lines.filter(line=>/^\t*\d+ tree item /.test(line))
  if (trees.length!==1 || rows.length!==1) return null
  const parent=lines.indexOf(trees[0])
  const row=/^(\t*)(\d+) tree item (?:Working|Waiting|Blocked|Done)(?: \u00b7 Unread)? (.+), Secondary Actions: Select$/.exec(rows[0])
  if (!row || lines[parent+1]!==rows[0] || row[1].length!==trees[0].length-trees[0].trimStart().length+1 ||
      !(row[3]===title || row[3].startsWith(title+' - '))) return null
  return row[2]
}

// A chat has no terminal.focus handle. Address only the verified workspace's sole live
// agent through its native sidebar row, using the Windows provider's advertised Select.
export async function focusNativeChat(chat:NativeChat,query:LocalQuery=localQuery):Promise<boolean> {
  if (await readChat(chat,query)!==chat.title) return false
  const windows=result(await query(['computer','list-windows','--app','Orca']))
  if (!Array.isArray(windows?.windows) || windows.windows.length!==1) return false
  const window=windows.windows[0]
  if (!record(window) || !Number.isSafeInteger(window.id) || window.isMinimized!==false || window.isOffscreen!==false ||
      !record(window.app) || window.app.bundleId!=='Orca' || !record(window.platform) || window.platform.backend!=='uia') return false
  const scope=['--app','Orca','--window-id',String(window.id),'--session','autopilot-'+randomUUID(),'--no-screenshot']
  const option='worktree-list-option-'+encodeURIComponent('project:github:'+chat.repository.toLowerCase()+':local|'+chat.worktreeId)
  const directory=tree(await query(['computer','get-app-state',...scope,'--query',option]))
  const index=directory && optionIndex(directory,option)
  if (!index) return false
  const subtree=tree(await query(['computer','get-app-state',...scope,'--element-index',index]))
  const agent=subtree && rowIndex(subtree,chat.title,index,option)
  if (!agent) return false
  const after=tree(await query(['computer','perform-secondary-action',...scope,'--element-index',agent,'--action','Select','--full-tree']))
  if (!after || !after.some(line=>/^\t*\d+ region Conversation$/.test(line)) ||
      !after.some(line=>/^\t*\d+ button Chat settings, Secondary Actions: Expand$/.test(line))) return false
  const tabs=after.filter(line=>/^\t*\d+ sortable /.test(line))
  if (tabs.length!==1 || !tabs[0].endsWith(' '+chat.title+' Close tab '+chat.title)) return false
  const active=result(await query(['worktree','show','--worktree','active']))?.worktree
  return record(active) && active.hostId==='local' && active.repoId===chat.projectId && typeof active.id==='string' &&
    active.id.replaceAll('\\','/')===chat.worktreeId && await readChat(chat,query)===chat.title
}
