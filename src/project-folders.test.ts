import { assert, test } from 'orca/testing'
import { mkdir, mkdtemp, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearTimeout, setTimeout } from 'node:timers'
import { addPickerFolders } from './project-folders'

type Registration = Parameters<typeof addPickerFolders>[0][number]

function registration(id:string, path:string, local=false, name='Atlas'):Registration {
  return {path, host:local ? 'local' : 'ssh:host', onThisMachine:local,
    project:{id, name, kind:'git', local, hidden:false, workspaces:null, working:null, waiting:null, partial:false}}
}

test('remote paths with two leading slashes preserve POSIX case and literal backslashes', async()=>{
  const rows=['//Team/share/atlas','//team/share/atlas','//team/share/a\\b','//team/share/a/b'].map(
    (path,i)=>registration(String(i),path))
  await addPickerFolders(rows)
  assert.deepEqual(rows.map(r=>r.project.pickerAliasOf),Array(4).fill(undefined))
})

test('drive and share roots distinguish checkouts with identical trailing directories', async()=>{
  const rows=['C:/work/atlas','D:/work/atlas','\\\\studio\\orchard\\work\\atlas','\\\\studio\\garden\\work\\atlas'].map(
    (path,i)=>registration(String(i),path))
  await addPickerFolders(rows)
  const labels=rows.map(r=>r.project.folderLabel)
  assert.equal(new Set(labels).size,4,JSON.stringify(labels))
  assert.ok(labels.every(label=>label && !label.includes('studio') && !label.includes('work')))
})

test('paired folder hints omit the UNC authority and share even when they alone distinguish rows', async()=>{
  const paths=['//private-one/secret-share/atlas','//private-two/secret-share/atlas',
    '\\\\private-three\\secret-share\\atlas','\\\\private-four\\secret-share']
  const rows=paths.map((path,i)=>registration(String(i),path))
  for (const row of rows) row.project.sharedServer='Studio'
  await addPickerFolders(rows)
  assert.deepEqual(rows.map(row=>row.project.folderLabel), ['atlas','atlas','atlas',undefined])
})

test('different registration names still identify a local directory and its link', async()=>{
  const root=await mkdtemp(join(tmpdir(),'orca-picker-identity-'))
  try {
    const original=join(root,'original'), link=join(root,'link'), other=join(root,'checkout')
    await mkdir(original)
    await mkdir(other)
    await symlink(original,link,process.platform==='win32' ? 'junction' : 'dir')
    const rows=[registration('a',original,true,'Atlas'),registration('b',link,true,'Studio'),registration('c',other,true,'Mirror')]
    await addPickerFolders(rows)
    assert.deepEqual(rows.map(r=>r.project.pickerAliasOf),[undefined,'a',undefined])
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('case spellings follow the identity of the actual local filesystem', async()=>{
  const root=await mkdtemp(join(tmpdir(),'orca-picker-case-'))
  try {
    const original=join(root,'Atlas'), alternate=join(root,'atlas')
    await mkdir(original)
    const sameDirectory=await stat(alternate).then(()=>true,()=>false)
    if (!sameDirectory) await mkdir(alternate)
    const rows=[registration('a',original,true),registration('b',alternate,true)]
    await addPickerFolders(rows)
    assert.equal(rows[1].project.pickerAliasOf,sameDirectory ? 'a' : undefined)
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('an unresponsive mount costs one bounded wait and no further outstanding probes', async()=>{
  const rows=Array.from({length:8},(_,i)=>registration(String(i),join(tmpdir(),'mount-'+i),true))
  const releases:(()=>void)[]=[]
  const stuck=(path:string)=>new Promise<string>(resolve=>releases.push(()=>resolve(path)))
  const refresh=async()=>{
    await addPickerFolders(rows,stuck)
    await addPickerFolders(rows,stuck)
  }
  let stopWatchdog=()=>{}
  try {
    await Promise.race([refresh(), new Promise<never>((_,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Picker is waiting for the filesystem')),2000)
      stopWatchdog=()=>clearTimeout(timer)
    })])
    assert.equal(releases.length,2)
    assert.ok(rows.every(r=>!r.project.pickerAliasOf && r.project.folderLabel))
  } finally { stopWatchdog(); for (const release of releases) release() }
})

test('paths differing only in parent case retain the distinguishing parent', async()=>{
  const rows=['/private/Team/atlas','/private/team/atlas'].map((path,i)=>registration(String(i),path))
  await addPickerFolders(rows)
  assert.deepEqual(rows.map(r=>r.project.folderLabel),['Team/atlas','team/atlas'])
})
