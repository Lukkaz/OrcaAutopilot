import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { orcaExecutable } from './local-orca'

export type NativeTaskTarget = {
  repository: string
  number: number
  kind: 'issue' | 'pr'
  title: string
  projectName: string
  state: 'open' | 'closed' | 'merged'
}

type App = {name: string; bundleId: string; pid: number}
type Window = {id: number; app: App; isMinimized: boolean; isOffscreen: boolean}
type Snapshot = {
  app: App
  window: {id: number}
  treeText: string
  treeDiff?: boolean
  elementCount: number
  disabledElementIndexes: number[]
  truncation: {truncated: boolean; maxDepthReached: boolean}
}
type Response = {ok: boolean; result: {windows?: Window[]; snapshot?: Snapshot
  action?: {path: string; delivery: string; targetWindowId: number}}}
type Element = {index: number; depth: number; label: string; disabled: boolean}
type Computer = (args: string[], value?: string) => Promise<Response>

const run = promisify(execFile)
const board = 'toggle button Workspace board, Secondary Actions: Toggle'
const footer = 'toggle button Show floating workspace, Secondary Actions: Toggle'
const github = 'radio group GitHub, Secondary Actions: SetValue'
const prs = 'radio button PRs, Secondary Actions: SetValue, Select'
const issues = 'radio button Issues, Secondary Actions: SetValue, Select'

function isOrca(app: App) {
  return app.name === 'Orca' && app.bundleId === 'Orca' && Number.isSafeInteger(app.pid) && app.pid > 0
}

// Windows 1.4.287 emits a complete numbered UIA tree for a fresh read or --full-tree
// click. Require every index before interpreting names from possibly user-authored content.
function taskArea(snapshot: Snapshot, window: Window) {
  if (!isOrca(snapshot.app) || snapshot.app.pid !== window.app.pid || snapshot.window.id !== window.id ||
    snapshot.treeDiff || snapshot.truncation.truncated !== false || snapshot.truncation.maxDepthReached !== false) return
  const [app, title, blank, ...lines] = snapshot.treeText.split(/\r?\n/)
  if (app !== 'App=Orca (pid ' + window.app.pid + ')' || title !== 'Window: "Orca", App: Orca.' ||
    blank !== '' || lines.length !== snapshot.elementCount || lines[0] !== '0 window Orca') return
  const elements: Element[] = []
  const disabled = new Set(snapshot.disabledElementIndexes)
  for (const [index, line] of lines.entries()) {
    const match = /^(\t*)(\d+) (.+)$/u.exec(line)
    if (!match || String(index) !== match[2]) return
    elements.push({index, depth: match[1].length, label: match[3], disabled: disabled.has(index)})
  }
  const roots = elements.filter(el => el.label === 'group root')
  const starts = elements.filter(el => el.label === board)
  const ends = elements.filter(el => el.label === footer)
  if (roots.length !== 1 || starts.length !== 1 || ends.length !== 1) return
  const [root] = roots, [start] = starts, [end] = ends
  if (root.index >= start.index || start.index >= end.index || start.depth !== root.depth + 1 ||
    end.depth !== start.depth || elements.slice(root.index + 1, end.index).some(el => el.depth <= root.depth)) return
  return elements.slice(start.index + 1, end.index)
}

function sequence(elements: Element[], index: number, labels: string[], depth: number) {
  return labels.every((label, offset) => {
    const el = elements[index + offset]
    return el?.depth === depth && el.label === label
  })
}

