import {readFileSync} from 'node:fs'
import {assert,test} from 'orca/testing'

test('Workstream updates the existing Autopilot contribution and permission set in place',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  const {panels,commands,statusBarItems}=manifest.contributes
  assert.equal(manifest.id,'autopilot')
  assert.equal(manifest.name,'Orca Workstream')
  assert.equal(manifest.main,'src/worker.ts')
  assert.deepEqual(panels.map((p:{id:string;entry:string;title:string})=>[p.id,p.entry,p.title]),
    [['autopilot','src/panel.tsx','Orca Workstream']])
  assert.deepEqual(statusBarItems.map((s:{id:string;text:string})=>[s.id,s.text]),[['scheduler','Orca Workstream']])
  assert.deepEqual(commands.map((c:{id:string})=>c.id).sort(),
    ['createIssue','designate','readiness','mode','sync','start','pause','finishOnboarding','presence'].map(id=>'operator.'+id).sort())
  assert.ok(commands.every((c:{title:string})=>c.title.startsWith('Orca Workstream: ')))
  assert.deepEqual(manifest.capabilities.map((c:{kind:string})=>c.kind).sort(),
    ['storage:own','workspace:read','workspace:create','agent:read','agent:launch','terminal:send','workspace:write'].sort())
})
