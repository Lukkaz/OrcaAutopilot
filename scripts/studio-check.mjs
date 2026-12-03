import { inspectStudio } from '../src/studio.ts'

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/studio-check.mjs OWNER/REPO')
  process.exitCode = 2
} else {
  try {
    const report = await inspectStudio(process.argv[2])
    console.log(JSON.stringify(report, null, 2))
    if (report.findings.some(f => f.status !== 'observed')) process.exitCode = 3
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
