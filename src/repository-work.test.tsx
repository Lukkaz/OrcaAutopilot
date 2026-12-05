import { Button, Stack } from 'orca'

import { assert, mockHost, mount, test } from 'orca/testing'
import type { DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { collectRepositoryWork, linkedPulls, repositoryWork, restoreRepositoryView, syncRepositoryPages } from './repository-work'

const filter={type:'Tabs',label:'Repository work'}
function projectIssues(total=94) {
  const app=activity('team/app')
  const all=Array.from({length:total},(_,i)=>({...app.issues[0],number:total-i,title:'Task '+(total-i)}))
  const info={total,repositoryId:'repo-1',viewerId:'viewer-2'}
  function window(offset:number) {
    const end=Math.min(total,offset+40)
    return {repository:app.repository,issues:all.slice(offset,end),issuePage:{...info,after:end===total ? null : 'cursor'+end}}
  }
  Object.assign(app,window(0))
  return {app,window,draw:()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}]),'p')}
}

test('Issues shows the full GitHub count and pages past 40 through the last issue, with a retry and exact Tasks handoff',async()=>{
  const {app,window,draw}=projectIssues()
  const requests:string[]=[]
  const handoffs:unknown[]=[]
  const host=mockHost({requests:{'dashboard.issuePage':input=>{
    requests.push(input.after)
    assert.equal(input.projectId,'p')
    assert.equal(input.viewerId,'viewer-2')
    if (requests.length===1) throw Error('offline')
    return window(Number(input.after.slice(6)))
  },'dashboard.openTasks':target=>{handoffs.push(target); return {ran:true}}}})
  const v=await mount(draw,{host})
  await v.select(filter,'issues')
  assert.ok(v.find({type:'Tab',label:'Issues 94'}))
  for (let i=1;i<8;i++) await v.press({text:'Next items'})
  assert.deepEqual(requests,[])
  await v.press({text:'Next items'})
  assert.ok(v.find({text:/Could not load that issue page/}))
  assert.ok(v.find({text:'8 / 19'}))
  await v.press({text:'Next items'})
  assert.ok(v.find({text:'Issues, results 41 to 45 of 94'}))
  for (let i=9;i<19;i++) await v.press({text:'Next items'})
  assert.ok(v.find({text:'19 / 19'}))
  assert.ok(v.find({text:'Next items'})?.props.disabled)
  assert.deepEqual(v.findAll({type:'ListItem'}).map(row=>row.text.split(' ')[0]),['#4','#3','#2','#1'])
  await v.press({type:'ListItem',text:/^#1 Task/})
  await v.press({text:'Open Orca Tasks'})
  assert.deepEqual(handoffs,[{projectId:'p',repository:app.repository,number:1,group:'issues',page:18,
    issueWindow:{offset:80,after:'cursor80',repositoryId:'repo-1',viewerId:'viewer-2'}}])
  assert.deepEqual(requests,['cursor40','cursor40','cursor80'])
  await v.unmount()
})

test('returning from Tasks restores a late issue and Previous items loads a missing earlier window',async()=>{
  const {app,window,draw}=projectIssues()
  const after:string[]=[]
  const v=await mount({default:draw,setup:()=>{restoreRepositoryView({projectId:'p',repository:app.repository,group:'issues',
    number:14,page:16,issueWindow:{offset:80,after:'cursor80',repositoryId:'repo-1',viewerId:'viewer-2'}},app,window(80))}},
    {host:mockHost({requests:{'dashboard.issuePage':input=>{after.push(input.after); return window(Number(input.after.slice(6)))}}})})
  assert.ok(v.find({text:'17 / 19'}))
  assert.ok(v.find({text:'View on GitHub'}))
  await v.press({text:'Previous items'})
  assert.deepEqual(after,['cursor40'])
  assert.ok(v.find({text:'Issues, results 76 to 80 of 94'}))
  await v.unmount()
})

test('a verified total survives a missing cursor and paging ends on actual rows',async()=>{
  for (const nullCursor of [false,true]) {
    const {app,draw}=projectIssues()
    app.openIssueTotal=94
    if (nullCursor) app.issuePage={...app.issuePage!,after:null}
    else delete app.issuePage
    app.issuePageUnavailable=true
    const v=await mount(draw)
    await v.select(filter,'issues')
    assert.ok(v.find({type:'Tab',label:'Issues 94'}))
    for (let i=1;i<8;i++) await v.press({text:'Next items'})
    assert.ok(v.find({text:'8 / 8'}))
    assert.ok(v.find({text:'Issues, results 36 to 40 of 94'}))
    assert.ok(v.find({text:'Loaded 40 of 94 open issues. Refresh the project to load more.'}))
    assert.ok(v.find({text:'Next items'})?.props.disabled)
    assert.equal(v.findAll({type:'ListItem'}).length,5)
    await v.unmount()
  }
})

test('an unknown GitHub total is never replaced by the loaded count or by zero',async()=>{
  const {app,draw}=projectIssues()
  delete app.issuePage
  app.issuePageUnavailable=true
  app.issues=app.issues.slice(0,2)
  const v=await mount(draw)
  await v.select(filter,'issues')
  assert.ok(v.find({type:'Tab',label:'Issues'}))
  assert.ok(v.find({text:'Issues, results 1 to 2'}))
  assert.ok(v.find({text:/open-issue total is unavailable/}))
  app.issues=[]
  await v.rerender()
  assert.ok(v.find({type:'Tab',label:'Issues'}))
  assert.equal(v.find({text:'No open issues to show.'}),null)
  app.openIssueTotal=0
  await v.rerender()
  assert.ok(v.find({type:'Tab',label:'Issues 0'}))
  assert.ok(v.find({text:'No open issues to show.'}))
  await v.unmount()
})

test('a late page response cannot switch the reader back from another tab',async()=>{
  const {app,window,draw}=projectIssues()
  app.issues=app.issues.slice(0,5)
  let finish!:()=>void, entered!:()=>void
  const started=new Promise<void>(r=>{entered=r})
  const v=await mount(draw,{host:mockHost({requests:{'dashboard.issuePage':()=>new Promise(resolve=>{
    finish=()=>resolve(window(40)); entered()
  })}})})
  await v.select(filter,'issues')
  const pending=v.press({text:'Next items'})
  await started
  const switched=v.select(filter,'merged')
  finish()
  await Promise.all([pending,switched])
  assert.equal(v.valueOf(filter),'merged')
  assert.ok(v.find({type:'List',label:'Merged results'}))
  await v.unmount()
})

test('background refresh keeps an expanded deep issue anchored when the first window reorders or grows',async()=>{
  const {app,window,draw}=projectIssues()
  const target={projectId:'p',repository:app.repository,group:'issues' as const,number:14,page:16,
    issueWindow:{offset:80,after:'cursor80',repositoryId:'repo-1',viewerId:'viewer-2'}}
  const v=await mount({default:()=><Stack>{draw()}<Button onPress={()=>syncRepositoryPages('p',app)}>Refresh sample</Button></Stack>,
    setup:()=>restoreRepositoryView(target,app,window(80))})
  app.issues=[window(80).issues[0],...app.issues.slice(0,-1)]
  app.issuePage={...app.issuePage!,total:95,after:'new cursor'}
  await v.press({text:'Refresh sample'})
  await v.rerender()
  assert.ok(v.find({type:'Tab',label:'Issues 95'}))
  assert.ok(v.find({text:'17 / 19'}))
  assert.ok(v.find({type:'ListItem',text:/^#14 Task/})?.props.current)
  await v.unmount()
})

test('bridging a large gap from a restored issue uses at most three reads per gesture',async()=>{
  const {app,window,draw}=projectIssues(500)
  const after:string[]=[]
  const v=await mount({default:draw,setup:()=>restoreRepositoryView({projectId:'p',repository:app.repository,group:'issues',
    number:100,page:80,issueWindow:{offset:400,after:'cursor400',repositoryId:'repo-1',viewerId:'viewer-2'}},app,window(400))},
    {host:mockHost({requests:{'dashboard.issuePage':input=>{after.push(input.after);return window(Number(input.after.slice(6)))}}})})
  await v.press({text:'Previous items'})
  assert.deepEqual(after,['cursor40','cursor80','cursor120'])
  assert.ok(v.find({text:/Select the page button again/}))
  await v.press({text:'Previous items'})
  assert.deepEqual(after.slice(3),['cursor160','cursor200','cursor240'])
  await v.press({text:'Previous items'})
  assert.deepEqual(after.slice(6),['cursor280','cursor320','cursor360'])
  assert.ok(v.find({text:'80 / 100'}))
  await v.unmount()
})
const title='Align the Windows cache layout with the Linux runner and preserve pinned artifacts'
const pull={number:14,title,url:'',author:'mira',base:'main',head:'a'.repeat(40),
  draft:false,merged:false,review:'APPROVED',reviewers:['dan'],checks:'SOME_SKIPPED',checkNote:'1 skipped',
  issues:[9],overlaps:[21,22],pathsPartial:true}
function activity(repository:string):RepositoryActivity {
  return {repository,base:'main',observedAt:20,partial:true,
    pulls:[{...pull},{...pull,number:3,title:'Fix startup',merged:true,overlaps:[],pathsPartial:false}],
    issues:[{number:9,title:'Windows cache layout',url:'',labels:['working','infrastructure'],assignees:['mira','jules']}]}
}

test('pipeline tabs keep the same height across full, sparse and empty results',async()=>{
  const {app,draw}=projectIssues(6)
  app.pulls=app.pulls.filter(pr=>!pr.merged)
  app.mergedPullTotal=0
  const view=await mount(draw)
  function frame() {
    const root=view.tree()
    assert.ok(root && typeof root!=='string')
    const node=root.children?.find(child=>typeof child!=='string' && child.type==='Box')
    assert.ok(node && typeof node!=='string' && Number(node.props?.height)>0)
    return node
  }
  await view.select(filter,'issues')
  const height=frame().props?.height
  assert.equal(view.findAll({type:'ListItem'}).length,5)
  assert.ok(JSON.stringify(frame()).includes('Next items'))
  await view.press({text:'Next items'})
  assert.equal(view.findAll({type:'ListItem'}).length,1)
  assert.equal(frame().props?.height,height)
  await view.select(filter,'open')
  await view.press({type:'ListItem',text:/^#14 /})
  assert.equal(frame().props?.height,height)
  const viewport=frame().children?.find(child=>typeof child!=='string' && child.props?.scroll==='y')
  assert.ok(JSON.stringify(viewport)?.includes('View on GitHub'))
  await view.select(filter,'merged')
  assert.equal(frame().props?.height,height)
  assert.ok(JSON.stringify(frame()).includes('No merged pull requests to show.'))
  assert.equal(view.find({text:'Next items'}),null)
  await view.unmount()
})

test('a merges-only project keeps three selectable tabs and preserves an empty selection on refresh',async()=>{
  const app=activity('team/app')
  app.issues=[]
  app.pulls=Array.from({length:12},(_,i)=>({...pull,number:i+1,merged:true}))
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])))
  assert.deepEqual(view.findAll({type:'Tab'}).map(t=>t.label),['Open PRs 0','Issues 0','Merged 12'])
  assert.equal(view.valueOf(filter),'merged')
  await view.select(filter,'open')
  assert.ok(view.find({text:'No open pull requests to show.'}))
  await view.select(filter,'issues')
  app.pulls.pop()
  await view.rerender()
  assert.equal(view.valueOf(filter),'issues')
  assert.ok(view.find({text:'No open issues to show.'}))
  app.pulls=[]
  await view.rerender()
  await view.select(filter,'merged')
  assert.ok(view.find({text:'No merged pull requests to show.'}))
  assert.deepEqual(view.findAll({type:'Tab'}).map(t=>t.label),['Open PRs 0','Issues 0','Merged 0'])
  assert.equal(view.find({text:'Next items'}),null)
  await view.unmount()
})

test('all three tabs remain available while loading or unavailable without implying zero results',async()=>{
  let work=collectRepositoryWork([],undefined,true)
  const view=await mount(()=>repositoryWork(work))
  assert.deepEqual(view.findAll({type:'Tab'}).map(t=>t.label),['Open PRs','Issues','Merged'])
  await view.select(filter,'issues')
  assert.ok(view.find({text:'Reading repository work…'}))
  work=collectRepositoryWork([],'Repository read failed.')
  await view.rerender()
  assert.equal(view.valueOf(filter),'issues')
  assert.ok(view.find({text:'Repository read failed.'}))
  assert.equal(view.find({text:'No open issues to show.'}),null)
  await view.unmount()
})

test('refresh keeps the inspected merge or merge page when the first open PR arrives',async()=>{
  for (const action of ['expand','page']) {
    const app=activity('team/app')
    app.issues=[]
    app.pulls=Array.from({length:8},(_,i)=>({...pull,number:i+1,merged:true}))
    const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])))
    assert.equal(view.valueOf(filter),'merged')
    const item={type:'ListItem' as const,text:/^#3 /}
    if (action==='expand') await view.press(item)
    else await view.press({text:'Next items'})
    app.pulls.push({...pull,number:9,merged:false})
    await view.rerender()
    assert.equal(view.valueOf(filter),'merged')
    if (action==='expand') {
      assert.ok(view.find(item)?.props.current)
      assert.ok(view.find({type:'Button',text:'Open Orca Tasks'}))
    } else assert.ok(view.find({text:'Merged, results 6 to 8 of 8'}))
    await view.unmount()
  }
})

