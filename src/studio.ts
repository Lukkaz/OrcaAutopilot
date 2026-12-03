import { readAuthority } from './authority.ts'
import { readConfigRecord } from './config.ts'
import { githubRead } from './policy.ts'

type Finding = { label: string; status: 'observed' | 'missing' | 'unknown'; detail: string }
export type StudioReport = { repository: string; base: string; commit: string; viewer: string; findings: Finding[]; readyLabel: string; proposedConfig?: string }
type Rule = { type: string; parameters?: { required_approving_review_count?: number; required_status_checks?: { context: string }[] } }
type Protection = { required_pull_request_reviews?: { required_approving_review_count: number }; required_status_checks?: { contexts: string[] } }
const live = { authority: readAuthority, policy: readConfigRecord, read: githubRead }

async function optional<T>(request: Promise<T>) {
  try { return await request } catch { return undefined }
}

/** A read-only snapshot for a supervised rollout. Enforced settings and actual PR results are separate evidence. */
export async function inspectStudio(repository: string, expectedId?: string, deps = live): Promise<StudioReport> {
  if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(repository) || ['.','..'].includes(repository.split('/')[1]))
    throw new Error('Expected a GitHub.com owner and repository name.')
  repository = repository.toLowerCase()
  const pin = await deps.authority(repository)
  if (expectedId && pin.repositoryId !== expectedId) throw new Error('Selected repository identity changed.')
  const {exists, policy: config} = await deps.policy(repository, pin.sha)
  const target = 'branches/' + encodeURIComponent(pin.base)
  const read = <T>(path: string) => deps.read<T>(repository, path)
  const [branch, issueLabel, rules, classic, repo] = await Promise.all([
    read<{name:string; protected:boolean; commit:{sha:string}}>(target),
    optional(read<{name:string}>('labels/' + encodeURIComponent(config.readyLabel))),
    optional(read<Rule[]>('rules/branches/' + encodeURIComponent(pin.base))),
    optional(read<Protection>(target + '/protection')),
    read<{node_id:string; has_issues:boolean; default_branch:string; archived:boolean}>('')
  ])
  if (repo.node_id !== pin.repositoryId || repo.archived !== false || repo.default_branch !== pin.base ||
      branch.name !== pin.base || branch.commit?.sha !== pin.sha) throw new Error('Repository changed during inspection. Refresh the report.')

  const findings: Finding[] = []
  const add = (label:string, status:Finding['status'], detail:string) => findings.push({label,status,detail})
  const labels = repo.has_issues && !issueLabel ? await optional(read<{name:string}[]>('labels?per_page=100')) : undefined
  const foundLabel = issueLabel?.name === config.readyLabel || labels?.some(l => l.name === config.readyLabel)
  const absentLabel = Array.isArray(labels) && labels.length < 100 && !foundLabel
  add('Issue intake', !repo.has_issues || absentLabel ? 'missing' : foundLabel ? 'observed' : 'unknown',
    !repo.has_issues ? 'Issues are disabled.' : foundLabel ? 'The configured ready label exists.' :
      absentLabel ? 'Create the configured ready label in GitHub Labels.' : 'The configured ready label could not be verified. Check its name, existence and visibility.')
  add('Plugin CI policy', config.requiredChecks.length ? 'observed' : 'missing', config.requiredChecks.length ?
    config.requiredChecks.length + (config.requiredChecks.length === 1 ? ' check name configured' : ' check names configured') + ' on the default branch.' : 'Specify the real check names in .autopilot/config.json.')
  add('Branch protection', branch.protected === true ? 'observed' : branch.protected === false ? 'missing' : 'unknown',
    branch.protected === true ? 'GitHub reports the default branch as protected.' : 'Protection on the default branch was not confirmed.')
  const visibleRules = Array.isArray(rules) ? rules : []
  const approval = (classic?.required_pull_request_reviews?.required_approving_review_count ?? 0) >= 1 ||
    visibleRules.some(r => r.type === 'pull_request' && (r.parameters?.required_approving_review_count ?? 0) >= 1)
  const contexts = new Set([...(classic?.required_status_checks?.contexts ?? []),
    ...visibleRules.filter(r => r.type === 'required_status_checks').flatMap(r => r.parameters?.required_status_checks?.map(c => c.context) ?? [])])
  const checked = config.requiredChecks.length > 0 && config.requiredChecks.every(n => contexts.has(n))
  add('Required PR approval', branch.protected && approval ? 'observed' : branch.protected ? 'unknown' : 'missing',
    branch.protected && approval ? 'A visible branch rule requires at least one PR approval. Check bypass access with your administrator.' :
      'Could not confirm a required approval. Have the other developer review the pilot PR.')
  add('Required checks on GitHub', branch.protected && checked ? 'observed' : branch.protected ? 'unknown' : 'missing',
    branch.protected && checked ? 'All configured check names occur in the visible default-branch rules.' :
      'Compare configured check names with the PR jobs and effective default-branch rules.')
  // Propose a starter only for a verified absent file. The maintainer supplies the actual CI jobs.
  const starter = {schemaVersion:1, readyLabel:config.readyLabel, requiredChecks:[], maxConcurrency:1, agent:config.agent}
  return {repository,base:pin.base,commit:pin.sha,viewer:pin.viewer,findings,readyLabel:config.readyLabel,
    ...(!exists ? {proposedConfig:JSON.stringify(starter,null,2)} : {})}
}
