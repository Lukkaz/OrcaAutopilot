import { Buffer } from 'node:buffer'
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GhRunner } from './github'
import type { Station, StationBranch } from './protocol'
import {validTurnForecast} from './forecast-display'
import { displayBranch, workstationName } from './worker-observability'

export const presenceChangeInterval = 2 * 60_000
export const presenceInterval = 5 * 60_000
const presenceFreshFor = 30 * 60_000
const maxDetailsBytes = 16 * 1024
const maxSessionBytes = 160 * 1024
const branch = 'refs/heads/autopilot/presence'
const path = '.orca-autopilot-presence-v2.json'
const legacyPath = '.orca-autopilot-presence-v1.json'
const namePath = '.orca-autopilot-workstation-names-v1.json'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const opaqueAgentKey = /^[a-f0-9]{32}$/
type Branch = StationBranch
type ReportedStation = Station & {branches?:Branch[]}
export const maxPresenceBranches = 16
export const maxPresenceAgents = 160
export function validPresenceBranch(value:unknown): value is Branch {
  if (!value || typeof value!=='object') return false
  const {branch,provider,agentKey,forecast,state,issue,unavailable,dispatchedTask}=value as Branch
  return Object.keys(value).every(k=>['branch','provider','agentKey','forecast','issue','state','unavailable','dispatchedTask'].includes(k)) &&
    (agentKey===undefined || typeof agentKey==='string' && opaqueAgentKey.test(agentKey)) &&
    (dispatchedTask===undefined || dispatchedTask===true && !state) &&
    (unavailable===undefined || (!state && !forecast && (unavailable==='insufficient-history' || unavailable==='insufficient-tail'))) &&
    (state===undefined || state==='waiting' || state==='blocked') &&
    (issue===undefined || (Number.isSafeInteger(issue) && issue>0)) &&
    (state===undefined || issue!==undefined || agentKey!==undefined) &&
    (forecast===undefined || (!state && validTurnForecast(forecast))) &&
    typeof branch==='string' && displayBranch(branch).branch===branch &&
    !/(?:^|\/)\.|\.lock(?:\/|$)|\.$|^-|^@$|[\p{C}]/u.test(branch) &&
    workstationName(provider) && provider.length<=48
}
const branchPair=({branch,provider}:Branch)=>JSON.stringify([branch,provider])

function validBranches(value:unknown, legacy=false): value is Branch[] {
  if (!Array.isArray(value) || value.length>(legacy ? maxPresenceBranches : maxPresenceAgents) || !value.every(validPresenceBranch)) return false
  const keys=new Set<string>(), keyedPairs=new Set<string>(), unkeyedPairs=new Set<string>()
  for (const row of value) {
    const pair=branchPair(row)
    if (row.agentKey!==undefined) {
      if (legacy || keys.has(row.agentKey) || unkeyedPairs.has(pair)) return false
      keys.add(row.agentKey)
      keyedPairs.add(pair)
    } else {
      if (unkeyedPairs.has(pair) || keyedPairs.has(pair)) return false
      unkeyedPairs.add(pair)
    }
  }
  return keys.size>0 || value.length<=maxPresenceBranches
}

function workingBranches(rows:Branch[]) {
  return rows.filter(row=>!row.state).map(({branch,provider})=>({branch,provider}))
}

function validWorkingAgents(value:unknown,branches:Branch[]):value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=branches.filter(b=>!b.state).length
}

function branchSignature({branch,provider,agentKey,state,issue,forecast,unavailable,dispatchedTask}:Branch) {
  return JSON.stringify([branch,provider,agentKey,state,issue,unavailable,dispatchedTask,
    forecast && [forecast.observedAt,forecast.finishAt,forecast.percentRemaining,forecast.samples]])
}

function comparableBranches(rows:Branch[]|undefined) {
  return rows && JSON.stringify(rows.map(branchSignature).sort())
}

function legacyProjection(rows:Branch[], complete:boolean) {
  const byPair=new Map<string,Branch[]>()
  for (const row of rows) {
    const pair=branchPair(row)
    const group=byPair.get(pair)
    if (group) group.push(row)
    else byPair.set(pair,[row])
  }
  const projected:Branch[]=[]
  for (const group of byPair.values()) {
    if (projected.length===maxPresenceBranches) {
      complete=false
      break
    }
    const working=group.filter(row=>!row.state)
    const representative=working[0] ?? group.find(row=>row.issue!==undefined)
    if (!representative) {
      // Old readers require an issue for paused rows. Their cleanup must hold when one is omitted.
      complete=false
      continue
    }
    const {agentKey,...row}=representative
    if (working.length>1) {
      delete row.forecast
      delete row.unavailable
      if (working.some(agent=>agent.issue!==row.issue)) delete row.issue
      if (working.some(agent=>agent.dispatchedTask)) row.dispatchedTask=true
    }
    projected.push(row)
  }
  return {projected,complete}
}

