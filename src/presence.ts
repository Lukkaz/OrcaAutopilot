import { Buffer } from 'node:buffer'
import type { GhRunner } from './github'
import type { Station } from './protocol'
import { workstationName } from './worker-observability'

export const presenceInterval = 10 * 60_000
const branch = 'refs/heads/autopilot/presence'
const path = '.orca-autopilot-presence-v2.json'
const legacyPath = '.orca-autopilot-presence-v1.json'
const namePath = '.orca-autopilot-workstation-names-v1.json'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export function recentPresence(at:number, now=Date.now()) {
  return Number.isSafeInteger(at) && at>0 && at<=now && now-at<3*presenceInterval
}

export function currentNames(rows:Station[], now=Date.now()):Station[] {
  return rows.map(({name,...row})=>workstationName(name) && recentPresence(row.at,now) ? {...row,name} : row)
}
function validStation(row: Station, now: number) {
  return row && typeof row.id === 'string' && uuid.test(row.id) && Number.isSafeInteger(row.assigned) && row.assigned >= 0 &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= now + 60_000 &&
    Object.keys(row).every(k => ['id','assigned','at'].includes(k))
}

type PresenceBlob = { __typename:string; isTruncated:boolean; byteSize:number; text:string } | null
type NamedReport = {id:string; at:number; name:string}
function namedReports(blob:PresenceBlob, repositoryId:string): NamedReport[] {
  if (blob===null) return []
  if (blob?.__typename!=='Blob' || blob.isTruncated!==false || !Number.isSafeInteger(blob.byteSize) ||
      blob.byteSize>16384 || typeof blob.text!=='string' || Buffer.byteLength(blob.text)>16384) throw new Error('Unreadable workstation names')
  const data=JSON.parse(blob.text)
  if (data?.repositoryId!==repositoryId) return []
  if (!Array.isArray(data.reports) || data.reports.length>32) throw new Error('Invalid workstation names')
  const reports:NamedReport[]=data.reports
  if (reports.some(r=>!r || typeof r.id!=='string' || !uuid.test(r.id) || !Number.isSafeInteger(r.at) || r.at<=0 || !workstationName(r.name)) ||
      new Set(reports.map(r=>r.id)).size!==reports.length) throw new Error('Invalid workstation names')
  return reports.map(({id,at,name})=>({id,at,name}))
}
function samples(blob: PresenceBlob, legacy: boolean): Station[] {
  if (blob === null) return []
  if (blob?.__typename !== 'Blob' || blob.isTruncated !== false || blob.byteSize > 8192) throw new Error('Presence file unreadable')
  const rows = JSON.parse(blob.text)
  if (!Array.isArray(rows) || rows.length > 32) throw new Error('Invalid presence file')
  const result = rows.map(row => {
    if (legacy && row && typeof row === 'object') {
      const {capacity,...sample} = row
      if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 30) throw new Error('Invalid legacy workstation')
      row = sample
    }
    if (!validStation(row,Date.now())) throw new Error('Invalid presence file')
    return row as Station
  })
  if (new Set(result.map(s=>s.id)).size !== result.length) throw new Error('Duplicate workstation identity')
  return result
}

export async function syncPresence(gh: GhRunner, repositoryId: string, own?: Station) {
  const name=own?.name
  if (own) {
    const {name:reportedName,...anonymous}=own
    if (!validStation(anonymous,Date.now()) || (reportedName!==undefined && !workstationName(reportedName)))
      throw new Error('Invalid workstation sample')
  }
  async function query(source: string, fields: Record<string,string>) {
    const result = JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query='+source,
      ...Object.entries(fields).flatMap(([k,v]) => ['-f', k+'='+v])]))
    if (result.errors || !result.data) throw new Error('Presence request failed')
    return result.data
  }
  const {node} = await query('query($repo:ID!,$ref:String!){node(id:$repo){... on Repository{id viewerPermission defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){id target{oid}}}}}', {repo:repositoryId,ref:branch})
  if (node?.id!==repositoryId) throw new Error('Presence repository changed')
  if (own && !['ADMIN','MAINTAIN','WRITE'].includes(node.viewerPermission)) throw new Error('Presence write permission unavailable')
  if (!node?.defaultBranchRef || 'refs/heads/'+node.defaultBranchRef.name === branch) throw new Error('Presence branch unavailable')
  let ref = node.ref
  if (ref === null) {
    if (!own) return []
    const data = await query('mutation($repo:ID!,$ref:String!,$oid:GitObjectID!){createRef(input:{repositoryId:$repo,name:$ref,oid:$oid}){ref{id target{oid}}}}',
      {repo:repositoryId,ref:branch,oid:node.defaultBranchRef.target.oid})
    ref = data.createRef.ref
  }
  if (!ref?.id || !/^[a-f0-9]{40}$/.test(ref.target?.oid)) throw new Error('Presence branch unreadable')
  const fields = '{__typename ... on Blob{text isTruncated byteSize}}'
  const result = await query('query($repo:ID!,$expr:String!,$legacy:String!,$names:String!){node(id:$repo){... on Repository{object(expression:$expr)'+fields+' legacy:object(expression:$legacy)'+fields+' names:object(expression:$names)'+fields+'}}}',
    {repo:repositoryId,expr:ref.target.oid+':'+path,legacy:ref.target.oid+':'+legacyPath,names:ref.target.oid+':'+namePath})
  const older = samples(result.node.legacy,true)
  let rows = samples(result.node.object,false)
  let reports:NamedReport[]=[]
  try { reports=namedReports(result.node.names,repositoryId) }
  catch (error) { if (name) throw error } // Anonymous coordination survives an unreadable optional name file.
  function visible() {
    const stations = new Map(older.map(s => [s.id,s]))
    for (const row of rows) {
      if ((stations.get(row.id)?.at ?? 0) <= row.at) stations.set(row.id,row)
    }
    return currentNames([...stations.values()].map(row=>{
      const report=reports.find(r=>r.id===row.id && r.at===row.at)
      return report ? {...row,name:report.name} : row
    }))
  }
  if (!own) return visible()
  const previous = rows.find(row=>row.id === own.id)
  if (previous && own.at - previous.at < presenceInterval) return visible()
  rows = rows.filter(row => row.id !== own.id && own.at - row.at < 7 * 86400_000)
  if (rows.length >= 32) throw new Error('Presence file full')
  rows.push({id:own.id,assigned:own.assigned,at:own.at})
  const variables:Record<string,string>={ref:ref.id,oid:ref.target.oid,path,content:Buffer.from(JSON.stringify(rows)).toString('base64')}
  if (name) {
    reports=reports.filter(r=>r.id!==own.id && recentPresence(r.at) && rows.some(row=>row.id===r.id && row.at===r.at))
    reports.push({id:own.id,at:own.at,name})
    variables.namesPath=namePath
    variables.names=Buffer.from(JSON.stringify({repositoryId,reports})).toString('base64')
  }
  const extraVariables=name ? ',$names:Base64String!,$namesPath:String!' : ''
  const extraFile=name ? ',{path:$namesPath,contents:$names}' : ''
  const written = await query('mutation($ref:ID!,$oid:GitObjectID!,$content:Base64String!,$path:String!'+extraVariables+'){createCommitOnBranch(input:{branch:{id:$ref},expectedHeadOid:$oid,message:{headline:"Update workstation presence [skip ci]"},fileChanges:{additions:[{path:$path,contents:$content}'+extraFile+']}}){commit{oid}}}', variables)
  if (!written.createCommitOnBranch?.commit?.oid) throw new Error('Presence update unconfirmed')
  return visible()
}
