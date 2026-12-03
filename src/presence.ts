import { Buffer } from 'node:buffer'
import type { GhRunner } from './github'
import type { Station } from './protocol'

export const presenceInterval = 10 * 60_000
const branch = 'refs/heads/autopilot/presence'
const path = '.orca-autopilot-presence-v2.json'
const legacyPath = '.orca-autopilot-presence-v1.json'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
function validStation(row: Station, now: number) {
  return row && typeof row.id === 'string' && uuid.test(row.id) && Number.isSafeInteger(row.assigned) && row.assigned >= 0 &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= now + 60_000 &&
    Object.keys(row).every(k => ['id','assigned','at'].includes(k))
}

type PresenceBlob = { __typename:string; isTruncated:boolean; byteSize:number; text:string } | null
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
  if (own && !validStation(own, Date.now())) throw new Error('Invalid workstation sample')
  async function query(source: string, fields: Record<string,string>) {
    const result = JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query='+source,
      ...Object.entries(fields).flatMap(([k,v]) => ['-f', k+'='+v])]))
    if (result.errors || !result.data) throw new Error('Presence request failed')
    return result.data
  }
  const {node} = await query('query($repo:ID!,$ref:String!){node(id:$repo){... on Repository{defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){id target{oid}}}}}', {repo:repositoryId,ref:branch})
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
  const result = await query('query($repo:ID!,$expr:String!,$legacy:String!){node(id:$repo){... on Repository{object(expression:$expr)'+fields+' legacy:object(expression:$legacy)'+fields+'}}}',
    {repo:repositoryId,expr:ref.target.oid+':'+path,legacy:ref.target.oid+':'+legacyPath})
  const older = samples(result.node.legacy,true)
  let rows = samples(result.node.object,false)
  function visible() {
    const stations = new Map(older.map(s => [s.id,s]))
    for (const row of rows) {
      if ((stations.get(row.id)?.at ?? 0) <= row.at) stations.set(row.id,row)
    }
    return [...stations.values()]
  }
  if (!own) return visible()
  const previous = rows.find(row=>row.id === own.id)
  if (previous && own.at - previous.at < presenceInterval) return visible()
  rows = rows.filter(row => row.id !== own.id && own.at - row.at < 7 * 86400_000)
  if (rows.length >= 32) throw new Error('Presence file full')
  rows.push(own)
  const written = await query('mutation($ref:ID!,$oid:GitObjectID!,$content:Base64String!,$path:String!){createCommitOnBranch(input:{branch:{id:$ref},expectedHeadOid:$oid,message:{headline:"Update workstation presence [skip ci]"},fileChanges:{additions:[{path:$path,contents:$content}]}}){commit{oid}}}',
    {ref:ref.id,oid:ref.target.oid,path,content:Buffer.from(JSON.stringify(rows)).toString('base64')})
  if (!written.createCommitOnBranch?.commit?.oid) throw new Error('Presence update unconfirmed')
  return visible()
}
