import { Buffer } from 'node:buffer'
import type { GhRunner } from './github'
import type { Station, StationBranch } from './protocol'
import {validTurnForecast} from './forecast-display'
import { displayBranch, workstationName } from './worker-observability'

export const presenceInterval = 10 * 60_000
const branch = 'refs/heads/autopilot/presence'
const path = '.orca-autopilot-presence-v2.json'
const legacyPath = '.orca-autopilot-presence-v1.json'
const namePath = '.orca-autopilot-workstation-names-v1.json'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
type Branch = StationBranch
type ReportedStation = Station & {branches?:Branch[]}
export const maxPresenceBranches = 16
export function validPresenceBranch(value:unknown): value is Branch {
  if (!value || typeof value!=='object') return false
  const {branch,provider,forecast,state,issue,unavailable,dispatchedTask}=value as Branch
  return Object.keys(value).every(k=>['branch','provider','forecast','issue','state','unavailable','dispatchedTask'].includes(k)) &&
    (dispatchedTask===undefined || dispatchedTask===true && !state) &&
    (unavailable===undefined || (!state && !forecast && (unavailable==='insufficient-history' || unavailable==='insufficient-tail'))) &&
    (state===undefined || state==='waiting' || state==='blocked') &&
    (issue===undefined || (Number.isSafeInteger(issue) && issue>0)) &&
    (state===undefined || issue!==undefined) &&
    (forecast===undefined || (!state && validTurnForecast(forecast))) &&
    typeof branch==='string' && displayBranch(branch).branch===branch &&
    !/(?:^|\/)\.|\.lock(?:\/|$)|\.$|^-|^@$|[\p{C}]/u.test(branch) &&
    workstationName(provider) && provider.length<=48
}
function validBranches(value:unknown): value is Branch[] {
  return Array.isArray(value) && value.length<=maxPresenceBranches && value.every(validPresenceBranch) &&
    new Set(value.map(v=>JSON.stringify([v.branch,v.provider]))).size===value.length
}

function workingBranches(rows:Branch[]) {
  return rows.filter(row=>!row.state).map(({branch,provider})=>({branch,provider}))
}

function validWorkingAgents(value:unknown,branches:Branch[]):value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=branches.filter(b=>!b.state).length
}

// Separate files bound each writer's commit and keep legacy readers' two files unchanged in format.
const branchesPath=(id:string)=>'.orca-autopilot-branches-v1/'+id+'.json'

export function recentPresence(at:number, now=Date.now()) {
  return Number.isSafeInteger(at) && at>0 && at<=now && now-at<3*presenceInterval
}

export function currentNames(rows:ReportedStation[], now=Date.now()):ReportedStation[] {
  return rows.map(({name,branches,branchesPartial,workingAgents,...row})=>workstationName(name) && recentPresence(row.at,now)
    ? {...row,name,...(validBranches(branches) ? {branches,...(branchesPartial ? {branchesPartial} : {}),
        ...(validWorkingAgents(workingAgents,branches) ? {workingAgents} : {})} : {})} : row)
}
function validStation(row: Station, now: number) {
  return row && typeof row.id === 'string' && uuid.test(row.id) && Number.isSafeInteger(row.assigned) && row.assigned >= 0 &&
    Number.isSafeInteger(row.at) && row.at > 0 && row.at <= now + 60_000 &&
    Object.keys(row).every(k => ['id','assigned','at'].includes(k))
}

