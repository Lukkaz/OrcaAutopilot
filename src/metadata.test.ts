import { test } from 'orca/testing'
import assert from 'node:assert/strict'
import { metadata, provider, taskOrder } from './metadata'
import { parseConfig } from './config'

test('role policy bounds issue preferences and priority ties use issue number', () => {
  const config = parseConfig({roleAgents:{review:'claude',remediation:'codex'},providerCaps:{codex:1}})
  const issue = metadata('Priority: urgent\nRisk: high\nAgent preference: claude\nAllowed paths: scripts, tests/one.ts')
  assert.deepEqual(issue.allowedPaths,['scripts','tests/one.ts'])
  assert.equal(issue.risk,'high')
  assert.equal(provider(config,issue,'implementation'),'claude')
  assert.equal(provider(parseConfig({}),issue,'implementation'),'codex')
  assert.equal(provider(config,{agentPreference:'codex'},'review'),'claude')
  assert.equal(provider(config,issue,'remediation'),'codex')
  assert.deepEqual([{number:2},{number:7,...issue},{number:3,...issue}].sort(taskOrder).map(t=>t.number),[3,7,2])
})

test('rejects unsafe or ambiguous scoping and unsupported provider settings', () => {
  for (const line of ['Allowed paths: ../outside','Allowed paths: src/**','Allowed paths: src,',
    'Risk: high\nRisk: low','Agent preference: shell','Priority: 1']) assert.throws(()=>metadata(line))
  for (const policy of [{roleAgents:{review:'shell'}},{roleAgents:{unknown:'codex'}},
    {providerCaps:{codex:0}},{providerCaps:{claude:31}},{providerCaps:{unknown:3}}]) assert.throws(()=>parseConfig(policy))
})