function legacyDetails(projected:Branch[], complete:boolean) {
  const dispatchedTasks=projected.flatMap((row,i)=>row.dispatchedTask ? [i] : [])
  return {
    branches:workingBranches(projected),complete,
    ...(dispatchedTasks.length ? {dispatchedTasks} : {}),
    ...(projected.some(row=>row.forecast || row.state || row.issue || row.unavailable)
      ? {activity:projected.map(({dispatchedTask,...row})=>row)} : {})
  }
}

type DetailsIdentity = {repositoryId:string; id:string; at:number}

function encodeLegacy(identity:DetailsIdentity, branches:Branch[], complete:boolean, workingAgents:number|undefined, sessions:boolean) {
  const projection=legacyProjection(branches,complete)
  for (;;) {
    const report={...identity,...legacyDetails(projection.projected,projection.complete),
      ...(workingAgents!==undefined ? {workingAgents} : {}),...(sessions ? {sessions:true} : {})}
    const payload=JSON.stringify(report)
    if (Buffer.byteLength(payload)<=maxDetailsBytes) return {report,payload,branches:projection.projected}
    if (!projection.projected.length) throw new Error('Presence branch report exceeds its byte limit')
    projection.projected.pop()
    projection.complete=false
  }
}

function encodeDetails(repositoryId:string, own:ReportedStation & {branches:Branch[]}) {
  const {id,at,workingAgents}=own
  const identity={repositoryId,id,at}
  const branches=[...own.branches]
  let complete=!own.branchesPartial
  let sessions:string|undefined
  while (branches.some(row=>row.agentKey!==undefined)) {
    sessions=JSON.stringify({...identity,branches,complete})
    if (Buffer.byteLength(sessions)<=maxSessionBytes) break
    sessions=undefined
    branches.pop()
    complete=false
  }
  const legacy=encodeLegacy(identity,branches,complete,workingAgents,sessions!==undefined)
  return {legacy:legacy.payload,sessions,branches:sessions ? branches : legacy.branches,
    complete:sessions ? complete : legacy.report.complete}
}

// Separate files bound each writer's commit and keep legacy readers' two files unchanged in format.
const branchesPath=(id:string)=>'.orca-autopilot-branches-v1/'+id+'.json'
const sessionsPath=(id:string)=>'.orca-autopilot-agent-sessions-v1/'+id+'.json'

