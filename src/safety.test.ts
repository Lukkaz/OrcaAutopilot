import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { engineFor } from './engine'

test('emergency stop closes owned live terminals across author and reviewer workspaces', async () => {
  const closed: string[] = []
  const run = {
    config: { id: 'run', repository: 'team/repo', projectId: 'p' },
    status: 'running', tasks: [{
      number: 2, phase: 'reviewing', workspace: 'author-w', author: 'author-t', reviewer: 'review-t',
      reviewWorkspaces: [{ workspace: 'review-w', terminal: 'review-t', head: 'a'.repeat(40), branch: 'review' }],
      terminals: ['author-t', 'review-t'], activity: []
    }]
  }
  const orca = {
    storage: { get: async () => run, set: async () => {} },
    host: { call: async (method: string, args: { workspaceId?: string; terminalId?: string }) => {
      if (method === 'agents.list') {
        const id = args.workspaceId === 'author-w' ? 'author-t' : 'review-t'
        return { agents: [{ terminalId: id, state: 'working' }, { terminalId: 'unrelated', state: 'working' }], truncated: false }
      }
      if (method === 'terminal.close' && args.terminalId) { closed.push(args.terminalId); return {} }
      throw new Error('Unexpected host call ' + method)
    } }
  } as unknown as OrcaWorkerApi
  await engineFor(orca, 'p', 'team/repo').stop()
  assert.deepEqual(closed.sort(), ['author-t', 'review-t'])
  assert.equal(run.status, 'paused')
})
