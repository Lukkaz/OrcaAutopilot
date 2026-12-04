import { assert, test } from 'orca/testing'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { checkoutOrigin, observeOrigin } from './project-origin'
import { command, commandFailure, DesktopReadError } from './policy'
import { desktopExecutable } from './desktop-tools'

test('desktop discovery resolves Git and gh with an empty desktop PATH and skips relative entries',()=>{
  assert.equal(desktopExecutable('git','win32',{Path:'.;relative',ProgramFiles:'C:\\Program Files'},()=>true),
    'C:\\Program Files\\Git\\cmd\\git.exe')
  assert.equal(desktopExecutable('gh','win32',{Path:'',ProgramFiles:'C:\\Program Files'},()=>true),
    'C:\\Program Files\\GitHub CLI\\gh.exe')
  assert.equal(desktopExecutable('gh','darwin',{PATH:'relative'},()=>true),'/opt/homebrew/bin/gh')
  assert.equal(desktopExecutable('git','linux',{PATH:'/tools'},p=>p==='/tools/git'),'/tools/git')
  assert.equal(desktopExecutable('git','linux',{},()=>false),undefined)
})

test('a real fresh checkout resolves origin without network and distinguishes missing path, nested folder and removed origin',async()=>{
  const root=await mkdtemp(join(tmpdir(),'autopilot-setup-'))
  try {
    await command('git',['init','--quiet',root])
    await assert.rejects(checkoutOrigin(join(root,'gone')),/checkout path/)
    await assert.rejects(checkoutOrigin(root),/no origin/)
    await command('git',['-C',root,'remote','add','origin','https://github.com/Example/Repo.git'])
    assert.equal(await checkoutOrigin(root),'example/repo')
    const nested=join(root,'old-checkout')
    await mkdir(nested)
    await assert.rejects(checkoutOrigin(nested),/not a Git checkout/)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('a saved-origin read binds Orca ID, path, origin name and canonical GitHub identity',async()=>{
  const project={id:'selected',path:resolve('example')}
  const identity={remoteName:'origin',canonicalKey:'github.com/team/repo',remoteUrl:'git@github.com:team/repo.git'}
  const row={...project,kind:'git',gitRemoteIdentity:identity}
  const missing=async()=>{throw new DesktopReadError('checkout')}
  assert.deepEqual(await observeOrigin(project,missing,async id=>{assert.equal(id,project.id);return row}),
    {source:'registration',repository:'team/repo'})
  for (const candidate of [{...row,id:'same-name-sibling'},{...row,path:resolve('other')},{...row,kind:'folder'},
    {...row,gitRemoteIdentity:{...identity,remoteName:'upstream'}},{...row,gitRemoteIdentity:{...identity,canonicalKey:'github.com/team/other'}},
    {...row,gitRemoteIdentity:{...identity,remoteUrl:'https://SECRET@github.com/team/repo'}}]) {
    await assert.rejects(observeOrigin(project,missing,async()=>candidate),/checkout path/)
  }
  for (const reason of ['noOrigin','notGit'] as const) {
    let calls=0
    await assert.rejects(observeOrigin(project,async()=>{throw new DesktopReadError(reason)},async()=>{calls++;return row}))
    assert.equal(calls,0)
  }
})

test('checkout and account diagnostics redact repository data',()=>{
  assert.match(commandFailure('git',{stderr:'fatal: detected dubious ownership SECRET'}).message,/ownership/)
  assert.match(commandFailure('gh',{code:'ENOENT'}).message,/Install GitHub CLI/)
  const access=commandFailure('gh',{stderr:'Could not resolve to a Repository SECRET'}).message
  assert.match(access,/current account/)
  assert.ok(!access.includes('SECRET'))
})
