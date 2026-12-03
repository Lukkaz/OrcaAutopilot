import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { createHash } from 'node:crypto'
import { verifyDesignation } from './policy'

const time = '2026-12-03T00:00:00Z'
const issue = { id: 100, number: 2, state: 'open', title: 'Greeting', body: 'Add greeting.txt', updated_at: time, labels: [{ name: 'ai:ready' }] }
const digest = createHash('sha256').update(JSON.stringify(['team/repo', 2, 100, issue.title, issue.body])).digest('hex')
const comment = { event: 'commented', created_at: time, updated_at: time, user: { login: 'owner' }, body: 'Autopilot ready v1 ' + digest }
const label = { event: 'labeled', created_at: time, actor: { login: 'owner' }, label: { name: 'ai:ready' } }
function verify(events: unknown[], permission = 'write', updatedAt = time) {
  const read = async <T>(_repo: string, path: string): Promise<T> => {
    if (path === 'issues/2') return {...issue,updated_at:updatedAt} as T
    if (path === 'issues/2/timeline?per_page=100') return events as T
    if (path === 'collaborators/owner/permission') return { permission } as T
    throw new Error('Unexpected call')
  }
  return verifyDesignation('Team/Repo', 2, issue, 'ai:ready', read)
}
test('accepts an unedited current digest from the labeling writer', () => verify([comment, label]))
test('workflow label metadata updates preserve the current content attestation',()=>verify(
  [comment,label,{...label,label:{name:'ai:working'}}],'write','2026-12-04T00:00:00Z'))
test('rejects stale, edited, foreign, revoked and out-of-order attestations', async () => {
  for (const events of [[label], [{ ...comment, body: comment.body + 'x' }, label],
    [{ ...comment, user: { login: 'reader' } }, label], [label, comment],
    [{ ...comment, updated_at: '2026-12-03T00:00:01Z' }, label],
    [comment, { ...label, event: 'unlabeled' }, label]]) {
    await assert.rejects(verify(events), /digest comment/)
  }
  await assert.rejects(verify([comment, label], 'read'), /write permission/)
})
