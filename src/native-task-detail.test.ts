import assert from 'node:assert/strict'
import { test } from 'orca/testing'
import { navigateNativeTask, type NativeTaskTarget } from './native-task-detail'

const issue: NativeTaskTarget = {kind:'issue', number:18, repository:'team/repo', title:'A specific title', projectName:'Desk', state:'open'}
const merged: NativeTaskTarget = {...issue, kind:'pr', state:'merged'}
const app = {name:'Orca', bundleId:'Orca', pid:71}
const window = {app, id:29, isMinimized:false, isOffscreen:false}
const issueRow = 'button Issue #18 A specific title Desk author Open now Open workspace attached to issue More actions'
const mergedRow = 'button Pull request #18 A specific title Merged Desk author Edit reviewers: No reviewers Merged now'

function listPage(kind: 'issue' | 'pr', rows: string[], query = 'is:' + kind + ' is:open') {
  return ['header', '\tbutton Close tasks', '\theading Tasks', '\ttoggle button GitHub, Secondary Actions: Toggle',
    '\tcombo box, Value: Desk, Secondary Actions: SetValue, Expand', 'radio group GitHub, Secondary Actions: SetValue',
    '\tradio button PRs, Secondary Actions: SetValue, Select', '\tradio button Issues, Secondary Actions: SetValue, Select',
    '\tradio button Projects, Secondary Actions: SetValue, Select', 'button Filters (1), Secondary Actions: Expand',
    'edit Search GitHub ' + (kind === 'issue' ? 'issues' : 'PRs') + '... ' + query + ', Secondary Actions: SetValue',
    'text ID', 'text TITLE / CONTEXT', ...(kind === 'issue' ? ['text ASSIGNEES','text STATUS'] : ['text REVIEWERS','text CHECKS','text MERGE']),
    'text UPDATED', ...rows]
}

function detailPage(target: NativeTaskTarget) {
  const issue = target.kind === 'issue'
  const [owner, repo] = target.repository.split('/')
  return [...(issue ? ['button GitHub list','text ·'] : ['button Pull requests']), 'text ' + owner, 'text /', 'text ' + repo,
    'text ·', 'text #', 'text ' + target.number, ...(issue ? ['button Refresh task','button Copy GitHub link','button Open on GitHub',
      'heading ' + target.title + '#' + target.number, 'button Start workspace'] : ['button Start workspace from PR',
      'button More actions, Secondary Actions: Expand', 'heading ' + target.title]),
    'text ' + target.state[0].toUpperCase() + target.state.slice(1), 'text author', ...(issue ? ['text opened this issue'] : [])]
}

function snapshot(page: string[]) {
  const labels = ['window Orca', '\tgroup root', '\t\ttoggle button Workspace board, Secondary Actions: Toggle',
    ...page.map(label => '\t\t' + label), '\t\ttoggle button Show floating workspace, Secondary Actions: Toggle']
  const tree = labels.map((line,i) => line.replace(/^(\t*)/, '$1' + i + ' '))
  return {app, window:{id:window.id}, elementCount:tree.length, disabledElementIndexes:[] as number[],
    truncation:{truncated:false,maxDepthReached:false}, treeText:['App=Orca (pid 71)','Window: "Orca", App: Orca.','',...tree].join('\n')}
}

type Frame = ReturnType<typeof snapshot>
function desktop(pages: Frame[], windows = [window]) {
  const actions: string[] = [], argsLog: string[][] = []
  let last: Frame
  async function computer(args: string[], value?: string) {
    argsLog.push(args)
    if (args[0] === 'list-windows') return {ok:true,result:{windows}}
    if (args[0] === 'wait') return {ok:true,result:{}}
    if (args[0] !== 'get-app-state') {
      const index = Number(args[args.indexOf('--element-index')+1])
      const label = last.treeText.split('\n')[3+index].trimStart().slice(String(index).length+1)
      actions.push(args[0] + ' ' + label + (value === undefined ? '' : ' = ' + value))
    }
    last = pages.shift()!
    assert.ok(last, 'Unexpected extra action or read')
    return {ok:true,result:{snapshot:last,action:{path:'accessibility',delivery:'background',targetWindowId:window.id}}}
  }
  return {actions,computer,argsLog}
}

