import { Stack } from 'orca'
import { assert, mount, test } from 'orca/testing'
import type { DashboardTask } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { collectRepositoryWork, linkedPulls, repositoryWork } from './repository-work'

const tabs={type:'Tabs',label:'Repository work'}
const title='Align the Windows cache layout with the Linux runner and preserve pinned artifacts'
const pull={number:14,title,url:'',author:'mira',base:'main',head:'a'.repeat(40),
  draft:false,merged:false,review:'APPROVED',reviewers:['dan'],checks:'SOME_SKIPPED',checkNote:'1 skipped',
  issues:[9],overlaps:[21,22],pathsPartial:true}
function activity(repository:string):RepositoryActivity {
  return {repository,base:'main',observedAt:20,partial:true,
    pulls:[{...pull},{...pull,number:3,title:'Fix startup',merged:true,overlaps:[],pathsPartial:false}],
    issues:[{number:9,title:'Windows cache layout',url:'',labels:['working','infrastructure'],assignees:['mira','jules']}]}
}

test('open, issue and merged disclosures retain full evidence and verified links in a shared repository list',async()=>{
  const app=activity('team/app'), docs=activity('team/docs')
  const view=await mount(()=>repositoryWork(collectRepositoryWork([app,docs].map(activity=>({activity,tasks:[]}))),false)!)
  const pulls=view.findAll({type:'ListItem',text:/^#14 /})
  assert.deepEqual(pulls.map(row=>row.text),[
    '#14 '+title+' File overlap #21 +1 @mira · team/app',
    '#14 '+title+' File overlap #21 +1 @mira · team/docs'])
  assert.equal(view.find({type:'Badge',text:'File overlap #21 +1'})?.props.tone,'warning')
  assert.equal(view.find({type:'Link'}),null)
  await view.press(pulls[0])
  assert.equal(view.find({type:'Text',text:'#14 '+title})?.props.truncate,false)
  assert.ok(view.find({text:'Approved · @dan'}))
  assert.ok(view.find({text:'Head '+pull.head}))
  assert.ok(view.find({text:'Some checks skipped (1 skipped)'}))
  assert.ok(view.find({text:'File overlap check incomplete'}))
  assert.ok(view.find({text:'Repository evidence is incomplete'}))
  assert.deepEqual(view.findAll({type:'Link'}).map(link=>link.props.href),[
    'https://github.com/team/app/pull/14','https://github.com/team/app/issues/9',
    'https://github.com/team/app/pull/21','https://github.com/team/app/pull/22'])

  await view.select(tabs,'issues')
  assert.equal(view.find({type:'Link'}),null)
  const issue=view.findAll({type:'ListItem',text:/^#9 Windows cache layout/})[1]
  assert.match(issue.text,/2 linked PRs.*@mira \+1 · team\/docs/)
  await view.press(issue)
  assert.ok(view.find({text:'team/docs · @mira · @jules'}))
  assert.ok(view.find({text:'working · infrastructure'}))
  assert.deepEqual(view.findAll({type:'Link'}).map(link=>link.props.href),[
    'https://github.com/team/docs/issues/9','https://github.com/team/docs/pull/14','https://github.com/team/docs/pull/3'])

  await view.select(tabs,'merged')
  const merged=view.findAll({type:'ListItem',text:/^#3 Fix startup/})[0]
  assert.match(merged.text,/Merged.*@mira · team\/app/)
  assert.equal(view.find({type:'Link'}),null)
  await view.press(merged)
  assert.equal(view.find({type:'Link',text:'PR #3'})?.props.href,'https://github.com/team/app/pull/3')
  await view.select(tabs,'open')
  assert.equal(view.find({type:'Link'}),null)
  assert.deepEqual(view.errors,[])
  assert.deepEqual(view.warnings,[])
  await view.unmount()
})

test('a new head, repository or page closes expanded PR evidence',async()=>{
  const app=activity('team/app')
  app.pulls=Array.from({length:4},(_,i)=>({...pull,number:14+i}))
  const view=await mount(()=>repositoryWork(collectRepositoryWork([{activity:app,tasks:[]}]),false)!)
  const row={type:'ListItem',text:/^#14 /}
  await view.press(row)
  app.pulls[0]={...pull,head:'b'.repeat(40),checks:'PENDING',checkNote:'',review:'REVIEW_REQUIRED',reviewers:[]}
  await view.rerender()
  assert.equal(view.find({type:'Link'}),null)
  await view.press(row)
  assert.ok(view.find({text:'Checks pending'}))
  assert.equal(view.find({text:'Approved · @dan'}),null)
  await view.press({text:'Next items'})
  assert.equal(view.find(row),null)
  await view.press({text:'Previous items'})
  assert.equal(view.find({type:'Link'}),null)
  await view.press(row)
  app.repository='team/replacement'
  await view.rerender()
  assert.equal(view.find({type:'Link'}),null)
  await view.press(row)
  assert.equal(view.find({type:'Link',text:'PR #14'})?.props.href,'https://github.com/team/replacement/pull/14')
  assert.deepEqual(view.errors,[])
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
  await view.press({text:'Next PR'})
  assert.ok(view.find({type:'ListItem',text:/^#3 Fix startup/}))
  assert.equal(view.find({type:'Link'}),null)
  assert.deepEqual(view.errors,[])
  await view.unmount()
})
