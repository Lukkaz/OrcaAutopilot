import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ciTemplate } from './ci-template.mjs'

test('root manifests select reviewed test commands without writing a workflow',t=>{
  const root=mkdtempSync(join(tmpdir(),'orca-ci-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,text)=>writeFileSync(join(root,name),text)
  assert.throws(()=>ciTemplate([]),/Usage/)
  assert.throws(()=>ciTemplate(['generate',root]),/No supported/)
  put('go.mod','module example')
  const go=ciTemplate(['generate',root])
  assert.match(go,/go test \.\/\.\.\./)
  assert.match(go,/persist-credentials: false/)
  assert.match(go,/merge_group:/)
  put('Cargo.toml','')
  put('Cargo.lock','')
  put('requirements-dev.txt','pytest==8.2.2')
  put('package.json','{"scripts":{"test":"vitest"}}')
  put('package-lock.json','{}')
  assert.throws(()=>ciTemplate(['generate',root]),/Multiple/)
  assert.match(ciTemplate(['generate',root,'rust']),/cargo test --locked/)
  assert.match(ciTemplate(['generate',root,'npm']),/npm ci/)
  assert.match(ciTemplate(['generate',root,'pytest']),/python -m pytest/)
  assert.ok(!readdirSync(root).includes('.github'))
})