test('an unavailable issues feed keeps its tab selectable while PR feeds stay usable',async()=>{
  const app=activity('team/app')
  app.issues=[]
  app.unavailableGroups=['issues']
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])))
  assert.deepEqual(view.findAll({type:'Tab'}).map(t=>t.label),['Open PRs 1','Issues','Merged 1'])
  await view.select(filter,'issues')
  assert.ok(view.find({text:'Open issues unavailable.'}))
  assert.equal(view.find({text:'No open issues to show.'}),null)
  await view.select(filter,'merged')
  assert.ok(view.find({type:'ListItem',text:/^#3 Fix startup/}))
  await view.select(filter,'open')
  assert.ok(view.find({type:'ListItem',text:/^#14 /}))
  await view.unmount()
})

test('all three disclosures show only two adjacent buttons and open the matching item on GitHub',async()=>{
  const app=activity('team/app'), docs=activity('team/docs')
  let opened=0
  const host=mockHost({results:{'shell.openExternal':{opened:true}},
    requests:{'dashboard.openTasks':()=>{opened++; return {ran:true as const}}}})
  const view=await mount(()=>repositoryWork(collectRepositoryWork([app,docs].map(activity=>({activity,tasks:[]})))),{host})
  assert.deepEqual(view.findAll({type:'Tab'}).map(tab=>tab.label),['Open PRs 2','Issues 2','Merged 2'])
  const strip=view.findAll({type:'Row'}).find(row=>row.props.justify==='center')
  assert.ok(strip)
  assert.ok(view.find(filter)?.path.startsWith(strip.path))
  assert.ok(view.find({type:'Text',text:'Open PRs, results 1 to 2 of 2'}))
  const list=view.find({type:'List',label:'Open PRs results'})
  assert.ok(list)
  assert.equal(list.path.startsWith(strip.path),false)
  assert.equal(view.find({text:'Partial repository activity'}),null)
  const pulls=view.findAll({type:'ListItem',text:/^#14 /})
  assert.deepEqual(pulls.map(row=>row.text),[
    '#14 '+title+' File overlap #21 +1 @mira · team/app',
    '#14 '+title+' File overlap #21 +1 @mira · team/docs'])
  assert.equal(view.find({type:'Badge',text:'File overlap #21 +1'})?.props.tone,'warning')
  assert.equal(view.find({type:'Link'}),null)
  await view.press(pulls[0])
  assert.equal(view.find({type:'Text',text:'#14 '+title})?.props.truncate,false)
  function checkButtons() {
    const row=view.find({type:'Row',text:'Open Orca Tasks View on GitHub'})
    assert.ok(row)
    assert.deepEqual(view.findAll({type:'Button'}).map(button=>[button.text,button.path.startsWith(row.path)]),
      [['Open Orca Tasks',true],['View on GitHub',true]])
    assert.equal(view.find({type:'Input'}),null)
    assert.equal(view.find({type:'Link'}),null)
    const detail=view.findAll({type:'ListItem'}).find(item=>item.text.includes('Open Orca Tasks'))
    assert.equal(detail?.text,'Open Orca Tasks View on GitHub')
  }
  checkButtons()
  assert.deepEqual(host.callsOf('shell.openExternal'),[])
  await view.press({type:'Button',text:'View on GitHub'})
  assert.equal(opened,0)
  await view.press({type:'Button',text:'Open Orca Tasks'})
  assert.equal(opened,1)
  assert.equal(view.find(filter)?.props.value,'open')
  checkButtons()

  await view.select(filter,'issues')
  await view.rerender()
  assert.equal(view.find(filter)?.props.value,'issues')
  assert.ok(view.find({type:'List',label:'Issues results'}))
  assert.equal(view.find({type:'List',label:'Open PRs results'}),null)
  assert.equal(view.find({type:'Link'}),null)
  const issue=view.findAll({type:'ListItem',text:/^#9 Windows cache layout/})[1]
  assert.match(issue.text,/2 linked PRs.*@mira \+1 · team\/docs/)
  await view.press(issue)
  checkButtons()
  await view.press({type:'Button',text:'View on GitHub'})
  await view.press({type:'Button',text:'Open Orca Tasks'})
  assert.equal(opened,2)

  await view.select(filter,'merged')
  const merged=view.findAll({type:'ListItem',text:/^#3 Fix startup/})[0]
  assert.match(merged.text,/Merged.*@mira · team\/app/)
  assert.equal(view.find({type:'Link'}),null)
  await view.press(merged)
  checkButtons()
  await view.press({type:'Button',text:'View on GitHub'})
  await view.press({type:'Button',text:'Open Orca Tasks'})
  assert.equal(opened,3)
  assert.deepEqual(host.callsOf('shell.openExternal'),[
    {url:'https://github.com/team/app/pull/14'},{url:'https://github.com/team/docs/issues/9'},
    {url:'https://github.com/team/app/pull/3'}])
  assert.deepEqual(host.refusals,[])
  await view.select(filter,'open')
  assert.equal(view.find({type:'Link'}),null)
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('a new head, repository or page closes the old item actions',async()=>{
  const app=activity('team/app')
  app.pulls=Array.from({length:6},(_,i)=>({...pull,number:14+i}))
  const host=mockHost({results:{'shell.openExternal':{opened:true}}})
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])),{host})
  const action={type:'Button' as const,text:'View on GitHub'}
  assert.equal(view.find({type:'RelativeTime'}),null)
  assert.equal(view.find({text:'team/app · main'}),null)
  const row={type:'ListItem',text:/^#14 /}
  await view.press(row)
  app.pulls[0]={...pull,head:'b'.repeat(40),checks:'PENDING',checkNote:'',review:'REVIEW_REQUIRED',reviewers:[]}
  await view.rerender()
  assert.equal(view.find(action),null)
  await view.press(row)
  assert.ok(view.find(action))
  await view.press({text:'Next items'})
  assert.equal(view.find(row),null)
  assert.ok(view.find({type:'Text',text:'Open PRs, results 6 to 6 of 6'}))
  await view.press({text:'Previous items'})
  assert.equal(view.find(action),null)
  await view.press(row)
  app.repository='team/replacement'
  await view.rerender()
  assert.equal(view.find(action),null)
  await view.press(row)
  await view.press(action)
  assert.deepEqual(host.callsOf('shell.openExternal'),[{url:'https://github.com/team/replacement/pull/14'}])
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('all three tabs page through dated then undated results in fives',async()=>{
  const app=activity('team/app')
  const stamps=[undefined,20,10,40,20,undefined,30]
  app.issues=stamps.map((updatedAt,i)=>({...app.issues[0],number:i+1,updatedAt}))
  app.pulls=stamps.flatMap((updatedAt,i)=>[
    {...pull,number:101+i,updatedAt},{...pull,number:201+i,merged:true,updatedAt}])
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])))
  for (const [tab,label,offset] of [['open','Open PRs',100],['issues','Issues',0],['merged','Merged',200]] as const) {
    await view.select(filter,tab)
    assert.ok(view.find({text:label+', results 1 to 5 of 7'}))
    const numbers=()=>view.findAll({type:'ListItem'}).map(row=>Number(/^#(\d+)/.exec(row.text)?.[1])-offset)
    assert.deepEqual(numbers(),[4,7,5,2,3])
    await view.press({text:'Next items'})
    assert.ok(view.find({text:label+', results 6 to 7 of 7'}))
    assert.deepEqual(numbers(),[1,6])
  }
  await view.unmount()
})

test('an unavailable Tasks command can be retried and the GitHub button remains available',async()=>{
  const app=activity('team/app')
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}])),{
    host:mockHost({requests:{'dashboard.openTasks':()=>{throw new Error('Desktop unavailable')}}})})
  await view.select(filter,'issues')
  await view.press({type:'ListItem',text:/^#9 /})
  await view.press({type:'Button',text:'Open Orca Tasks'})
  assert.ok(view.find({type:'Text',text:/Could not open Orca Tasks/}))
  assert.ok(view.find({type:'Button',text:'View on GitHub'}))
  assert.ok(!view.find({type:'Button',text:'Open Orca Tasks'})?.props.disabled)
  await view.unmount()
})

test('tracked issues disclose their own paginated PR evidence',async()=>{
  const app=activity('team/app')
  const task:DashboardTask={id:'tracked-9',issue:'#9',title:'Fix the cache',stage:'active',state:'IMPLEMENTING',
    retries:0,actions:[],dependencies:[],activity:[],validation:''}
  let expanded=false
  const work=collectRepositoryWork([{activity:app,tasks:[task]}])
  const view=await mount(()=><Stack>{linkedPulls(work,task,expanded)}</Stack>)
  assert.equal(view.find({type:'ListItem'}),null)
  expanded=true
  await view.rerender()
  await view.press({type:'ListItem',text:/^#14 /})
  assert.equal(view.find({type:'Link',text:'Pipeline #9'})?.props.href,'https://github.com/team/app/issues/9')
  assert.ok(view.find({text:'Approved · @dan'}))
  assert.ok(view.find({text:'Some checks skipped (1 skipped)'}))
  assert.ok(view.find({text:'Head '+pull.head}))
  assert.ok(view.find({text:'File overlap check incomplete'}))
  await view.press({text:'Next PR'})
  assert.ok(view.find({type:'ListItem',text:/^#3 Fix startup/}))
  assert.equal(view.find({type:'Link'}),null)
  assert.deepEqual(view.errors,[])
  await view.unmount()
})

test('selected merged history pages five rows at a time and keeps its disclosure when another PR merges',async()=>{
  const app=activity('team/app')
  const mergedPulls=Array.from({length:33},(_,i)=>({...pull,number:33-i,merged:true,title:'Archive '+(33-i)}))
  const info={repositoryId:'repo',viewerId:'viewer',total:33}
  const first=()=>({...app,pulls:[...mergedPulls.slice(0,20),...(mergedPulls.length===33?[{...pull,number:34}]:[])],
    openPullTotal:mergedPulls.length===33?1:0,mergedPullTotal:mergedPulls.length,
    mergedPage:{...info,total:mergedPulls.length,after:'end-'+mergedPulls[19].number}})
  let current=first()
  const requests:string[]=[]
  const v=await mount({default:()=><Stack>{repositoryWork(collectRepositoryWork([{activity:current,tasks:[]}]),'p')}
    <Button onPress={async()=>{
      const previous=current
      mergedPulls.unshift({...pull,number:34,merged:true,title:'New merge'})
      current=first()
      await syncRepositoryPages('p',current,false,()=>true,previous)
    }}>External merge</Button></Stack>},{host:mockHost({requests:{'dashboard.mergedPage':input=>{
      assert.deepEqual(input,{projectId:'p',repository:'team/app',repositoryId:'repo',viewerId:'viewer',after:'end-14'})
      requests.push(input.after)
      return {repository:'team/app',pulls:mergedPulls.slice(20),mergedPage:{...info,after:null}}
    }}})})
  await v.select(filter,'merged')
  for(let i=0;i<3;i++) await v.press({text:'Next items'})
  assert.equal(requests.length,0)
  await v.press({text:'Next items'})
  assert.deepEqual(requests,['end-14'])
  assert.deepEqual(v.findAll({type:'ListItem'}).map(r=>r.text.split(' ')[0]),['#13','#12','#11','#10','#9'])
  const inspected={type:'ListItem' as const,text:/^#9 Archive/}
  await v.press(inspected)
  await v.press({text:'External merge'})
  assert.equal(v.valueOf(filter),'merged')
  assert.ok(v.find({type:'Tab',label:'Merged 34'}))
  assert.ok(v.find({type:'Tab',label:'Open PRs 0'}))
  assert.ok(v.find({text:'6 / 7'}))
  assert.ok(v.find(inspected)?.props.current)
  assert.ok(v.find({text:'View on GitHub'}))
  await v.press({text:'Next items'})
  assert.deepEqual(v.findAll({type:'ListItem'}).map(r=>r.text.split(' ')[0]),['#4','#3','#2','#1'])
  assert.ok(v.find({text:'Next items'})?.disabled)
  await v.unmount()
})

test('selected partial PR feeds never present bounded rows as authoritative repository totals',async()=>{
  const app=activity('team/app')
  const v=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}]),'p'))
  assert.ok(v.find({type:'Tab',label:'Open PRs'}))
  assert.ok(v.find({type:'Tab',label:'Merged'}))
  app.openPullTotal=65
  app.mergedPullTotal=98
  await v.rerender()
  assert.ok(v.find({type:'Tab',label:'Open PRs 65'}))
  await v.select(filter,'merged')
  assert.ok(v.find({type:'Tab',label:'Merged 98'}))
  assert.ok(v.find({text:'Loaded 1 of 98 merged pull requests. Refresh the project to load more.'}))
  await v.unmount()
})


test('a delayed merged continuation cannot expose the prior account after the selected project refreshes',async()=>{
  const app=activity('team/app')
  app.pulls=Array.from({length:20},(_,i)=>({...pull,number:31-i,merged:true}))
  app.mergedPage={repositoryId:'a',viewerId:'before',total:31,after:'cursor'}
  const before={...app.mergedPage}
  let started!:()=>void, finish!:()=>void
  const entered=new Promise<void>(r=>{started=r})
  const v=await mount({default:()=><Stack>{repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}]),'p')}
    <Button onPress={()=>{
      app.mergedPage={...before,viewerId:'after'}
      syncRepositoryPages('p',app)
    }}>Account changed</Button></Stack>},{host:mockHost({requests:{'dashboard.mergedPage':()=>new Promise(resolve=>{
    started()
    finish=()=>resolve({repository:app.repository,pulls:Array.from({length:11},(_,i)=>({...pull,title:'Previous account',number:11-i,merged:true})),
      mergedPage:{...before,after:null}})
  })}})})
  await v.select(filter,'merged')
  for(let i=1;i<4;i++) await v.press({text:'Next items'})
  const pending=v.press({text:'Next items'})
  await entered
  const switched=v.press({text:'Account changed'})
  finish()
  await Promise.all([pending,switched])
  assert.equal(v.valueOf(filter),'merged')
  assert.ok(v.find({text:'1 / 7'}))
  assert.equal(v.find({type:'ListItem',text:/Previous account/}),null)
  await v.unmount()
})
