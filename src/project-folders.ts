import { realpath, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { clearTimeout, setTimeout } from 'node:timers'
import type { ProjectInventory } from './protocol'
import { display } from './worker-observability'

type Project = ProjectInventory['projects'][number]
type Registration = {project:Project; path:unknown; host:string|null; onThisMachine?:boolean}

function folder(path:unknown, local:boolean, shared:boolean) {
  if (typeof path!=='string' || !path || path.includes('\0')) return
  const drive=/^[a-z]:[\\/]/i.test(path)
  const unc=path.startsWith('\\\\') || (local && process.platform==='win32' && path.startsWith('//'))
  const ambiguous=path.startsWith('//') && !unc
  const windows=drive || unc
  if (local && windows!==(process.platform==='win32')) return
  // Device and verbatim paths have different rules for dots and separators.
  if (unc && (!/^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path) || /^[\\/]{2}[?.][\\/]/.test(path))) return
  const api=windows ? win32 : posix
  if (!api.isAbsolute(path)) return
  const root=api.parse(path).root
  const parts=path.slice(root.length).split(windows ? /[\\/]+/ : /\/+/).filter(p=>p && p!=='.')
  if (parts.includes('..')) return
  const volume=drive ? root.slice(0,2).toUpperCase() : unc ? root.replace(/\\/g,'/').replace(/\/$/,'') : '/'
  const rootLabel=unc ? volume.slice(volume.lastIndexOf('/')+1) : volume
  // A remote // prefix could be POSIX or UNC. Only exact spellings prove identity.
  const key=ambiguous ? JSON.stringify(['literal',path]) : JSON.stringify([volume,parts])
  // For paired rows, a UNC authority/share (including a possible // spelling) is private.
  return {key,parts:shared && ambiguous ? parts.slice(2) : parts,rootLabel:shared ? '' : rootLabel}
}

const nameKey=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()

// A network mount can hang even when the path starts with a local drive letter.
// Bound the whole refresh and keep timed-out requests counted until the OS returns.
const maxLookups=2
const lookupBudgetMs=250
let activeLookups=0

async function directoryIdentity(path:string) {
  const info=await stat(path,{bigint:true})
  if (!info.isDirectory()) return
  // POSIX realpath can preserve the supplied case on a case-insensitive mount.
  if (process.platform!=='win32' && info.dev!==0n && info.ino!==0n) {
    return JSON.stringify([info.dev.toString(),info.ino.toString()])
  }
  // On Windows file IDs are volume-relative, and network volumes may reuse
  // device numbers. Canonical paths also distinguish drives and UNC shares.
  return realpath(path)
}

type Lookup = (path:string)=>Promise<string|undefined>

async function physicalPaths(paths:Map<string,string>, lookup:Lookup) {
  const physical=new Map<string,string>()
  if (paths.size<2) return physical
  const remaining=paths.entries()
  const deadline=Date.now()+lookupBudgetMs
  async function probe() {
    while (activeLookups<maxLookups) {
      const budget=deadline-Date.now()
      const next=remaining.next()
      if (budget<=0 || next.done) return
      const [key,path]=next.value
      activeLookups++
      const request=Promise.resolve().then(()=>lookup(path)).catch(()=>undefined).finally(()=>{ activeLookups-- })
      const identity=await new Promise<string|undefined>(resolve=>{
        const timer=setTimeout(()=>resolve(undefined),budget)
        void request.then(result=>{ clearTimeout(timer); resolve(result) })
      })
      if (identity) physical.set(key,identity)
    }
  }
  await Promise.all([probe(),probe()])
  return physical
}

type Row = Registration & {folder:ReturnType<typeof folder>}

// Count distinct paths ending in each suffix without building a string for every suffix.
type Suffix = {count:number; children:Map<string,Suffix>}
function suffixDepths(paths:Map<string,string[]>) {
  const root:Suffix={count:0,children:new Map()}
  for (const parts of paths.values()) {
    let node=root
    for (let i=parts.length-1;i>=0;i--) {
      let child=node.children.get(parts[i])
      if (!child) {
        child={count:0,children:new Map()}
        node.children.set(parts[i],child)
      }
      child.count++
      node=child
    }
  }
  const depths=new Map<string,number>()
  for (const [key,parts] of paths) {
    let node=root, i=parts.length
    while (i>0) {
      node=node.children.get(parts[--i])!
      if (node.count===1) break
    }
    depths.set(key,parts.length-i)
  }
  return depths
}

function labelFolders(siblings:Row[]) {
  const choices=siblings.filter(row=>!row.project.pickerAliasOf && row.folder)
  const paths=new Map<string,string[]>()
  const volumes=new Map<string,Set<string>>()
  const spellings=new Map<string,Map<string,string[]>>()
  for (const {folder} of choices) {
    const {parts,rootLabel}=folder!
    const folded=parts.map(nameKey), key=JSON.stringify(folded)
    paths.set(key,folded)
    if (!volumes.has(key)) volumes.set(key,new Set())
    volumes.get(key)!.add(rootLabel)
    if (!spellings.has(key)) spellings.set(key,new Map())
    spellings.get(key)!.set(JSON.stringify(parts),parts)
  }
  const foldedDepths=suffixDepths(paths)
  const caseDepths=new Map<string,number>()
  for (const variants of spellings.values()) {
    if (variants.size>1) for (const [key,depth] of suffixDepths(variants)) caseDepths.set(key,depth)
  }
  for (const {project,folder} of choices) {
    const {parts,rootLabel}=folder!
    const key=JSON.stringify(parts.map(nameKey))
    const depth=Math.max(foldedDepths.get(key)!,caseDepths.get(JSON.stringify(parts)) ?? 0)
    let suffix=parts.slice(-depth).join('/')
    if (suffix && volumes.get(key)!.size>1) suffix+=' ('+rootLabel+')'
    if (suffix || rootLabel) project.folderLabel=display(suffix || rootLabel,120)
  }
}

// Only folder labels and references to existing registration IDs cross the panel boundary.
export async function addPickerFolders(registrations:Registration[], lookup:Lookup=directoryIdentity) {
  const byName=new Map<string,Row[]>()
  const paths=new Map<string,string>()
  const rows=registrations.map(r=>({...r,folder:folder(r.path,r.onThisMachine===true,!!r.project.sharedServer)}))
  for (const row of rows) {
    delete row.project.pickerAliasOf
    delete row.project.folderLabel
    const key=JSON.stringify([nameKey(row.project.name),nameKey(row.project.sharedServer ?? '')])
    const siblings=byName.get(key)
    if (siblings) siblings.push(row)
    else byName.set(key,[row])
    if (row.host && row.onThisMachine && row.folder && typeof row.path==='string') paths.set(row.folder.key,row.path)
  }
  const physical=await physicalPaths(paths,lookup)
  const groups=new Map<string,Project[]>()
  for (const row of rows) {
    if (!row.folder || !row.host) continue
    const identity=row.onThisMachine ? physical.get(row.folder.key) : undefined
    const key=JSON.stringify([row.host,row.project.kind,identity ?? null,identity ? null : row.folder.key])
    const group=groups.get(key)
    if (group) group.push(row.project)
    else groups.set(key,[row.project])
  }
  for (const group of groups.values()) {
    group.sort((a,b)=>Number(a.hidden)-Number(b.hidden) || (a.name<b.name ? -1 : a.name>b.name ? 1 : a.id.localeCompare(b.id)))
    for (const alias of group.slice(1)) alias.pickerAliasOf=group[0].id
  }
  for (const siblings of byName.values()) labelFolders(siblings)
}
