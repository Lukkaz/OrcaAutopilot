import {readFileSync} from 'node:fs'
import {assert,test} from 'orca/testing'

test('Workstream updates the existing Autopilot contribution and permission set in place',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  const {panels,commands,statusBarItems}=manifest.contributes
  assert.equal(manifest.id,'autopilot')
  assert.equal(manifest.name,'Workstream for Orca')
  assert.equal(manifest.main,'src/worker.ts')
  assert.deepEqual(panels.map((p:{id:string;entry:string;title:string})=>[p.id,p.entry,p.title]),
    [['autopilot','src/panel.tsx','Workstream for Orca']])
  assert.deepEqual(statusBarItems.map((s:{id:string;text:string})=>[s.id,s.text]),[['scheduler','Workstream for Orca']])
  assert.deepEqual(commands.map((c:{id:string})=>c.id).sort(),
    ['createIssue','designate','readiness','mode','sync','start','pause','finishOnboarding','presence'].map(id=>'operator.'+id).sort())
  assert.ok(commands.every((c:{title:string})=>c.title.startsWith('Workstream for Orca: ')))
  assert.deepEqual(manifest.capabilities.map((c:{kind:string})=>c.kind).sort(),
    ['storage:own','workspace:read','workspace:create','agent:read','agent:launch','terminal:send','workspace:write'].sort())
})

test('community releases avoid official Orca name and ID prefixes',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  const name=manifest.name.normalize('NFKC').trim()
  assert.ok(!/^orca(?:$|[^\p{L}\p{N}])/iu.test(name),'Use a name such as Workstream for Orca')
  assert.ok(!/^orca-/i.test(manifest.id),'Keep the existing community plugin ID')
})
