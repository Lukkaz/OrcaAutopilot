import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim()
}

const commit = git('rev-parse', '--verify', 'HEAD^{commit}')
const manifest = JSON.parse(git('show', commit + ':orca-plugin.json'))
if (!/^[a-z0-9-]+$/.test(manifest.id) || !/^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(manifest.version)) {
  throw new Error('Expected a plugin ID and release version safe for an archive filename.')
}

const out = join(root, '.orca', 'releases')
mkdirSync(out, { recursive: true })
const temporary = mkdtempSync(join(out, 'build-'))
const name = `${manifest.id}-${manifest.version}-${commit.slice(0, 12)}.zip`
try {
  const archive = join(temporary, name)
  git('-c', 'core.autocrlf=false', '-c', 'core.attributesFile=', 'archive',
    '--format=zip', '-9', '--output', archive, commit)
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')
  renameSync(archive, join(out, name))
  console.log(`${join(out, name)}\nGit ${commit}\nSHA-256 ${digest}`)
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
