import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validClaimPaths } from '../src/metadata.ts'

const branch = 'autopilot/coordination'
const sha = /^[0-9a-f]{40}$/
const tipQuery = 'query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){nameWithOwner viewerPermission defaultBranchRef{name} ref(qualifiedName:$ref){target{oid}}}}'
const fileQuery = 'query($owner:String!,$name:String!,$path:String!){repository(owner:$owner,name:$name){object(expression:$path){... on Blob{text byteSize isTruncated}}}}'
const releaseMutation = 'mutation($repo:String!,$branch:String!,$oid:GitObjectID!,$path:String!,$content:Base64String!,$message:String!){createCommitOnBranch(input:{branch:{repositoryNameWithOwner:$repo,branchName:$branch},expectedHeadOid:$oid,message:{headline:$message},fileChanges:{additions:[{path:$path,contents:$content}]}}){commit{oid}}}'
const usage = 'Inspect with inspect OWNER/REPO ISSUE. For release-idle or release-expired supply --head --generation --execution --heartbeat --expires and --confirm-fenced EXECUTION.'
const known = new Set(['repository','issue','installation','developer','execution','branch','claimedAt','heartbeatAt','expiresAt','generation','pr','state','maxConcurrency','allowedPaths'])
const positive = n => Number.isSafeInteger(n) && n>0
function gh(args) {
  try {
    return execFileSync('gh',args,{encoding:'utf8',windowsHide:true,timeout:30_000,maxBuffer:256*1024,
      stdio:['ignore','pipe','pipe'],env:{...process.env,GH_PROMPT_DISABLED:'1'}})
  } catch { throw new Error('GitHub operation unconfirmed. Inspect the claim before taking further action.') }
}
function data(raw) {
  const result=JSON.parse(raw)
  if (result.errors || !result.data) throw new Error('Incomplete GitHub response.')
  return result.data
}
export function claims(args,run=gh) {
  const [action,repo,number,...rest]=args
  if (!['inspect','release-idle','release-expired'].includes(action) ||
      !/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repo??'') || ['.','..'].includes(repo.split('/')[1]) ||
      !/^[1-9]\d*$/.test(number??'') || !positive(Number(number))) throw new Error(usage)
  const flags = ['head','generation','execution','heartbeat','expires','confirm-fenced']
  const {values,tokens} = parseArgs({args:rest,tokens:true,options:Object.fromEntries(flags.map(k=>[k,{type:'string'}]))})
  if ((action==='inspect' && rest.length) || (action!=='inspect' &&
      (tokens.filter(t=>t.kind==='option').length!==flags.length || flags.some(k=>!values[k])))) throw new Error(usage)
  const repository=repo.toLowerCase(), issue=Number(number), path='claims/'+issue+'.json'
  const [owner,name]=repository.split('/')
  function graph(query,fields,headers=false) {
    const cmd=['api','--hostname','github.com','graphql','-f','query='+query]
    for(const [key,value] of Object.entries(fields)) cmd.push('-f',key+'='+value)
    if(headers) cmd.push('--include')
    return run(cmd)
  }
  function inspect() {
    const target=data(graph(tipQuery,{owner,name,ref:'refs/heads/'+branch})).repository
    const head=target?.ref?.target?.oid
    if (target?.nameWithOwner?.toLowerCase()!==repository || !sha.test(head)) throw new Error('Coordination branch unavailable.')
    const raw=graph(fileQuery,{owner,name,path:head+':'+path},true)
    const separator=/\r?\n\r?\n/.exec(raw)
    if(!separator) throw new Error('Missing server timestamp.')
    const serverTime=Date.parse(/^Date:\s*(.+)$/im.exec(raw.slice(0,separator.index))?.[1]??'')
    const object=data(raw.slice(separator.index+separator[0].length)).repository?.object
    if(!positive(serverTime) || object===undefined) throw new Error('Incomplete ledger snapshot.')
    let claim=null
    if(object!==null) {
      if(object.isTruncated!==false || typeof object.text!=='string' || !positive(object.byteSize) ||
        object.byteSize>16384 || object.byteSize!==Buffer.byteLength(object.text)) throw new Error('Unreadable claim.')
      claim=JSON.parse(object.text)
      if(!claim || Object.keys(claim).some(k=>!known.has(k)) || claim.repository!==repository || claim.issue!==issue ||
          !['active','released'].includes(claim.state) || ![claim.claimedAt,claim.heartbeatAt,claim.expiresAt,claim.generation].every(positive) ||
          claim.claimedAt>claim.heartbeatAt || claim.heartbeatAt>=claim.expiresAt ||
          (claim.allowedPaths!==undefined && !validClaimPaths(claim.allowedPaths)) ||
          [claim.execution,claim.installation,claim.developer,claim.branch].some(v=>typeof v!=='string' || !v.length || v.length>1024) ||
          (claim.pr!==undefined && !positive(claim.pr)) || (claim.maxConcurrency!==undefined && (!positive(claim.maxConcurrency)||claim.maxConcurrency>30)))
        throw new Error('Unsupported or invalid claim record.')
    }
    return {repository,issue,head,serverTime,permission:target.viewerPermission,defaultBranch:target.defaultBranchRef?.name,claim}
  }
  const snapshot=inspect()
  if(action==='inspect') return snapshot
  const {claim,head,serverTime,permission}=snapshot
  if (!snapshot.defaultBranch || snapshot.defaultBranch===branch) throw new Error('A separate non-default coordination branch is required for release.')
  if (!['ADMIN','MAINTAIN','WRITE'].includes(permission) || claim?.state!=='active') throw new Error('An active claim and repository write permission are required.')
  if (head!==values.head || String(claim.generation)!==values.generation || claim.execution!==values.execution ||
      String(claim.heartbeatAt)!==values.heartbeat || String(claim.expiresAt)!==values.expires)
    throw new Error('Snapshot changed. Inspect again and verify the current execution is fenced.')
  if(values['confirm-fenced']!==claim.execution) throw new Error('Explicit confirmation of the stopped and fenced execution is required.')
  if(action==='release-expired' && serverTime<claim.expiresAt) throw new Error('Lease has not expired on GitHub.')
  const released={...claim,state:'released'}
  delete released.maxConcurrency
  try {
    const result=data(graph(releaseMutation,{repo:repository,branch,oid:head,path,
      content:Buffer.from(JSON.stringify(released)).toString('base64'),message:'Operator '+action+' for issue #'+issue+' generation '+claim.generation}))
    if (!sha.test(result.createCommitOnBranch?.commit?.oid)) throw new Error('Missing commit receipt.')
    return {repository,issue,head:result.createCommitOnBranch.commit.oid,claim:released}
  } catch {
    const refreshed=inspect()
    if (refreshed.claim?.state==='released' && refreshed.claim.execution===claim.execution && refreshed.claim.generation===claim.generation)
      return refreshed
    throw new Error('Release unconfirmed or the ledger moved. No retry was issued. Inspect before continuing.')
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(claims(process.argv.slice(2)),null,2)) }
  catch(error) { console.error(error.message); process.exitCode=1 }
}
