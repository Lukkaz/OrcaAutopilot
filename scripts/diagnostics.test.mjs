import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { diagnose } from './diagnostics.mjs'

test('exports only approved fields even with private manifest data and validation errors', () => {
  const root = mkdtempSync(join(tmpdir(), 'private-project-name-'))
  try {
    writeFileSync(join(root, 'orca-plugin.json'), JSON.stringify({ version: '1.0.0+private-token', name: root }))
    const report = diagnose(root)
    assert.deepEqual(Object.keys(report).sort(), ['executables', 'packagedBuild', 'pluginVersion', 'schemaVersion', 'validation'])
    assert.deepEqual(Object.keys(report.executables).sort(), ['claude', 'codex', 'gh', 'git', 'node', 'orca'])
    assert.ok(Object.values(report.executables).every(value => typeof value === 'boolean'))
    assert.equal(report.pluginVersion, null)
    assert.equal(report.packagedBuild, 'unknown')
    assert.ok(['failed', 'unavailable'].includes(report.validation))
    assert.doesNotMatch(JSON.stringify(report), /private|token/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
