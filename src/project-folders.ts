import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { ProjectInventory } from './protocol'
import { display } from './worker-observability'

type Project = ProjectInventory['projects'][number]
type Registration = {project:Project; path:unknown; host:string|null; onThisMachine?:boolean}

function folder(path:unknown) {
  if (typeof path!=='string' || !path || path.includes('\0')) return
  const windows=/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(path)
  const api=windows ? win32 : posix
  if (!api.isAbsolute(path)) return
  const root=api.parse(path).root
  const parts=path.slice(root.length).split(windows ? /[\\/]+/ : /\/+/).filter(p=>p && p!=='.')
  // Resolving ".." lexically can cross a symlink and identify the wrong directory.
  if (parts.includes('..')) return
  return {key:JSON.stringify([windows ? root.replace(/\\/g,'/').toLowerCase() : root,parts]),parts}
}

const nameKey=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()

// Only folder labels and references to existing registration IDs cross the panel boundary.
export async function addPickerFolders(registrations:Registration[]) {
  const rows=registrations.map(r=>({...r,folder:folder(r.path),key:nameKey(r.project.name)}))
  const byName=new Map<string,typeof rows>()
  for (const row of rows) {
    const siblings=byName.get(row.key)
    if (siblings) siblings.push(row)
    else byName.set(row.key,[row])
  }
  // A local filesystem lookup can prove two spellings identify the same directory.
  // Restrict the extra I/O to names that could be confused in the picker.
  const physical=new Map<string,Promise<string|undefined>>()
  for (const row of rows) {
    if (!row.onThisMachine || !row.folder || typeof row.path!=='string' ||
        byName.get(row.key)!.length<2 || physical.has(row.folder.key)) continue
    physical.set(row.folder.key,stat(row.path,{bigint:true})
      .then(s=>s.isDirectory() && s.ino!==BigInt(0) ? String(s.dev)+'/'+s.ino : undefined,()=>undefined))
  }
  const groups=new Map<string,Project[]>()
  for (const row of rows) {
    if (!row.folder || !row.host) continue
    const identity=row.onThisMachine ? await physical.get(row.folder.key) : undefined
    const key=JSON.stringify([row.host,row.project.kind,identity ?? row.folder.key])
    const group=groups.get(key)
    if (group) group.push(row.project)
    else groups.set(key,[row.project])
  }
  for (const group of groups.values()) {
    group.sort((a,b)=>Number(a.hidden)-Number(b.hidden) || (a.name<b.name ? -1 : a.name>b.name ? 1 : a.id.localeCompare(b.id)))
    for (const alias of group.slice(1)) alias.pickerAliasOf=group[0].id
  }
  for (const siblings of byName.values()) {
    const choices=siblings.filter(r=>!r.project.pickerAliasOf && r.folder?.parts.length)
    const suffixCounts=new Map<string,number>()
    const uniquePaths=new Set(choices.map(row=>nameKey(row.folder!.parts.join('/'))))
    if (uniquePaths.size>1) {
      for (const path of uniquePaths) {
        const parts=path.split('/')
        for (let i=parts.length-1;i>=0;i--) {
          const suffix=parts.slice(i).join('/')
          suffixCounts.set(suffix,(suffixCounts.get(suffix) ?? 0)+1)
        }
      }
    }
    for (const row of choices) {
      const parts=row.folder!.parts
      let start=parts.length-1
      while (start>0 && (suffixCounts.get(nameKey(parts.slice(start).join('/'))) ?? 0)>1) start--
      row.project.folderLabel=display(parts.slice(start).join('/'),120)
    }
  }
}
