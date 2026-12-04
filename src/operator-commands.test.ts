import { assert, mountWorker, test } from 'orca/testing'
import type { OperatorConfirmation, OperatorIntent, TaskRepository } from './protocol'
import { registerOperatorCommands } from './operator-commands'

const repository = {projectId:'project',fullName:'studio/art',nodeId:'R_one'}
const panel = {panel:'autopilot'}
const selection = {binding:'current-view',repository}

async function fixture() {
  const confirmed:OperatorConfirmation[] = []
  let revealed = 0
  let target:TaskRepository|null = repository
  let beforeCheck: (()=>Promise<void>)|undefined
  const worker = await mountWorker({default(orca) {
    registerOperatorCommands(orca,{
      async check(_kind,repo) {
        await beforeCheck?.()
        if (repo.projectId!==target?.projectId || repo.nodeId!==target.nodeId || repo.fullName!==target.fullName) throw new Error('Changed project')
      },
      async confirm(input,guard) {
        await guard()
        confirmed.push(input)
        throw new Error('Reached confirmed operation')
      }
    },async ()=>{ revealed++ })
  }})
  async function open(kind:OperatorIntent['kind']) {
    const count = worker.posts.length
    const command = worker.command('operator.'+kind)
    for (let i=0; i<20 && worker.posts.length===count; i++) await new Promise(resolve=>setTimeout(resolve,1))
    const post = worker.posts[count]
    assert.equal(post.event,'operator.open')
    assert.ok(post.panel)
    const intent = post.payload as OperatorIntent
    assert.deepEqual(intent.repository,repository)
    assert.equal(intent.kind,kind)
    return {intent,command}
  }
  return {worker,open,confirmed,revealed:()=>revealed,changeTarget:(next:TaskRepository|null)=>{target=next},
    onCheck:(effect:()=>Promise<void>)=>{beforeCheck=effect}}
}

test('every native operator command opens just its form on the bound panel and performs no mutation',async ()=>{
  const {worker,open,confirmed,revealed} = await fixture()
  try {
    await assert.rejects(worker.command('operator.start'),/select one visible/i)
    assert.equal(revealed(),1)
    await assert.rejects(worker.request('operator.selection',selection,{panel:'different'}),/select one visible/i)
    await worker.request('operator.selection',selection,panel)
    for (const kind of ['createIssue','designate','readiness','mode','start','pause','sync','finishOnboarding','presence'] as const) {
      const {intent,command} = await open(kind)
      assert.equal(await worker.request('operator.accept',intent,{panel:'another'}),false)
      assert.equal(await worker.request('operator.accept',{...intent,binding:'earlier'},panel),false)
      assert.equal(await worker.request('operator.accept',intent,panel),true)
      assert.equal(await worker.request('operator.accept',intent,panel),true)
      assert.match(String(await command),/studio\/art/)
    }
    assert.equal(confirmed.length,0)
    assert.equal(revealed(),10)
  } finally {await worker.deactivate()}
})

test('confirmation requires the accepted kind, repo, caller, token and existing panel selection and can be used once',async ()=>{
  const {worker,open,confirmed} = await fixture()
  try {
    await worker.request('operator.selection',selection,panel)
    const {intent,command} = await open('presence')
    const input = {intent,enabled:true,shareName:'Studio West'}
    await assert.rejects(worker.request('operator.confirm',input,panel),/Reopen/)
    await worker.request('operator.accept',intent,panel)
    await command
    await assert.rejects(worker.request('operator.confirm',input,{panel:'another'}),/Reopen/)
    for (const patch of [{kind:'start' as const},{token:'copied'},{repository:{...repository,nodeId:'R_two'}}]) {
      await assert.rejects(worker.request('operator.confirm',{...input,intent:{...intent,...patch}},panel),/Reopen/)
    }
    await assert.rejects(worker.request('operator.confirm',input,panel),/Reached confirmed operation/)
    await assert.rejects(worker.request('operator.confirm',input,panel),/Reopen/)
    assert.deepEqual(confirmed,[input])
  } finally {await worker.deactivate()}
})

test('switch, restore, or invalidation during submission fences even a return to the same repository',async ()=>{
  const {worker,open,confirmed,onCheck,changeTarget} = await fixture()
  try {
    await worker.request('operator.selection',selection,panel)
    const first = await open('start')
    await worker.request('operator.selection',{binding:'restored',repository:null},panel)
    assert.equal(await worker.request('operator.accept',first.intent,panel),false)
    await assert.rejects(first.command,/select one visible/i)
    await worker.request('operator.selection',selection,panel)
    const {intent,command} = await open('start')
    await worker.request('operator.accept',intent,panel)
    await command
    onCheck(async ()=>{
      await worker.request('operator.selection',{binding:'restored',repository:null},panel)
      await worker.request('operator.selection',{binding:'new-view',repository},panel)
    })
    await assert.rejects(worker.request('operator.confirm',{intent},panel),/select one visible/i)
    onCheck(async ()=>{})
    changeTarget(null)
    await assert.rejects(worker.command('operator.start'),/Changed project/)
    assert.equal(confirmed.length,0)
  } finally {await worker.deactivate()}
})

test('a closed panel cannot leave a usable start confirmation or redirect the command to another caller',async ()=>{
  const {worker,open,confirmed} = await fixture()
  try {
    await worker.request('operator.selection',selection,panel)
    const {intent,command} = await open('start')
    await assert.rejects(command,/select one visible/i)
    assert.equal(await worker.request('operator.accept',intent,panel),false)
    await assert.rejects(worker.request('operator.confirm',{intent},panel),/Reopen/)
    assert.ok(worker.posts.filter(p=>p.event==='operator.open').every(p=>p.panel===worker.posts[0].panel))
    assert.deepEqual(confirmed,[])
  } finally {await worker.deactivate()}
})
