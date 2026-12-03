import { spawnSync } from 'node:child_process'

const executable = process.env.ORCA_CLI_COMMAND ||
  (process.env.ORCA_DEV_REPO_ROOT ? 'orca-dev' : process.platform === 'linux' ? 'orca-ide' : 'orca')
const result = spawnSync(executable, ['plugin', ...process.argv.slice(2)], { stdio: 'inherit', shell: false })
if (result.error) console.error('Unable to run the Orca CLI:', result.error.message)
process.exitCode = result.status ?? 1
