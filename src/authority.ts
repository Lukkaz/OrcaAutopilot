import { isDeepStrictEqual } from 'node:util'
import { command } from './policy.ts'
import { readConfig, type TeamConfig } from './config.ts'

export interface Authority {
  repositoryId: string
  viewerId: string
  viewer: string
  base: string
  sha: string
}
export interface AuthorityPin {
  repositoryId?: string
  viewerId?: string
  viewer: string
  base: string
  sha: string
  policy: TeamConfig
  verifiedPolicySha?: string
}
const query = 'query($owner:String!,$name:String!){viewer{id login} repository(owner:$owner,name:$name){id nameWithOwner isArchived viewerPermission defaultBranchRef{name target{oid}}}}'
export async function readAuthority(repository: string, run = command): Promise<Authority> {
  const [owner,name] = repository.split('/')
  const response = JSON.parse(await run('gh',['api','--hostname','github.com','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name]))
  const repo = response.data?.repository, viewer = response.data?.viewer, branch = repo?.defaultBranchRef
  if (response.errors || repo?.nameWithOwner?.toLowerCase() !== repository.toLowerCase() || repo.isArchived !== false ||
      !['ADMIN','MAINTAIN','WRITE'].includes(repo.viewerPermission) || !branch?.name ||
      !/^[0-9a-f]{40}$/.test(branch.target?.oid) || !repo.id || !viewer?.id || !viewer.login) {
    throw new Error('Cannot establish writable repository, viewer and default branch')
  }
  return {repositoryId:repo.id,viewerId:viewer.id,viewer:viewer.login,base:branch.name,sha:branch.target.oid}
}

export async function validateAuthority(repository: string, pin: AuthorityPin, live: Authority,
  reconcileLegacy: () => Promise<boolean>, load = readConfig, mergedCleanup = false): Promise<AuthorityPin> {
  if (pin.base !== live.base || pin.viewer !== live.viewer ||
      (pin.repositoryId !== undefined && pin.repositoryId !== live.repositoryId) ||
      (pin.viewerId !== undefined && pin.viewerId !== live.viewerId)) throw new Error('Repository or viewer identity changed. Pause for reconciliation.')
  if ((!pin.repositoryId || !pin.viewerId) && !await reconcileLegacy()) throw new Error('Existing run identity is unconfirmed. Pause for claim reconciliation.')
  const policy = {...pin.policy} as TeamConfig & {maxConcurrency?:unknown;providerCaps?:unknown}
  delete policy.maxConcurrency
  delete policy.providerCaps
  policy.requireDisjointPaths ??= false // Runs pinned before this option existed.
  if (!mergedCleanup && live.sha !== (pin.verifiedPolicySha ?? pin.sha) && !isDeepStrictEqual(await load(repository,live.sha),policy)) {
    throw new Error('Trusted default-branch policy changed. Pause for reconciliation.')
  }
  return {...pin,policy,repositoryId:live.repositoryId,viewerId:live.viewerId,
    verifiedPolicySha:mergedCleanup ? pin.verifiedPolicySha ?? pin.sha : live.sha}
}
