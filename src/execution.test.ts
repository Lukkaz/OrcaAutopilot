import { test, assert } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createExecution } from './execution'
import type { PipelineTask } from './pipeline'

test('local Git and Orca adapter accepts a completed reviewer receipt only for a clean exact checkout', async () => {
  const path = await mkdtemp(join(tmpdir(), 'autopilot-review-'))
  const git = (...args: string[]) => execFileSync('git', args, {cwd:path, encoding:'utf8', windowsHide:true}).trim()
  try {
    git('init', '-q', '-b', 'autopilot-1-local-test')
    git('-c','user.email=test@example.test','-c','user.name=Test','-c','commit.gpgSign=false',
        'commit','-q','--allow-empty','-m','Initial')
    const head = git('rev-parse','HEAD')
    const branch = git('branch','--show-current')
    const task: PipelineTask = {number:1, title:'Example', dependsOn:[], phase:'review', attempts:0, activity:[],
      workspace:'w', branch, head, author:'writer', terminals:['writer'], pr:2}
    const orca = {host:{async call(method: string) {
      if (method === 'workspace.list') return {workspaces:[{id:'w',kind:'worktree',hostId:'local',branch,path}]}
      if (method === 'agent.launch') return {terminalId:'reader'}
      if (method === 'agents.list') return {agents:[{terminalId:'reader',state:'done'}]}
      throw new Error('Unexpected host call ' + method)
    }}} as unknown as OrcaWorkerApi
    const execution = createExecution(orca)
    const config = {id:'local-test', repository:'owner/repo', base:'main', projectId:'p', agent:'codex', maxRemediations:1}
    task.reviewer = await execution.launch(config, task, 'review')
    task.terminals.push(task.reviewer)
    const file = git('rev-parse','--path-format=absolute','--git-path','autopilot-review-1.json')
    await writeFile(file, JSON.stringify({approved:true,head,detail:'Read diff and tests'}))
    assert.equal((await execution.poll(task,'reviewer')).head,head)
    await writeFile(join(path,'untracked'),'uncommitted')
    await assert.rejects(() => execution.poll(task,'reviewer'), /uncommitted changes/)
  } finally {
    await rm(path,{recursive:true,force:true})
  }
})