function detail(area: Element[]) {
  const back = area[0]
  if (!back || back.disabled) return
  const issue = back.label === 'button GitHub list'
  if (!issue && back.label !== 'button Pull requests') return
  const i = issue ? 2 : 1
  if (issue && !sequence(area, 1, ['text ·'], back.depth)) return
  const owner = /^text ([a-z0-9-]+)$/i.exec(area[i]?.label)?.[1]
  const repo = /^text ([a-z0-9_.-]+)$/i.exec(area[i+2]?.label)?.[1]
  const number = /^text ([1-9][0-9]*)$/.exec(area[i+5]?.label)?.[1]
  if (!owner || !repo || !number || !sequence(area, i, ['text ' + owner, 'text /', 'text ' + repo,
    'text ·', 'text #', 'text ' + number], back.depth)) return
  let j = i + 6
  const controls = issue ? ['button Refresh task', 'button Copy GitHub link', 'button Open on GitHub'] :
    [...(area[j]?.label === 'button Review on GitHub' ? ['button Review on GitHub'] : []),
      'button Start workspace from PR', 'button More actions, Secondary Actions: Expand']
  if (!sequence(area, j, controls, back.depth)) return
  j += controls.length
  const heading = area[j]
  if (heading?.depth !== back.depth || !heading.label.startsWith('heading ')) return
  const suffix = '#' + number
  if (issue && (!heading.label.endsWith(suffix) ||
    !['button Start workspace', 'button Open workspace', 'button Open workspace attached to issue'].some(
      label => sequence(area, j+1, [label], back.depth)))) return
  const stateIndex = j + (issue ? 2 : 1)
  const state = /^text (Open|Draft|Merged|Closed)$/.exec(area[stateIndex]?.label)?.[1]
  if (!state || area[stateIndex].depth !== back.depth ||
    (issue && !sequence(area, stateIndex+2, ['text opened this issue'], back.depth))) return
  return {back, kind: issue ? 'issue' : 'pr', repository: owner + '/' + repo, number: Number(number),
    title: heading.label.slice(8, issue ? -suffix.length : undefined), state: state === 'Draft' ? 'open' : state.toLowerCase()}
}

function matches(value: ReturnType<typeof detail>, target: NativeTaskTarget) {
  return !!value && value.kind === target.kind && value.repository.toLowerCase() === target.repository.toLowerCase() &&
    value.number === target.number && value.title === target.title && value.state === target.state
}

function list(area: Element[]) {
  const header = area[0]
  if (header?.label !== 'header' || !sequence(area, 1, ['button Close tasks', 'heading Tasks',
    'toggle button GitHub, Secondary Actions: Toggle'], header.depth + 1)) return
  const group = area.findIndex(el => el.label === github && el.depth === header.depth)
  if (group < 0 || !sequence(area, group+1, [prs, issues,
    'radio button Projects, Secondary Actions: SetValue, Select'], header.depth+1) ||
    area[group+4]?.depth !== header.depth ||
    !/^button Filters(?: \(\d+\))?, Secondary Actions: Expand$/.test(area[group+4].label)) return
  const search = area[group+5]
  const input = /^edit Search GitHub (PRs|issues)\.\.\.(?: (.*))?, Secondary Actions: SetValue$/.exec(search?.label)
  if (!input || search.depth !== header.depth) return
  const issue = input[1] === 'issues'
  const columns = ['text ID', 'text TITLE / CONTEXT', ...(issue ? ['text ASSIGNEES', 'text STATUS'] :
    ['text REVIEWERS', 'text CHECKS', 'text MERGE']), 'text UPDATED']
  const start = area.findIndex((_, i) => i > group+5 && sequence(area, i, columns, header.depth))
  const projects = area.slice(1, group).filter(el => el.depth === header.depth+1 && el.label.startsWith('combo box, Value: '))
  return {kind: issue ? 'issue' : 'pr', issues: area[group+2], prs: area[group+1], search, query: input[2] ?? '',
    projects: projects.length === 1 ? projects[0].label : undefined,
    rows: start < 0 ? [] : area.slice(start+columns.length).filter(el => el.depth === header.depth)}
}

function rowPrefix(target: NativeTaskTarget) {
  return (target.kind === 'issue' ? 'button Issue #' : 'button Pull request #') + target.number + ' '
}

function row(rows: Element[], target: NativeTaskTarget) {
  const issue = target.kind === 'issue'
  const prefix = rowPrefix(target)
  // Each outer row is a single accessible name. Reject collisions even between different projects.
  const candidates = rows.filter(el => el.label.startsWith(prefix))
  const candidate = candidates[0]
  if (candidates.length !== 1 || candidate.disabled) return
  const badges = issue ? [''] : target.state === 'merged' ? ['Merged '] : target.state === 'closed' ? ['Closed '] : ['', 'Draft ']
  if (!badges.some(badge => candidate.label.startsWith(prefix + target.title + ' ' + badge + target.projectName + ' '))) return
  if (issue ? !/ (?:Start workspace from issue|Open workspace(?: attached to issue)?) More actions$/.test(candidate.label) :
    !candidate.label.includes(' Edit reviewers: ')) return
  return candidate
}

