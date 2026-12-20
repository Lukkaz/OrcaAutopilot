import {assert, mockHost, mount, test} from 'orca/testing'
import type {DashboardSnapshot, ProjectInventory} from './protocol'
import type {RepositoryActivity} from './repository-activity'
import * as panel from './panel'

const day=86_400_000
const at=Date.UTC(2026,11,19,12)
const picker={type:'Select' as const,label:'Orca project'}
const details={type:'Button' as const,text:'Delivery details'}
const deadline={type:'Input' as const,label:'Deadline (UTC)'}
const local={name:'First',id:'first',kind:'git' as const,local:true,hidden:false,workspaces:1,working:0,waiting:0,partial:false}
const inventory:ProjectInventory={projects:[local,{...local,id:'second',name:'Second'}],nativeSessions:[],partial:false}
const dashboard:DashboardSnapshot={revision:1,repositories:[],repositoryId:'first',onboarded:false,mode:'observe',
  settingsEditable:false,status:'Running',readiness:[],permissions:[],modes:[],controls:[],tasks:[],activity:[],audit:[]}

function sample(id='first'):RepositoryActivity {
  const repository='studio/'+id
  const url='https://github.com/'+repository
  const issue={number:1,title:'First task',url:url+'/issues/1',updatedAt:at,labels:[],assignees:[],blockedBy:[]}
  const pr={number:2,title:'PR title',url:url+'/pull/2',updatedAt:at,author:'dev',issues:[],head:'a',base:'main',
    draft:false,merged:false,review:'NONE',checks:'SUCCESS'}
  return {repository,observedAt:at,base:'main',partial:false,openIssueTotal:1,openPullTotal:1,mergedPullTotal:7,
    issuePage:{total:1,after:null,repositoryId:'repo-'+id,viewerId:'viewer'},
    issues:[issue],pulls:[pr,{...pr,merged:true,number:3,mergedAt:at-day,url:url+'/pull/3',title:id+' outcome'}],
    closedIssues:[{...issue,number:4,completedGoal:true,closedAt:at-2*day,url:url+'/issues/4'},
      {...issue,number:5,closedAt:at-3*day,url:'https://other.invalid/'}],
    closedPulls:[{...pr,number:6,closedAt:at-4*day,url:url+'/pull/6'}],
    completionHistory:{periodDays:28,previous:2,recent:4}}
}

async function run(read:(id:string)=>Promise<RepositoryActivity>,check:(view:Awaited<ReturnType<typeof mount>>,advance:(n:number)=>void)=>Promise<void>) {
  const clock=Date.now
  let now=at, view:Awaited<ReturnType<typeof mount>>|undefined
  Date.now=()=>now
  try {
    view=await mount(panel,{host:mockHost({requests:{
      'dashboard.inventory':()=>inventory,'dashboard.workspaceProject':()=>local.id,'dashboard.get':()=>dashboard,
      'dashboard.overview':()=>({projects:[],observedAt:now,partial:false}),
      'dashboard.repositoryActivity':input=>read(input.projectId)
    }})})
    await check(view,n=>{now+=n})
    assert.deepEqual(view.errors,[])
  } finally {Date.now=clock;await view?.unmount()}
}

test('delivery uses terminal event times, compares valid deadlines and clears on a project switch',async()=>{
  await run(async id=>sample(id),async view=>{
    assert.ok(view.find({type:'Heading',text:'Workstream for Orca'}))
    assert.ok(view.find({type:'Text',text:'1 open issue · 1 open PR'}))
    assert.ok(view.find({type:'Text',text:'6 issues completed in 28 days'}))
    assert.ok(view.find({type:'Text',text:/Issue forecast · 23\s*–\s*26 Dec 2026 UTC/}))
    assert.ok(view.find({type:'Link',text:'Merged PR #3'}))
    assert.ok(view.find({type:'Text',text:'2026-12-18 12:00 UTC'}))
    await view.press(details)
    assert.ok(view.find({type:'Link',text:'Completed issue #4'}))
    assert.ok(view.find({type:'Text',text:'Closed issue #5'}))
    assert.equal(view.find({type:'Link',text:'Closed issue #5'}),null)
    assert.ok(view.find({type:'Link',text:'Closed PR without merge #6'}))
    for (const [date,risk] of [['2026-12-18','Deadline passed'],['2026-12-21','High risk'],['2026-12-24','At risk'],['2026-12-26','Low risk']]) {
      await view.type(deadline,date,{replace:true})
      assert.ok(view.find({type:'Badge',text:risk}))
    }
    await view.type(deadline,'2026-02-30',{replace:true})
    assert.equal(view.find(deadline)?.props.invalid,true)
    assert.equal(view.find({type:'Badge',text:'Low risk'}),null)
    await view.select(picker,'project:second')
    assert.ok(view.find({type:'Text',text:'second outcome'}))
    assert.equal(view.find({text:/first outcome/}),null)
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
    await view.select(picker,'all')
    assert.equal(view.find({type:'Heading',text:'Delivery'}),null)
  })
})

