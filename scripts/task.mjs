import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const template = '## Outcome\n\n\n## Acceptance criteria\n\n- \n\n## Scope and constraints\n\n\n'
function gh(args) {
  try {
    return execFileSync('gh', args, {
      shell: false, windowsHide: true, timeout: 30_000, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' }
    }).trimEnd()
  } catch {
    throw new Error('GitHub CLI failed. Check authentication, repository access and the remote outcome before retrying.')
  }
}

export function task(args, run = gh) {
  const [action, repository, ...values] = args
  if (action === 'template' && args.length === 1) return template
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(repository ?? '') || ['.', '..'].includes(repository.split('/')[1])) {
    throw new Error('Specify a GitHub.com repository as owner/name.')
  }
  const api = (path, ...options) => run(['api', '--hostname', 'github.com', path, ...options])
  const base = 'repos/' + repository
  const [first, second, third] = values
  if (action === 'create' && values.length === 2 && first.trim() && !/[\r\n\x00]/.test(first) && second && second !== '-') {
    return run(['issue', 'create', '--repo', 'github.com/' + repository, '--title=' + first, '--body-file', resolve(second)])
  }
  if (!['inspect', 'ready'].includes(action) || !/^[1-9]\d*$/.test(first ?? '') || !Number.isSafeInteger(Number(first)) ||
      (action === 'inspect' ? values.length !== 1 : values.length < 2 || values.length > 3)) {
    throw new Error('Expected template, create OWNER/REPO TITLE BODY_FILE, inspect OWNER/REPO NUMBER or ready OWNER/REPO NUMBER DIGEST [LABEL].')
  }
  const endpoint = base + '/issues/' + first
  function snapshot() {
    const issue = JSON.parse(api(endpoint))
    if (issue.state !== 'open' || issue.pull_request || issue.number !== Number(first) || !Number.isSafeInteger(issue.id) ||
        typeof issue.title !== 'string' || (issue.body !== null && typeof issue.body !== 'string') ||
        !Array.isArray(issue.labels)) throw new Error('Expected the selected open issue.')
    const revision = createHash('sha256').update(JSON.stringify([
      repository.toLowerCase(), issue.number, issue.id, issue.title, issue.body ?? ''
    ])).digest('hex')
    return { issue, revision }
  }
  if (action === 'inspect') {
    const { issue, revision } = snapshot()
    return JSON.stringify({ repository, number: issue.number, title: issue.title, body: issue.body, revision }, null, 2)
  }
  const label = third ?? 'ai:ready'
  if (!/^[0-9a-f]{64}$/.test(second) || !label.trim() || label.trim() !== label || label.length > 50 ||
      /[\x00-\x1f\x7f]/.test(label)) throw new Error('Invalid revision digest or label.')
  const actor = JSON.parse(api('user')).login
  if (typeof actor !== 'string' || !actor.length) throw new Error('Authenticated GitHub identity required.')
  const permission = JSON.parse(api(base + '/collaborators/' + encodeURIComponent(actor) + '/permission')).permission
  if (!['admin', 'maintain', 'write'].includes(permission)) throw new Error('Repository write permission required.')
  if (JSON.parse(api(base + '/labels/' + encodeURIComponent(label))).name !== label) throw new Error('Expected an existing matching ready label.')
  function reviewed(requireAbsent) {
    const { issue, revision } = snapshot()
    if (revision !== second) throw new Error('Issue content changed. Review the new revision before designating it.')
    if (requireAbsent && issue.labels.some(entry => entry.name === label)) throw new Error('Remove the existing ready designation before renewing it.')
    return issue
  }
  reviewed(true)
  api(endpoint + '/comments', '-X', 'POST', '-f', 'body=Autopilot ready v1 ' + second)
  reviewed(true)
  api(endpoint + '/labels', '-X', 'POST', '-f', 'labels[]=' + label)
  if (!reviewed(false).labels.some(entry => entry.name === label)) throw new Error('Ready designation could not be confirmed.')
  return 'Designated reviewed issue revision ' + second
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(task(process.argv.slice(2)))
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid GitHub response.' : error.message)
    process.exitCode = 1
  }
}