// A private snapshot namespace pins each action to the window and index from its own preceding read.
export async function navigateNativeTask(target: NativeTaskTarget, computer: Computer): Promise<boolean> {
  try {
    if (!Number.isSafeInteger(target.number) || target.number < 1 || !/^[\w.-]+\/[\w.-]+$/.test(target.repository) ||
      ![target.title, target.projectName].every(s => typeof s === 'string' && s.trim() && !/[\u0000-\u001f\u007f]/.test(s)) ||
      !['pr', 'issue'].includes(target.kind) || !['open','closed','merged'].includes(target.state)) return false
    const session = randomUUID()
    const flags = ['--app', 'Orca', '--environment', 'local', '--json']
    const result = await computer(['list-windows', ...flags])
    const windows = result.result.windows
    if (!result.ok || windows?.length !== 1) return false
    const [window] = windows
    if (!isOrca(window.app) || !Number.isSafeInteger(window.id) || window.id < 1 ||
      window.isMinimized !== false || window.isOffscreen !== false) return false
    const scope = [...flags, '--session', session, '--window-id', String(window.id)]
    async function read(el?: Element, value?: string) {
      if (el?.disabled) return []
      const args = el ? [value === undefined ? 'click' : 'set-value', '--element-index', String(el.index), '--full-tree'] : ['get-app-state']
      if (value !== undefined) args.push('--value-stdin')
      const response = await computer([...args, ...scope, '--no-screenshot'], value)
      if (!response.ok || !response.result.snapshot) return []
      const action = response.result.action
      if (el && (action?.delivery !== 'background' || action.path !== 'accessibility' || action.targetWindowId !== window.id)) return []
      return taskArea(response.result.snapshot, window) ?? []
    }
    let area = await read()
    const current = detail(area)
    if (matches(current, target)) return true
    if (current) area = await read(current.back)
    let tasks = list(area)
    if (tasks && tasks.kind !== target.kind) tasks = list(await read(target.kind === 'pr' ? tasks.prs : tasks.issues))
    if (!tasks || tasks.kind !== target.kind) return false
    const original = tasks
    const query = 'is:' + target.kind + ' is:' + target.state + ' ' + target.number
    const ownsQuery = (next: ReturnType<typeof list>) => next && next.kind === original.kind &&
      next.projects === original.projects && next.query === query
    let changed = false, success = false
    try {
      if (!tasks.rows.some(el => el.label.startsWith(rowPrefix(target)))) {
        // Only edit a value that can be read back verbatim from this UIA text format.
        if (!tasks.projects || tasks.search.disabled || tasks.query === query || tasks.query.length > 150 ||
          !/^[a-zA-Z0-9 #:_./@-]*$/.test(tasks.query) || tasks.query.trim() !== tasks.query || tasks.query.includes('  ')) return false
        changed = true
        const applied = list(await read(tasks.search, query))
        if (!ownsQuery(applied)) return false
        await computer(['wait', '--text', rowPrefix(target), '--timeout', '3500', ...scope])
        tasks = list(await read())
        if (!ownsQuery(tasks) || !tasks) return false
      }
      const candidate = row(tasks.rows, target)
      if (!candidate) return false
      const opened = detail(await read(candidate))
      success = matches(opened, target)
      if (!success && opened) await read(opened.back)
      return success
    } finally {
      if (changed && !success) {
        const latest = list(await read())
        if (latest && ownsQuery(latest)) await read(latest.search, original.query)
      }
    }
  } catch { return false }
}

let navigating = false
export async function revealTaskDetail(target: NativeTaskTarget): Promise<boolean> {
  if (process.platform !== 'win32' || navigating) return false
  navigating = true
  try {
    const executable = orcaExecutable()
    const options = {encoding: 'utf8' as const, windowsHide: true, timeout: 8_000, maxBuffer: 2 * 1024 * 1024}
    if ((await run(executable, ['--version'], options)).stdout.trim() !== '1.4.287') return false
    return await navigateNativeTask(target, async (args, value) => {
      const operation = run(executable, ['computer', ...args], options)
      if (value !== undefined) {
        operation.child.stdin?.on('error', () => {}) // An early CLI exit rejects the operation below.
        operation.child.stdin?.end(value)
      }
      return JSON.parse((await operation).stdout)
    })
  } catch { return false }
  finally { navigating = false }
}
