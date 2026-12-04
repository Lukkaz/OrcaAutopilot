import type { Claim, GhRunner } from './github'
import { issueBranch, type PipelineConfig } from './pipeline'
import { githubRead } from './policy'

const refQuery = 'query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} ref(qualifiedName:$ref){target{oid}}}}'
type Ref = { data: { repository: { defaultBranchRef: {name:string}; ref: {target:{oid:string}} | null } }; errors?: unknown }

/** Establish a branch at the verified base before asking whether this exact ref is protected. */
export async function checkPublication(
  claim: Claim, base: string, previous: string | undefined, head: string,
  verify: () => Promise<unknown>, run: GhRunner, naming?:Pick<PipelineConfig,'id'|'branchPrefix'> & {title:string},
  recordCreation?:()=>Promise<void>
) {
  const sha = /^[0-9a-f]{40}$/
  const legacy = /^autopilot-[0-9]+-[a-f0-9-]+$/.test(claim.branch)
  if (!sha.test(base) || !sha.test(head) || (previous !== undefined && !sha.test(previous)) ||
      (!legacy && naming?.branchPrefix !== 'story/') || (naming && (claim.execution !== naming.id + '-' + claim.issue ||
        claim.branch !== issueBranch(naming,{number:claim.issue,title:naming.title})))) throw new Error('Invalid publication target')
  const [owner,name] = claim.repository.split('/')
  const ref = 'refs/heads/' + claim.branch
  const api = ['api','--hostname','github.com']
  const repo = 'repos/' + claim.repository
  const lookup = JSON.parse(await run([...api,'graphql','-f','query=' + refQuery,
    '-f','owner=' + owner,'-f','name=' + name,'-f','ref=' + ref])) as Ref
  const remote = lookup.data?.repository
  if (lookup.errors || !remote?.defaultBranchRef?.name || remote.defaultBranchRef.name === claim.branch ||
      !Object.hasOwn(remote,'ref')) throw new Error('Cannot verify a non-default publication target')
  if (remote.ref === null) {
    if (previous) throw new Error('Previously published branch was removed')
    await verify()
    // A lost response is reconciled by the authenticated read below.
    let created = false
    try {
      const receipt=JSON.parse(await run([...api,repo + '/git/refs','-X','POST','-f','ref=' + ref,'-f','sha=' + base]))
      created=receipt.ref===ref && receipt.object?.type==='commit' && receipt.object.sha===base &&
        receipt.url?.toLowerCase()==='https://api.github.com/repos/'+claim.repository.toLowerCase()+'/git/'+ref.toLowerCase()
    } catch {}
    if (created) await recordCreation?.()
  }
  const branch = JSON.parse(await run([...api,repo + '/branches/' + encodeURIComponent(claim.branch)]))
  if (branch.name !== claim.branch || branch.protected !== false ||
      ![previous ?? base,head].includes(branch.commit?.sha)) {
    throw new Error('Target branch is protected, changed, or cannot be verified')
  }
  await verify()
}

export async function readPublishedHead(claim:Claim, expected:string | undefined, read = githubRead) {
  const remote = await read<{ref:string;object:{type:string;sha:string}}>(claim.repository,
    'git/ref/heads/' + claim.branch.split('/').map(encodeURIComponent).join('/'))
  if (remote?.ref !== 'refs/heads/' + claim.branch || remote.object?.type !== 'commit' ||
      !/^[a-f0-9]{40}$/.test(remote.object.sha) || remote.object.sha !== expected)
    throw new Error('Published branch differs from the authored commit')
  return remote.object.sha
}
