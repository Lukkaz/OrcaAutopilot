import { diagnose } from './diagnostics.mjs'

const args = process.argv.slice(2)
if (args.length > 1 || (args.length && args[0] !== '--json')) {
  console.error('Usage: node scripts/doctor.mjs [--json]')
  process.exitCode = 2
} else {
  const report = diagnose()
  if (args[0] === '--json') {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log('Workstream for Orca version', report.pluginVersion ?? 'unknown')
    for (const [name, present] of Object.entries(report.executables)) {
      console.log(name, present ? 'present' : 'missing')
    }
    console.log('Manifest validation', report.validation)
    console.log('Package for current commit', report.packagedBuild)
  }
}
