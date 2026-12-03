import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function orcaExecutable() {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND
  if (process.env.ORCA_DEV_REPO_ROOT) return 'orca-dev'
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const bundled = join(process.env.LOCALAPPDATA,'Programs','orca','resources','bin','orca.exe')
    if (existsSync(bundled)) return bundled
  }
  return process.platform === 'linux' ? 'orca-ide' : 'orca'
}
