import { execFile } from 'node:child_process'
import { isAbsolute, normalize } from 'node:path'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'
import { command, DesktopReadError } from './policy'

type LocalProject = {id:string; path:string}
export type ObservedOrigin = {repository:string; source:'checkout'|'registration'}

export function githubOrigin(raw:string):string {
  const match=/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)\/?$/i.exec(raw.trim())
  const repo=match?.[2].replace(/\.git$/i,'')
  if (!match || !repo || repo==='.' || repo==='..' || repo.length>100) throw new Error('Origin must identify a GitHub.com repository via HTTPS or SSH.')
  return (match[1]+'/'+repo).toLowerCase()
}

export async function checkoutOrigin(path:string) {
  if (!isAbsolute(path)) throw new DesktopReadError('checkout')
  return githubOrigin(await command('git',['-C',path,'remote','get-url','origin']))
}

async function orcaRegistration(id:string) {
  const {stdout}=await promisify(execFile)(orcaExecutable(),['repo','show','--repo','id:'+id,'--environment','local','--json'],
    {windowsHide:true,timeout:8_000,maxBuffer:512*1024})
  const reply=JSON.parse(stdout)
  return reply.ok===true ? reply.result?.repo : undefined
}

// A registration is a hint for GitHub reads only. Automation always calls checkoutOrigin.
export async function observeOrigin(project:LocalProject, readCheckout=checkoutOrigin, registration=orcaRegistration):Promise<ObservedOrigin> {
  try {
    return {repository:await readCheckout(project.path),source:'checkout'}
  } catch (error) {
    if (!(error instanceof DesktopReadError) || !['checkout','missingGit','ownership'].includes(error.reason)) throw error
    const row=await registration(project.id).catch(()=>undefined)
    const remote=row?.gitRemoteIdentity
    if (row?.id!==project.id || row.kind!=='git' || typeof row.path!=='string' || !isAbsolute(project.path) ||
        normalize(row.path)!==normalize(project.path) || remote?.remoteName!=='origin' || typeof remote.remoteUrl!=='string') throw error
    let repository:string
    try { repository=githubOrigin(remote.remoteUrl) } catch { throw error }
    if (typeof remote.canonicalKey!=='string' || remote.canonicalKey.toLowerCase()!=='github.com/'+repository) throw error
    return {repository,source:'registration'}
  }
}