export function recentPresence(at:number, now=Date.now()) {
  return Number.isSafeInteger(at) && at>0 && at<=now && now-at<presenceFreshFor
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
function readableDetails(blob:PresenceBlob|undefined, limit:number):blob is NonNullable<PresenceBlob> {
  return blob?.__typename==='Blob' && blob.isTruncated===false && Number.isSafeInteger(blob.byteSize) &&
    blob.byteSize>=0 && blob.byteSize<=limit && typeof blob.text==='string' && Buffer.byteLength(blob.text)<=limit
}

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
type PresenceFileChange = {key:string; path:string; contents?:string}

export async function syncPresence(gh: GhRunner, repositoryId: string, own?: ReportedStation, expectedViewerId?:string,
  {requireCompleteRead = false,publication,withdrawInstallation}: {
    requireCompleteRead?:boolean; publication?:PresencePublication; withdrawInstallation?:string
  } = {}) {
  if (withdrawInstallation!==undefined && (typeof withdrawInstallation!=='string' || !uuid.test(withdrawInstallation) ||
      own || !publication || !expectedViewerId)) throw new Error('Invalid workstation withdrawal')
  const name=own?.name
  if (own) {
    const {name:reportedName,branches,branchesPartial,workingAgents,...anonymous}=own
    if (!validStation(anonymous,Date.now()) || (reportedName!==undefined && !workstationName(reportedName)) ||
        (branchesPartial!==undefined && (branchesPartial!==true || branches===undefined)) ||
        (workingAgents!==undefined && (!validBranches(branches) || !validWorkingAgents(workingAgents,branches))) ||
        (branches!==undefined && (!reportedName || !recentPresence(own.at) || !validBranches(branches) ||
          branches.some(row=>row.forecast && row.forecast.observedAt>own.at))))
      throw new Error('Invalid workstation sample')
  }
  const ownDetails=own?.branches!==undefined ? encodeDetails(repositoryId,{...own,branches:own.branches}) : undefined
  async function query(source: string, fields: Record<string,string>) {
    const args=['api','--hostname','github.com','graphql']
    const flags=['-f','query='+source,...Object.entries(fields).flatMap(([k,v])=>['-f',k+'='+v])]
    let response:string
    if (flags.reduce((total,flag)=>total+flag.length+3,0)<24_000) response=await gh([...args,...flags])
    else {
      // Windows limits command lines to 32,767 UTF-16 characters.
      const dir=await mkdtemp(join(tmpdir(),'orca-presence-'))
      const request=join(dir,'graphql.json')
      try {
        await writeFile(request,JSON.stringify({query:source,variables:fields}),{mode:0o600})
        response=await gh([...args,'--method','POST','--input',request])
      } finally {
        await rm(request,{force:true}).catch(()=>{})
        await rmdir(dir).catch(()=>{})
      }
    }
    const result = JSON.parse(response)
    if (result.errors || !result.data) throw new Error('Presence request failed')
    return result.data
  }
  async function lookup() {
    const {viewer,node} = await query('query($repo:ID!,$ref:String!){viewer{id} node(id:$repo){... on Repository{id nameWithOwner visibility isArchived viewerPermission defaultBranchRef{name target{oid}} ref(qualifiedName:$ref){id target{oid}}}}}', {repo:repositoryId,ref:branch})
    if (node?.id!==repositoryId) throw new Error('Presence repository changed')
    if (expectedViewerId!==undefined && (!expectedViewerId || viewer?.id!==expectedViewerId)) throw new Error('Presence account changed')
    if ((own || withdrawInstallation) && (node.isArchived!==false || !['PRIVATE','INTERNAL'].includes(node.visibility) &&
        !(node.visibility==='PUBLIC' && publication?.allowPublic))) throw new Error('Presence visibility changed')
    if (publication && node.nameWithOwner?.toLowerCase()!==publication.repository) throw new Error('Presence origin changed')
    if ((own || withdrawInstallation) && !['ADMIN','MAINTAIN','WRITE'].includes(node.viewerPermission)) throw new Error('Presence write permission unavailable')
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
    const ownPaths=withdrawInstallation ? [branchesPath(withdrawInstallation),sessionsPath(withdrawInstallation)] : []
    const ownBlobs=ownPaths.map((file,i)=>'b'+i+':object(expression:"'+ref.target.oid+':'+file+'")'+fields).join(' ')
    const result = await query('query($repo:ID!,$expr:String!,$legacy:String!,$names:String!){node(id:$repo){... on Repository{object(expression:$expr)'+fields+' legacy:object(expression:$legacy)'+fields+' names:object(expression:$names)'+fields+' '+ownBlobs+'}}}',
      {repo:repositoryId,expr:ref.target.oid+':'+path,legacy:ref.target.oid+':'+legacyPath,names:ref.target.oid+':'+namePath})
    const older = samples(result.node.legacy,true)
    let rows = samples(result.node.object,false)
    let reports:NamedReport[]=[]
    try { reports=namedReports(result.node.names,repositoryId,requireCompleteRead || !!withdrawInstallation) }
    catch (error) { if (name || requireCompleteRead || withdrawInstallation) throw error } // Anonymous coordination survives an unreadable optional name file.
    async function commit(files:PresenceFileChange[]) {
      const variables:Record<string,string>={ref:ref.id,oid:ref.target.oid}
      const declarations:string[]=[], additions:string[]=[], deletions:string[]=[]
      for (const {key,path,contents} of files) {
        const pathKey=key==='content' ? 'path' : key+'Path'
        variables[pathKey]=path
        declarations.push('$'+pathKey+':String!')
        if (contents===undefined) {
          deletions.push('{path:$'+pathKey+'}')
        } else {
          variables[key]=Buffer.from(contents).toString('base64')
          declarations.push('$'+key+':Base64String!')
          additions.push('{path:$'+pathKey+',contents:$'+key+'}')
        }
      }
      if (publication) {
        await publication.checkCheckout()
        const fresh=await lookup()
        if (fresh.ref?.id!==ref.id) throw new Error('Presence ref changed')
      }
      const changes=[additions.length && 'additions:['+additions.join(',')+']',
        deletions.length && 'deletions:['+deletions.join(',')+']'].filter(Boolean).join(',')
      try {
        const headline=withdrawInstallation ? 'Withdraw workstation presence' : 'Update workstation presence'
        const written=await query('mutation($ref:ID!,$oid:GitObjectID!,'+declarations.join(',')+'){createCommitOnBranch(input:{branch:{id:$ref},expectedHeadOid:$oid,message:{headline:"'+headline+' [skip ci]"},fileChanges:{'+changes+'}}){commit{oid}}}',variables)
        if (!written.createCommitOnBranch?.commit?.oid) throw new Error('Presence update unconfirmed')
      } catch (error) {
        // Only a changed head on this same ref warrants replay against a fresh snapshot.
        if (retry) {
          const latest=(await lookup()).ref
          if (latest?.id===ref.id && latest.target?.oid!==ref.target.oid) return snapshot(latest,false)
        }
        throw error
      }
    }
    if (withdrawInstallation) {
      const keep=(row:{id:string})=>row.id!==withdrawInstallation
      const files:PresenceFileChange[]=[]
      if (rows.some(row=>!keep(row))) files.push({key:'content',path,contents:JSON.stringify(rows.filter(keep))})
      if (older.some(row=>!keep(row))) {
        // The dashboard projection discards v1 capacity. Keep the original peer records on disk.
        const raw=JSON.parse(result.node.legacy.text)
        files.push({key:'legacy',path:legacyPath,contents:JSON.stringify(raw.filter(keep))})
      }
      if (reports.some(row=>!keep(row))) {
        const raw=JSON.parse(result.node.names.text)
        files.push({key:'names',path:namePath,contents:JSON.stringify({...raw,reports:raw.reports.filter(keep)})})
      }
      for (const [i,file] of ownPaths.entries()) {
        const blob=result.node['b'+i]
        if (blob===undefined) throw new Error('Incomplete withdrawal snapshot')
        if (!readableDetails(blob,i===0 ? maxDetailsBytes : maxSessionBytes)) continue
        let record
        try { record=JSON.parse(blob.text) } catch { continue }
        if (record?.id===withdrawInstallation && record.repositoryId===repositoryId)
          files.push({key:i===0 ? 'branches' : 'sessions',path:file})
      }
      if (files.length) await commit(files)
      // Withdrawal is a mutation receipt. The observer reads its own current team snapshot.
      return []
    }
    if (requireCompleteRead && rows.some(row=>row.at>Date.now())) throw new Error('Peer heartbeat is ahead of the local clock')
    const details=new Map<string,Branch[]>()
    const workingCounts=new Map<string,number>()
    const incomplete=new Set<string>()
    const sessionReports:{row:Station; legacy:ReturnType<typeof encodeLegacy>['report']}[]=[]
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
        if (!readableDetails(blob,maxDetailsBytes)) {
          if (requireCompleteRead) throw new Error('Presence branch reports unreadable')
          return
        }
        try {
          const data=JSON.parse(blob.text)
          if (requireCompleteRead && (data?.repositoryId!==repositoryId || data.id!==row.id ||
              !Number.isSafeInteger(data.at) || data.at>row.at)) throw new Error('Peer branch report identity changed')
          if (data?.repositoryId===repositoryId && data.id===row.id && data.at===row.at) {
            const basic:unknown=data.branches
            if (!validBranches(basic,true) || basic.some(branch=>Object.keys(branch).length!==2)) {
              if (requireCompleteRead) throw new Error('Invalid presence branches')
              return
            }
            const activity=data.activity
            const valid=validBranches(activity,true) && JSON.stringify(workingBranches(activity))===JSON.stringify(basic) &&
              activity.every(b=>!b.forecast || b.forecast.observedAt<=row.at)
            if (requireCompleteRead && activity!==undefined && !valid) throw new Error('Invalid presence activity')
            const observed=(valid ? activity : basic).map((row:Branch)=>({...row}))
            if ((valid || activity===undefined) && Array.isArray(data.dispatchedTasks)) {
              for (const index of data.dispatchedTasks)
                if (Number.isInteger(index) && observed[index] && !observed[index].state) observed[index].dispatchedTask=true
            }
            if (data.sessions===true && (activity===undefined || valid)) sessionReports.push({row,legacy:data})
            else if (requireCompleteRead && data.sessions!==undefined) throw new Error('Invalid presence session marker')
            else if (requireCompleteRead && data.complete!==true) throw new Error('Peer branch inventory is incomplete')
            // Older writers could omit active branches below the display limit.
            if (data.sessions!==undefined || activity!==undefined && !valid ||
                data.complete!==true && (data.complete!==undefined || observed.length>=maxPresenceBranches)) incomplete.add(row.id)
            details.set(row.id,observed)
            if ((activity===undefined || valid) && validWorkingAgents(data.workingAgents,observed))
              workingCounts.set(row.id,data.workingAgents)
          }
        } catch (error) { if (requireCompleteRead) throw error }
      })
    }
    for (let offset=0;offset<sessionReports.length;offset+=3) {
      // Stay within the GitHub runner's response buffer even with maximum-size inventories.
      const batch=sessionReports.slice(offset,offset+3)
      const paths=batch.map(({row},i)=>'b'+i+':object(expression:"'+ref.target.oid+':'+sessionsPath(row.id)+'")'+fields)
      const blobs=await query('query($repo:ID!){node(id:$repo){... on Repository{'+paths.join(' ')+'}}}',{repo:repositoryId})
        .catch(error=>{ if (requireCompleteRead) throw error; return null })
      batch.forEach(({row,legacy},i)=>{
        try {
          const blob=blobs?.node?.['b'+i]
          if (!readableDetails(blob,maxSessionBytes)) throw new Error('Presence session report unreadable')
          const data=JSON.parse(blob.text)
          const identity={repositoryId,id:row.id,at:row.at}
          if (data?.repositoryId!==repositoryId || data.id!==row.id || data.at!==row.at)
            throw new Error('Presence session report identity changed')
          const {branches,complete}=data
          if (Object.keys(data).length!==5 || typeof complete!=='boolean' || !validBranches(branches) ||
              !branches.some(row=>row.agentKey!==undefined) ||
              branches.some(branch=>branch.forecast && branch.forecast.observedAt>row.at) ||
              (legacy.workingAgents!==undefined && !validWorkingAgents(legacy.workingAgents,branches)))
            throw new Error('Invalid presence sessions')
          const {report}=encodeLegacy(identity,branches,complete,legacy.workingAgents,true)
          if (JSON.stringify(report.branches)!==JSON.stringify(legacy.branches) || report.complete!==legacy.complete ||
              JSON.stringify(report.activity?.map(branchSignature))!==JSON.stringify(legacy.activity?.map(branchSignature)) ||
              JSON.stringify(report.dispatchedTasks)!==JSON.stringify(legacy.dispatchedTasks))
            throw new Error('Presence sessions do not match the legacy branch report')
          if (requireCompleteRead && !complete) throw new Error('Peer session inventory is incomplete')
          if (complete) incomplete.delete(row.id)
          details.set(row.id,branches)
          if (legacy.workingAgents!==undefined) workingCounts.set(row.id,legacy.workingAgents)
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
    const old=details.get(own.id)
    if (previous) {
      const elapsed=own.at-previous.at
      const previousName=reports.find(report=>report.id===own.id && report.at===previous.at)?.name
      const changed=previous.assigned!==own.assigned || previousName!==name || ownDetailsRead && (
        incomplete.has(own.id)!==(ownDetails?.complete===false) || workingCounts.get(own.id)!==own.workingAgents ||
        comparableBranches(old)!==comparableBranches(ownDetails?.branches))
      if (elapsed<presenceInterval && (!changed || elapsed<presenceChangeInterval)) return visible()
    }
    rows = rows.filter(row => row.id !== own.id && own.at - row.at < 7 * 86400_000)
    if (rows.length >= 32) throw new Error('Presence file full')
    rows.push({id:own.id,assigned:own.assigned,at:own.at})
    const files:PresenceFileChange[]=[{key:'content',path,contents:JSON.stringify(rows)}]
    if (name) {
      // A peer's accepted heartbeat can be slightly ahead of this writer's clock.
      // Keep its name binding until expiry so its branch report remains discoverable.
      reports=reports.filter(r=>r.id!==own.id && Date.now()-r.at<presenceFreshFor && rows.some(row=>row.id===r.id && row.at===r.at))
      reports.push({id:own.id,at:own.at,name})
      files.push({key:'names',path:namePath,contents:JSON.stringify({repositoryId,reports})})
    }
    details.delete(own.id)
    workingCounts.delete(own.id)
    if (ownDetails?.complete===false) incomplete.add(own.id)
    else incomplete.delete(own.id)
    if (ownDetails) {
      details.set(own.id,ownDetails.branches)
      if (own.workingAgents!==undefined) workingCounts.set(own.id,own.workingAgents)
      files.push({key:'branches',path:branchesPath(own.id),contents:ownDetails.legacy})
      if (ownDetails.sessions) files.push({key:'sessions',path:sessionsPath(own.id),contents:ownDetails.sessions})
    }
    return (await commit(files)) ?? visible()
  }
  return snapshot(ref,true)
}