type PresenceBlob = { __typename:string; isTruncated:boolean; byteSize:number; text:string } | null
type NamedReport = {id:string; at:number; name:string}
function namedReports(blob:PresenceBlob, repositoryId:string, strict:boolean): NamedReport[] {
  if (blob===null) return []
  if (blob?.__typename!=='Blob' || blob.isTruncated!==false || !Number.isSafeInteger(blob.byteSize) ||
      blob.byteSize>16384 || typeof blob.text!=='string' || Buffer.byteLength(blob.text)>16384) throw new Error('Unreadable workstation names')
  const data=JSON.parse(blob.text)
  if (data?.repositoryId!==repositoryId) {
    if (strict) throw new Error('Workstation names belong to another repository')
    return []
  }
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

export type PresencePublication = { repository:string; allowPublic:boolean; checkCheckout:()=>Promise<void> }

export async function syncPresence(gh: GhRunner, repositoryId: string, own?: ReportedStation, expectedViewerId?:string,
  {requireCompleteRead = false,publication}: {requireCompleteRead?:boolean; publication?:PresencePublication} = {}) {
  const name=own?.name
  if (own) {
    const {name:reportedName,branches,branchesPartial,workingAgents,...anonymous}=own
    if (!validStation(anonymous,Date.now()) || (reportedName!==undefined && !workstationName(reportedName)) ||
        (branchesPartial!==undefined && (branchesPartial!==true || branches===undefined)) ||
        (workingAgents!==undefined && (!validBranches(branches) || !validWorkingAgents(workingAgents,branches))) ||
        (branches!==undefined && (!reportedName || !recentPresence(own.at) || !validBranches(branches))))
      throw new Error('Invalid workstation sample')
  }
  async function query(source: string, fields: Record<string,string>) {
    const result = JSON.parse(await gh(['api','--hostname','github.com','graphql','-f','query='+source,
      ...Object.entries(fields).flatMap(([k,v]) => ['-f', k+'='+v])]))
    if (result.errors || !result.data) throw new Error('Presence request failed')
    return result.data
  }
  async function lookup() {
    const {viewer,node} = await query('query($repo:ID!,$ref:String!){viewer{id} node(id:$repo){... on Repository{id nameWithOwner visibility isArchived viewerPermission defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){id target{oid}}}}}', {repo:repositoryId,ref:branch})
    if (node?.id!==repositoryId) throw new Error('Presence repository changed')
    if (expectedViewerId!==undefined && (!expectedViewerId || viewer?.id!==expectedViewerId)) throw new Error('Presence account changed')
    if (own && (node.isArchived!==false || !['PRIVATE','INTERNAL'].includes(node.visibility) &&
        !(node.visibility==='PUBLIC' && publication?.allowPublic))) throw new Error('Presence visibility changed')
    if (publication && node.nameWithOwner?.toLowerCase()!==publication.repository) throw new Error('Presence origin changed')
    if (own && !['ADMIN','MAINTAIN','WRITE'].includes(node.viewerPermission)) throw new Error('Presence write permission unavailable')
    if (!node.defaultBranchRef || 'refs/heads/'+node.defaultBranchRef.name === branch) throw new Error('Presence branch unavailable')
    return node
  }
  await publication?.checkCheckout()
  const node=await lookup()
  let ref = node.ref
  if (ref === null) {
    if (!own) return []
    try {
      const data = await query('mutation($repo:ID!,$ref:String!,$oid:GitObjectID!){createRef(input:{repositoryId:$repo,name:$ref,oid:$oid}){ref{id target{oid}}}}',
        {repo:repositoryId,ref:branch,oid:node.defaultBranchRef.target.oid})
      ref = data.createRef.ref
      if (!ref?.id) throw new Error('Presence branch creation unconfirmed')
    } catch (error) {
      ref=(await lookup()).ref
      if (!ref) throw error
    }
  }
  const fields = '{__typename ... on Blob{text isTruncated byteSize}}'
  async function snapshot(ref:{id:string;target:{oid:string}}, retry:boolean):Promise<ReportedStation[]> {
    if (!ref?.id || !/^[a-f0-9]{40}$/.test(ref.target?.oid)) throw new Error('Presence branch unreadable')
    const result = await query('query($repo:ID!,$expr:String!,$legacy:String!,$names:String!){node(id:$repo){... on Repository{object(expression:$expr)'+fields+' legacy:object(expression:$legacy)'+fields+' names:object(expression:$names)'+fields+'}}}',
      {repo:repositoryId,expr:ref.target.oid+':'+path,legacy:ref.target.oid+':'+legacyPath,names:ref.target.oid+':'+namePath})
    const older = samples(result.node.legacy,true)
    let rows = samples(result.node.object,false)
    let reports:NamedReport[]=[]
    try { reports=namedReports(result.node.names,repositoryId,requireCompleteRead) }
    catch (error) { if (name || requireCompleteRead) throw error } // Anonymous coordination survives an unreadable optional name file.
    if (requireCompleteRead && rows.some(row=>row.at>Date.now())) throw new Error('Peer heartbeat is ahead of the local clock')
    const details=new Map<string,Branch[]>()
    const workingCounts=new Map<string,number>()
    const incomplete=new Set<string>()
    const named=rows.filter(row=>recentPresence(row.at) && reports.some(r=>r.id===row.id && r.at===row.at))
    let ownDetailsRead=!named.some(row=>row.id===own?.id)
    if (named.length) {
      const paths=named.map((r,i)=>'b'+i+':object(expression:"'+ref.target.oid+':'+branchesPath(r.id)+'")'+fields)
      const blobs=await query('query($repo:ID!){node(id:$repo){... on Repository{'+paths.join(' ')+'}}}',{repo:repositoryId})
        .catch(error=>{ if (requireCompleteRead) throw error; return null })
      named.forEach((row,i)=>{
        const blob=blobs?.node?.['b'+i]
        if (row.id===own?.id && blob!==undefined) ownDetailsRead=true
        if (blob===null) return // This workstation has no branch-sharing file.
        if (!blob || blob.__typename!=='Blob' || blob.isTruncated!==false || !Number.isSafeInteger(blob.byteSize) ||
            blob.byteSize<0 || blob.byteSize>16384 || typeof blob.text!=='string' || Buffer.byteLength(blob.text)>16384) {
          if (requireCompleteRead) throw new Error('Presence branch reports unreadable')
          return
        }
        try {
          const data=JSON.parse(blob.text)
          if (requireCompleteRead && (data?.repositoryId!==repositoryId || data.id!==row.id ||
              !Number.isSafeInteger(data.at) || data.at>row.at)) throw new Error('Peer branch report identity changed')
          if (data?.repositoryId===repositoryId && data.id===row.id && data.at===row.at) {
            if (!validBranches(data.branches)) {
              if (requireCompleteRead) throw new Error('Invalid presence branches')
              return
            }
            const activity=data.activity
            const valid=validBranches(activity) && JSON.stringify(workingBranches(activity))===JSON.stringify(data.branches) &&
              activity.every(b=>!b.forecast || b.forecast.observedAt<=row.at)
            if (requireCompleteRead && activity!==undefined && !valid) throw new Error('Invalid presence activity')
            const observed:Branch[]=valid ? activity : data.branches
            if ((valid || activity===undefined) && Array.isArray(data.dispatchedTasks)) {
              for (const index of data.dispatchedTasks)
                if (Number.isInteger(index) && observed[index] && !observed[index].state) observed[index].dispatchedTask=true
            }
            // Legacy reports can also omit active branches below the display limit.
            if (requireCompleteRead && data.complete!==true) throw new Error('Peer branch inventory is incomplete')
            if (data.complete!==true && (data.complete!==undefined || observed.length>=maxPresenceBranches)) incomplete.add(row.id)
            details.set(row.id,observed)
            if ((activity===undefined || valid) && validWorkingAgents(data.workingAgents,observed))
              workingCounts.set(row.id,data.workingAgents)
          }
        } catch (error) { if (requireCompleteRead) throw error }
      })
    }
    function visible() {
      const stations = new Map(older.map(s => [s.id,s]))
      for (const row of rows) {
        if ((stations.get(row.id)?.at ?? 0) <= row.at) stations.set(row.id,row)
      }
      return currentNames([...stations.values()].map(row=>{
        const report=reports.find(r=>r.id===row.id && r.at===row.at)
        const branches=rows.includes(row) && details.get(row.id)
        return report ? {...row,name:report.name,...(branches ? {branches,...(incomplete.has(row.id) ? {branchesPartial:true as const} : {}),
          ...(workingCounts.has(row.id) ? {workingAgents:workingCounts.get(row.id)} : {})} : {})} : row
      }))
    }
    if (!own) return visible()
    const previous = rows.find(row=>row.id === own.id)
    // A newly consented sample, including a confirmed empty list, spends one early write.
    const enrich=previous && own.at>=previous.at && own.branches!==undefined && ownDetailsRead && !details.has(own.id)
    const old=details.get(own.id)
    const changed=previous && old && own.branches &&
      (incomplete.has(own.id)!==!!own.branchesPartial || workingCounts.get(own.id)!==own.workingAgents || JSON.stringify(old)!==JSON.stringify(own.branches))
    const dueChange=changed && own.at-previous.at>=60_000
    if (previous && own.at - previous.at < presenceInterval && !enrich && !dueChange) return visible()
    rows = rows.filter(row => row.id !== own.id && own.at - row.at < 7 * 86400_000)
    if (rows.length >= 32) throw new Error('Presence file full')
    rows.push({id:own.id,assigned:own.assigned,at:own.at})
    const variables:Record<string,string>={ref:ref.id,oid:ref.target.oid,path,content:Buffer.from(JSON.stringify(rows)).toString('base64')}
    if (name) {
      // A peer's accepted heartbeat can be slightly ahead of this writer's clock.
      // Keep its name binding until expiry so its branch report remains discoverable.
      reports=reports.filter(r=>r.id!==own.id && Date.now()-r.at<3*presenceInterval && rows.some(row=>row.id===r.id && row.at===r.at))
      reports.push({id:own.id,at:own.at,name})
      variables.namesPath=namePath
      variables.names=Buffer.from(JSON.stringify({repositoryId,reports})).toString('base64')
    }
    let extraVariables=name ? ',$names:Base64String!,$namesPath:String!' : ''
    let extraFile=name ? ',{path:$namesPath,contents:$names}' : ''
    details.delete(own.id)
    workingCounts.delete(own.id)
    if (own.branchesPartial) incomplete.add(own.id)
    else incomplete.delete(own.id)
    if (own.branches!==undefined) {
      details.set(own.id,own.branches)
      if (own.workingAgents!==undefined) workingCounts.set(own.id,own.workingAgents)
      variables.branchesPath=branchesPath(own.id)
      const legacy=workingBranches(own.branches)
      const extended=own.branches.some(b=>b.forecast || b.state || b.issue || b.unavailable)
      // Older readers strictly validate activity rows. Keep dispatch evidence alongside them.
      const dispatchedTasks=own.branches.flatMap((b,i)=>b.dispatchedTask ? [i] : [])
      variables.branches=Buffer.from(JSON.stringify({repositoryId,id:own.id,at:own.at,branches:legacy,complete:!own.branchesPartial,
        ...(own.workingAgents!==undefined ? {workingAgents:own.workingAgents} : {}),
        ...(dispatchedTasks.length ? {dispatchedTasks} : {}),
        ...(extended ? {activity:own.branches.map(({dispatchedTask,...branch})=>branch)} : {})})).toString('base64')
      extraVariables+=',$branches:Base64String!,$branchesPath:String!'
      extraFile+=',{path:$branchesPath,contents:$branches}'
    }
    try {
      if (publication) {
        await publication.checkCheckout()
        const fresh=await lookup()
        if (fresh.ref?.id!==ref.id) throw new Error('Presence ref changed')
      }
      const written = await query('mutation($ref:ID!,$oid:GitObjectID!,$content:Base64String!,$path:String!'+extraVariables+'){createCommitOnBranch(input:{branch:{id:$ref},expectedHeadOid:$oid,message:{headline:"Update workstation presence [skip ci]"},fileChanges:{additions:[{path:$path,contents:$content}'+extraFile+']}}){commit{oid}}}', variables)
      if (!written.createCommitOnBranch?.commit?.oid) throw new Error('Presence update unconfirmed')
    } catch (error) {
      // Only a changed head on this same ref warrants replay against a fresh snapshot.
      if (retry) {
        const latest=(await lookup()).ref
        if (latest?.id===ref.id && latest.target?.oid!==ref.target.oid) {
          return snapshot(latest,false)
        }
      }
      throw error
    }
    return visible()
  }
  return snapshot(ref,true)
}
