import { command, designationDigest, verifyDesignation } from './policy'
import type { GhRunner } from './github'

export interface DesignationPreview {
  repository:string
  issueNumber:number
  title:string
  body:string
  digest:string
  readyLabel:string
  maintainer:string
  alreadyDesignated:boolean
}
type Issue = {id:number;node_id:string;number:number;state:string;repository_url:string;pull_request?:unknown;
  title:string;body:string|null;labels:{name:string}[]}
type Event = {id?:number;event:string;created_at:string;updated_at?:string;label?:{name:string};user?:{login:string};body?:string}
const defaultRun:GhRunner=args=>command('gh',args)
const active=new Map<string,Promise<DesignationPreview>>()
const uncertain=new Set<string>()
const hidden=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
function adapter(repository:string,issueNumber:number,readyLabel:string,run:GhRunner) {
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repository) || ['.','..'].includes(repository.split('/')[1]) ||
      !Number.isSafeInteger(issueNumber) || issueNumber<=0 || typeof readyLabel!=='string' || !readyLabel || readyLabel!==readyLabel.trim() ||
      readyLabel.length>50 || /[\x00-\x1f\x7f]/.test(readyLabel)) throw new Error('Invalid designation target')
  repository=repository.toLowerCase()
  const root='repos/'+repository+'/', path='issues/'+issueNumber
  async function api<T>(endpoint:string,...options:string[]):Promise<T> {
    return JSON.parse(await run(['api','--hostname','github.com',endpoint,...options]))
  }
  async function snapshot() {
    const [issue,events,label,viewer]=await Promise.all([
      api<Issue>(root+path),api<Event[]>(root+path+'/timeline?per_page=100'),
      api<{name:string;node_id:string}>(root+'labels/'+encodeURIComponent(readyLabel)),api<{login:string}>('user')
    ])
    if(issue.repository_url?.toLowerCase()!=='https://api.github.com/repos/'+repository || issue.number!==issueNumber ||
      !Number.isSafeInteger(issue.id) || issue.id<=0 || !issue.node_id || issue.pull_request || issue.state!=='open' || !Array.isArray(issue.labels))
      throw new Error('Expected the selected open issue')
    if(typeof issue.title!=='string' || !issue.title.trim() || issue.title.length>256 || /[\r\n\t]/.test(issue.title) ||
      (issue.body!==null && typeof issue.body!=='string') || Buffer.byteLength(issue.body??'')>16*1024 ||
      hidden.test(issue.title) || hidden.test(issue.body??'')) throw new Error('Issue text exceeds the safe full-preview limits')
    if(label.name!==readyLabel || typeof label.node_id!=='string' || !label.node_id || !viewer.login) throw new Error('Existing ready label and GitHub identity required')
    if (!Array.isArray(events) || events.length>=100) throw new Error('Issue history exceeds verification limit')
    const permission=await api<{permission:string}>(root+'collaborators/'+encodeURIComponent(viewer.login)+'/permission')
    if(!['admin','maintain','write'].includes(permission.permission)) throw new Error('Current maintainer write permission required')
    const digest=designationDigest(repository,issue)
    const alreadyDesignated=issue.labels.some(l=>l.name===readyLabel)
    if(alreadyDesignated) await verifyDesignation(repository,issueNumber,{title:issue.title,body:issue.body??''},readyLabel,async<T>(_r:string,p:string)=>{
      if(p===path) return issue as T
      if(p===path+'/timeline?per_page=100') return events as T
      return api<T>(root+p)
    })
    const last=events.reduce((index,e,i)=>['labeled','unlabeled'].includes(e.event) && e.label?.name===readyLabel ? i:index,-1)
    const comment='Autopilot ready v1 '+digest
    const attested=events.slice(last+1).some(e=>e.event==='commented' && e.user?.login===viewer.login && e.body===comment &&
      typeof e.created_at==='string' && e.created_at===e.updated_at)
    const preview:DesignationPreview={repository,issueNumber,title:issue.title,body:issue.body??'',digest,readyLabel,maintainer:viewer.login,alreadyDesignated}
    return {preview,comment,attested,count:events.length,issueId:issue.node_id,labelId:label.node_id,cycle:last<0?'initial':String(events[last].id??events[last].created_at)}
  }
  return {snapshot,post:(comment:string)=>api(root+path+'/comments','-X','POST','-f','body='+comment),
    add:(issue:string,label:string)=>api('graphql','-f','query=mutation($i:ID!,$l:ID!){addLabelsToLabelable(input:{labelableId:$i,labelIds:[$l]}){labelable{... on Issue{id}}}}','-f','i='+issue,'-f','l='+label)}
}
/** Return complete plain text for the confirmation view. A preview performs only reads. */
export async function prepareDesignation(repository:string,issueNumber:number,readyLabel:string,run=defaultRun) {
  return (await adapter(repository,issueNumber,readyLabel,run).snapshot()).preview
}
/** Call only for an operator's explicit confirmation of the digest displayed by prepareDesignation. */
export async function designate(repository:string,issueNumber:number,readyLabel:string,expectedDigest:string,run=defaultRun):Promise<DesignationPreview> {
  if(!/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('Expected the full reviewed digest')
  const ops=adapter(repository,issueNumber,readyLabel,run)
  const key=JSON.stringify([repository.toLowerCase(),issueNumber,readyLabel,expectedDigest])
  const existing=active.get(key)
  if(existing) return existing
  async function apply() {
    const initial=await ops.snapshot()
    const validate=(s:typeof initial)=>{
      if(s.preview.digest!==expectedDigest || s.issueId!==initial.issueId || s.labelId!==initial.labelId ||
        s.preview.maintainer!==initial.preview.maintainer || (!s.preview.alreadyDesignated && s.cycle!==initial.cycle))
        throw new Error('Issue content, ready label, designation history or maintainer changed. Review a new preview.')
      return s
    }
    let current=validate(initial)
    if(current.preview.alreadyDesignated) return current.preview
    const reservation=JSON.stringify([key,current.preview.maintainer,current.cycle])
    if(current.count+(current.attested?1:2)>=100) throw new Error('Insufficient issue history capacity for a verified designation')
    if(!current.attested) {
      if(uncertain.has(reservation)) throw new Error('Prior comment delivery is unconfirmed. Reconcile the issue timeline before retrying.')
      uncertain.add(reservation)
      try { await ops.post(current.comment) } catch { /* Read back before considering the label. */ }
      current=validate(await ops.snapshot())
      if(current.preview.alreadyDesignated) { uncertain.delete(reservation); return current.preview }
      if(!current.attested) throw new Error('Attestation delivery unconfirmed. The ready label was withheld.')
    }
    uncertain.delete(reservation)
    // Resolve again before a label write. GitHub label IDs cannot implicitly create a deleted label.
    current=validate(await ops.snapshot())
    if(current.preview.alreadyDesignated) return current.preview
    if(!current.attested) throw new Error('Attestation no longer visible')
    try { await ops.add(current.issueId,current.labelId) } catch { /* A timeout may follow a successful label write. */ }
    const final=validate(await ops.snapshot())
    if(!final.preview.alreadyDesignated) throw new Error('Ready label delivery unconfirmed. Inspect again before retrying.')
    return final.preview
  }
  const result=apply()
  active.set(key,result)
  try { return await result } finally { active.delete(key) }
}
