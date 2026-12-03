import { spawnSync } from 'node:child_process'
import { orcaExecutable } from '../src/local-orca.ts'
const result = spawnSync(orcaExecutable(), ['plugin', ...process.argv.slice(2)], { stdio: 'inherit', shell: false })
if (result.error) console.error('Unable to run the Orca CLI:', result.error.message)
process.exitCode = result.status ?? 1