test('issue-only delivery refreshes in a minute, expires under unchanged data and recovers from errors',async()=>{
  let reads=0, failure=false, result={...sample(),pulls:[],openPullTotal:0}
  await run(async()=>{
    reads++
    if (failure) throw new Error('GitHub offline')
    return result
  },async(view,advance)=>{
    advance(60_000)
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(reads,2)
    advance(301_000)
    await view.post('dashboard.inventoryChanged',inventory)
    assert.ok(view.find({type:'Badge',text:'Stale snapshot'}))
    assert.equal(view.find({text:/Issue forecast ·/}),null)
    failure=true
    await view.press({label:'Refresh'})
    assert.ok(view.find({type:'Text',text:/Delivery unavailable/}))
    assert.equal(view.find({text:/Completed issue #4/}),null)
    failure=false
    result={...result,observedAt:Date.now(),issues:[],openIssueTotal:0,closedIssues:[],closedPulls:[],mergedPullTotal:0}
    await view.press({label:'Refresh'})
    assert.ok(view.find({type:'Text',text:'No open issues remain.'}))
    assert.equal(view.find({text:/Delivery unavailable/}),null)
  })
})

test('delivery names blocking dependencies and does not turn incomplete evidence into zero',async()=>{
  const data=sample()
  data.issues[0].blockedBy=[8,9,10,11,12]
  data.partial=true
  delete data.openPullTotal
  await run(async()=>data,async view=>{
    assert.ok(view.find({type:'Badge',text:'Partial snapshot'}))
    assert.ok(view.find({type:'Text',text:'#1 blocked by #8, #9, #10 · +2 more'}))
    assert.ok(view.find({type:'Text',text:'1 open issue · PRs unknown'}))
    assert.equal(view.find({text:/Issue forecast ·/}),null)
    await view.press(details)
    assert.ok(view.find({type:'Text',text:'#1 blocked by #8, #9, #10, #11, #12'}))
    await view.type(deadline,'2027-01-15',{replace:true})
    assert.ok(view.find({type:'Badge',text:'Risk unknown'}))
  })
})

test('a failed background read retains a deadline only for the verified checkout and account',async()=>{
  let failed=false, repositoryId='original'
  const viewerId='me'
  await run(async()=>{
    if (failed) throw new Error('Temporary failure')
    return {...sample(),issuePage:{total:1,after:null,repositoryId,viewerId}}
  },async(view,advance)=>{
    await view.press(details)
    await view.type(deadline,'2026-12-24',{replace:true})
    failed=true
    advance(60_000)
    await view.post('dashboard.inventoryChanged',inventory)
    assert.equal(view.find({type:'Badge',text:'At risk'}),null)
    failed=false
    await view.press({label:'Refresh'})
    assert.equal(view.valueOf(deadline),'2026-12-24')
    assert.ok(view.find({type:'Badge',text:'At risk'}))

    failed=true
    await view.press({label:'Refresh'})
    repositoryId='replacement'
    failed=false
    await view.press({label:'Refresh'})
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
    await view.type(deadline,'2026-12-24',{replace:true})
    await view.post('dashboard.inventoryChanged',{...inventory,projects:[],directoryPartial:true})
    await view.post('dashboard.inventoryChanged',inventory)
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
  })
})

test('changing only the viewer retires a deadline permanently, including across two failed reads',async()=>{
  let viewer='alice'
  await run(async()=>{
    if (!viewer) throw new Error('offline')
    return {...sample(),issuePage:{total:1,after:null,repositoryId:'repo',viewerId:viewer}}
  },async view=>{
    await view.press(details)
    await view.type(deadline,'2026-12-24',{replace:true})
    for (const next of ['','bob','','alice']) {
      viewer=next
      await view.press({label:'Refresh'})
      assert.equal(view.find({type:'Badge',text:'At risk'}),null)
    }
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
  })
})

test('missing and contradictory page identities prevent deadline reuse or entry',async()=>{
  let data=sample()
  await run(async()=>data,async view=>{
    await view.press(details)
    await view.type(deadline,'2026-12-24',{replace:true})
    for (const state of ['missing','missing','conflicting']) {
      data=sample()
      if (state==='missing') delete data.issuePage
      else data.mergedPage={...data.issuePage!,viewerId:'other'}
      await view.press({label:'Refresh'})
      await view.press(details)
      assert.ok(view.find({type:'Text',text:/Refresh to verify the repository and account/}))
      assert.equal(view.find(deadline),null)
      assert.equal(view.find({type:'Badge',text:'At risk'}),null)
    }
    data=sample()
    await view.press({label:'Refresh'})
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
  })
})

test('a late read cannot transfer a deadline, risk or outcome after a project change',async()=>{
  let hold=false, release!:(data:RepositoryActivity)=>void, start!:()=>void
  const started=new Promise<void>(resolve=>{start=resolve})
  await run(async id=>{
    if (id==='first' && hold) {
      start()
      return new Promise<RepositoryActivity>(resolve=>{release=resolve})
    }
    return sample(id)
  },async view=>{
    await view.press(details)
    await view.type(deadline,'2026-12-24',{replace:true})
    hold=true
    const refresh=view.press({label:'Refresh'})
    await started
    const selection=view.select(picker,'project:second')
    await new Promise<void>(resolve=>setImmediate(resolve))
    try {
      assert.ok(view.find({type:'Text',text:'second outcome'}))
      assert.equal(view.find({type:'Badge',text:'At risk'}),null)
    } finally {release(sample())}
    await Promise.all([refresh,selection])
    assert.ok(view.find({type:'Text',text:'second outcome'}))
    assert.equal(view.find({type:'Badge',text:'At risk'}),null)
    await view.press(details)
    assert.equal(view.valueOf(deadline),'')
  })
})