test('the exact outer issue row opens and verifies its canonical detail without invoking nested actions', async () => {
  const view = desktop([snapshot(listPage('issue',[issueRow,'\tbutton Start workspace from issue','\tbutton More actions'])),snapshot(detailPage(issue))])
  assert.equal(await navigateNativeTask(issue,view.computer),true)
  assert.deepEqual(view.actions,['click ' + issueRow])
  for (const args of view.argsLog) {
    assert.equal(args[args.indexOf('--app')+1],'Orca')
    assert.equal(args[args.indexOf('--environment')+1],'local')
    if (args[0] !== 'list-windows') {
      assert.ok(args.includes('--no-screenshot'))
      assert.equal(args[args.indexOf('--window-id')+1],'29')
    }
    assert.ok(!args.includes('--restore-window'))
    assert.ok(!args.includes(issue.title))
  }
})

test('wrong kind, repository, title, number or state on the resulting detail never succeeds', async () => {
  for (const patch of [{kind:'pr' as const},{repository:'another/repo'},{title:issue.title+' extra'},{number:180},{state:'closed' as const}]) {
    const wrong = {...issue,...patch}
    const page = snapshot(listPage('issue',[issueRow]))
    const view = desktop([page,snapshot(detailPage(wrong)),page])
    assert.equal(await navigateNativeTask(issue,view.computer),false)
    assert.deepEqual(view.actions,['click '+issueRow,'click '+(wrong.kind === 'issue' ? 'button GitHub list' : 'button Pull requests')])
  }
})

test('ambiguous, partial and off-scope trees refuse clicks', async () => {
  const valid = snapshot(listPage('issue',[issueRow]))
  const rowIndex = Number(valid.treeText.split('\n').find(line=>line.includes(issueRow))!.trim().split(' ')[0])
  for (const page of [snapshot(listPage('issue',[issueRow,issueRow.replace('Desk','Other')])),
    snapshot(listPage('issue',[issueRow.replace('Desk','Desktop')])), snapshot(listPage('issue',[issueRow.replace('title Desk','title extended Desk')])),
    {...valid,disabledElementIndexes:[rowIndex]}, {...valid,treeDiff:true}, {...valid,elementCount:valid.elementCount+1},
    {...valid,truncation:{truncated:true,maxDepthReached:false}}, {...valid,window:{id:123}}, {...valid,app:{...app,bundleId:'Elsewhere'}},
    {...valid,treeText:valid.treeText.replace('heading Tasks','heading Other')},
    {...valid,treeText:valid.treeText.replace(/(\d+) button Filters/, '1 button Filters')}]) {
    const view = desktop([page])
    assert.equal(await navigateNativeTask(issue,view.computer),false)
    assert.deepEqual(view.actions,[])
  }
  const ambiguous = desktop([], [window,window])
  assert.equal(await navigateNativeTask(issue,ambiguous.computer),false)
  assert.equal(ambiguous.argsLog.length,1)
})

test('a missing merged PR switches tabs and searches by kind, state and number, then verifies detail', async () => {
  const applied = snapshot(listPage('pr',[],'is:pr is:merged 18'))
  const view = desktop([snapshot(listPage('issue',[])),snapshot(listPage('pr',[])),applied,
    snapshot(listPage('pr',[mergedRow],'is:pr is:merged 18')),snapshot(detailPage(merged))])
  assert.equal(await navigateNativeTask(merged,view.computer),true)
  assert.deepEqual(view.actions,['click radio button PRs, Secondary Actions: SetValue, Select',
    'set-value edit Search GitHub PRs... is:pr is:open, Secondary Actions: SetValue = is:pr is:merged 18','click '+mergedRow])
  assert.equal(view.argsLog.filter(args=>args[0]==='wait').length,1)
})

test('failed search restores the original input only while the same project and query are visible', async () => {
  const previous = snapshot(listPage('pr',[],'is:pr author:octocat'))
  const applied = snapshot(listPage('pr',[],'is:pr is:merged 18'))
  for (const latest of [applied,snapshot(listPage('pr',[],'someone else typed')),
    {...applied,treeText:applied.treeText.replace('Value: Desk','Value: Other')}]) {
    const view = desktop([previous,applied,applied,latest,previous])
    assert.equal(await navigateNativeTask(merged,view.computer),false)
    assert.equal(view.actions.length,latest===applied ? 2 : 1)
    if (latest===applied) assert.ok(view.actions[1].endsWith(' = is:pr author:octocat'))
  }
})
