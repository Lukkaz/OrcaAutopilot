import { spawnSync } from 'node:child_process'
import { accessSync, constants, lstatSync, readFileSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { orcaExecutable } from '../src/local-orca.ts'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const windows = process.platform === 'win32'

function executable(name) {
  if (name === 'node') return process.execPath
  if (name === 'orca') name = orcaExecutable()
  if (isAbsolute(name)) {
    try { return statSync(name).isFile() ? name : undefined } catch { return undefined }
  }
  const extensions = windows ? ['.exe', '.cmd', '.bat', '.com'] : ['']
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue
    for (const extension of extensions) {
      const candidate = join(directory, name + extension)
      try {
        accessSync(candidate, windows ? constants.F_OK : constants.X_OK)
        if (lstatSync(candidate).isDirectory()) continue
        return candidate
      } catch {
        continue
      }
    }
  }
  return undefined
}

function run(program, args, root, capture = false) {
  return spawnSync(program, args, {
    cwd: root, windowsHide: true, shell: false, timeout: 10_000,
    stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'],
    encoding: 'utf8', maxBuffer: 4096
  })
}

export function diagnose(root = pluginRoot) {
  const programs = Object.fromEntries(['node', 'git', 'gh', 'orca', 'codex', 'claude'].map(name => [name, executable(name)]))
  let pluginVersion = null
  try {
    const { version } = JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8'))
    // Numeric release versions only. Arbitrary metadata could contain identifiers.
    if (typeof version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) pluginVersion = version
  } catch {
    // Keep filesystem and JSON diagnostics out of the report.
  }
  let validation = 'unavailable'
  if (programs.orca) {
    const result = run(programs.orca, ['plugin', 'validate', '.'], root)
    if (result.status !== null) validation = result.status === 0 ? 'passed' : 'failed'
  }
  let packagedBuild = 'unknown'
  if (pluginVersion && programs.git) {
    const result = run(programs.git, ['rev-parse', '--verify', 'HEAD^{commit}'], root, true)
    const commit = result.stdout?.trim()
    if (result.status === 0 && /^[a-f0-9]{40,64}$/.test(commit)) {
      const file = join(root, '.orca', 'releases', `autopilot-${pluginVersion}-${commit.slice(0, 12)}.zip`)
      try {
        const stat = lstatSync(file)
        packagedBuild = stat.isFile() && stat.size > 0 ? 'present' : 'invalid'
      } catch (error) {
        if (error.code === 'ENOENT') packagedBuild = 'missing'
      }
    }
  }
  return {
    schemaVersion: 1, pluginVersion,
    executables: Object.fromEntries(Object.entries(programs).map(([name, path]) => [name, Boolean(path)])),
    validation, packagedBuild
  }
}
