import {assert,mockHost,mount,test,type TreeSnapshot} from 'orca/testing'
import {compactEffort} from './assignment-effort'
import {branchDetails} from './branch-progress-test-helpers'
import * as panel from './panel'
import type {DashboardSnapshot,NativeSession,OverviewProject,ProjectInventory} from './protocol'
import type {RepositoryActivity} from './repository-activity'

const now=Date.UTC(2026,11,10,18)
const minute=60_000
const projectId='desktop'
const repository='team/desktop'
const picker={type:'Select' as const,label:'Orca project'}

function session(branch:string,workspaceId=branch,extra:Partial<NativeSession>={}):NativeSession {
  return {projectId,workspaceId,workspaceName:workspaceId,terminalId:workspaceId,title:null,
    local:true,provider:'codex',state:'working',branch,dispatchedTask:true,...extra}
}

function issue(number:number,extra:Partial<RepositoryActivity['issues'][number]>={}) {
  return {number,title:'Issue '+number,url:'',labels:[],assignees:[],...extra}
}

function activity(extra:Partial<RepositoryActivity>={}):RepositoryActivity {
  return {repository,base:'main',observedAt:now,partial:false,issues:[],pulls:[],...extra}
}

async function withDashboard(source:RepositoryActivity,sessions:NativeSession[],run:(view:View)=>Promise<void>,
    status:DashboardSnapshot['status']='Idle') {
  const inventory:ProjectInventory={partial:false,localStation:{name:'Studio',at:now},nativeSessions:sessions,
    projects:[{id:projectId,name:'Desktop',kind:'git',local:true,hidden:false,workspaces:sessions.length,
      working:sessions.length,waiting:0,partial:false}]}
  const snapshot:DashboardSnapshot={revision:now,repositoryId:projectId,observedRepository:repository,repositories:[],
    onboarded:false,status,mode:'observe',modes:[],settingsEditable:false,tasks:[],activity:[],audit:[],
    permissions:[],controls:[],readiness:[]}
  const project:OverviewProject={projectId,repository,tasks:[],claims:[],stations:[],repositoryActivity:source,
    sources:{tasks:'current',claims:'current',stations:'current'}}
  const clock=Date.now
  let view:View|undefined
  try {
    Date.now=()=>now
    view=await mount(panel,{host:mockHost({requests:{
      'operator.selection':()=>null,'dashboard.get':()=>snapshot,'dashboard.inventory':()=>inventory,
      'dashboard.repositoryActivity':()=>source,
      'dashboard.overview':()=>({observedAt:now,partial:false,projects:[project]})
    }})})
    await run(view)
    assert.deepEqual(view.errors,[])
  } finally {
    Date.now=clock
    await view?.unmount()
  }
}

type View=Awaited<ReturnType<typeof mount>>

function nodes(node:ReturnType<View['tree']>):TreeSnapshot[] {
  if (!node || typeof node==='string') return []
  return [node,...(node.children ?? []).flatMap(nodes)]
}

function textOf(node:TreeSnapshot):string {
  return (node.children ?? []).map(child=>typeof child==='string' ? child : child ? textOf(child) : '').join('')
}

function rowNodes(view:View,attribution:string) {
  const row=nodes(view.tree()).filter(node=>node.type==='Stack').reverse().find(node=>
    nodes(node).some(child=>child.type==='Text' && textOf(child)===attribution))
  assert.ok(row,'Branch row for '+attribution)
  return nodes(row)
}

function assertOrder(row:TreeSnapshot[],selectors:((node:TreeSnapshot)=>boolean)[]) {
  let previous=-1
  for (const select of selectors) {
    const index=row.findIndex(select)
    assert.ok(index>previous,'Unexpected branch order: '+row
      .filter(node=>['Text','Progress','Markdown'].includes(node.type))
      .map(node=>node.type==='Text' ? textOf(node) : node.type).join(' | '))
    previous=index
  }
}

const textIs=(value:string)=>(node:TreeSnapshot)=>node.type==='Text' && textOf(node)===value
const bar=(value:number|undefined)=>(node:TreeSnapshot)=>node.type==='Progress' && node.props?.value===value

test('All and Project keep grouped agents’ percentage and primary ETA ahead of their own track',async()=>{
  const branch='feature/'+ 'a-very-long-worktree-name-'.repeat(6)+'delivery'
  const source=activity({
    issues:[issue(9,{subIssues:{completed:1,total:4}})],
    pulls:[{number:51,title:'Fix',url:'',author:'pat',head:'b'.repeat(40),headRefName:branch,headRepository:repository,
      base:'main',draft:false,merged:false,review:'NONE',checks:'PENDING',branchIssue:9,issues:[9],goalEligible:true,
      goalForecast:{eta:now+35*minute,etaLow:now+25*minute,etaHigh:now+45*minute,percentComplete:65,samples:8},
      prMergeForecast:{prOpenedAt:now-60*minute,eta:now+20*minute,samples:5}}]
  })
  await withDashboard(source,[session(branch,'alpha'),session(branch,'beta')],async view=>{
    for (const selected of [false,true,false]) {
      await view.select(picker,selected ? 'project:'+projectId : 'all')
      for (const agent of [1,2]) {
        const attribution=selected ? '#9 · Codex '+agent+' · Studio' : 'Desktop · Codex '+agent+' · #9'
        const row=rowNodes(view,attribution)
        const heading=row.find(textIs(branch))
        assert.equal(heading?.props?.truncate,true)
        assertOrder(row,[textIs(branch),textIs('75% left'),textIs('Issue closure ETA 35 min left'),bar(75),textIs(attribution)])
        assert.equal(row.filter(textIs('75% left')).length,1)
        assert.equal(row.filter(textIs('Issue closure ETA 35 min left')).length,1)
      }
      assert.equal(view.find({type:'Text',text:/PR merge ETA|Based on \d+ comparable completions|^Range /}),null)
      const disclosures=branchDetails(view,'branch-progress-details')
      assert.equal(disclosures.length,2)
      for (const details of disclosures) {
        for (const line of ['Issue closure ETA 35 min left','PR merge ETA 20 min left','Based on 8 comparable completions']) {
          assert.equal(details.filter(detail=>detail===line).length,1,line)
        }
      }
    }
  })
})

test('All and Project distinguish 0%, 100% left without an ETA, and an indeterminate track',async()=>{
  const source=activity({issues:[issue(7,{subIssues:{completed:0,total:4}})],pulls:[{
    number:8,title:'Stacked change',url:'',author:'pat',head:'c'.repeat(40),headRefName:'stacked',
    headRepository:repository,base:'parent-branch',draft:false,merged:false,review:'NONE',checks:'UNKNOWN',issues:[]
  }]})
  await withDashboard(source,[
    session('just-started','turn',{forecast:{observedAt:now,finishAt:now+3*minute,percentRemaining:100,samples:6}}),
    session('unchecked','checklist',{linkedIssue:{repository,number:7}}),
    session('stacked','waiting',{provider:'claude'})
  ],async view=>{
    for (const selected of [false,true]) {
      if (selected) await view.select(picker,'project:'+projectId)
      const turn=selected ? 'Codex · Studio' : 'Desktop · Codex'
      const checklist=selected ? '#7 · Codex · Studio' : 'Desktop · Codex · #7'
      const waiting=selected ? 'Claude Code · Studio' : 'Desktop · Claude Code'
      const turnRow=rowNodes(view,turn)
      assertOrder(turnRow,[textIs('0%'),textIs('≈ 3 min left'),bar(0),textIs(turn)])
      assert.ok(!turnRow.some(node=>node.type==='Text' && /Current turn/.test(textOf(node))))
      assert.ok(branchDetails(view,'branch-progress-details').some(lines=>lines.includes('Current turn ≈ 3 min left')))
      const noEta=rowNodes(view,checklist)
      assertOrder(noEta,[textIs('100% left'),bar(100),textIs(checklist)])
      assert.ok(!noEta.some(node=>node.type==='Text' && /ETA|≈/.test(textOf(node))))
      const noPercentage=rowNodes(view,waiting)
      assertOrder(noPercentage,[textIs('stacked'),textIs('Waiting on base'),bar(undefined),textIs(waiting)])
      assert.ok(!noPercentage.some(node=>node.type==='Text' && /\d+%/.test(textOf(node))))
      const details=branchDetails(view).find(lines=>lines.includes('Waiting for base branch parent-branch'))
      assert.ok(details?.includes('PR merge depends on base branch parent-branch'))
      assert.equal(view.find({type:'Text',text:'PR merge depends on base branch parent-branch'}),null)
    }
  })
})

test('switching dashboard scopes keeps equal progress values tied to the correct agent and details',async()=>{
  const branch='shared-branch'
  const agents=[{workspace:'alpha',duration:3,samples:6},{workspace:'beta',duration:8,samples:12}]
  const sessions=agents.map(({workspace,duration,samples})=>session(branch,workspace,{
    forecast:{observedAt:now,finishAt:now+duration*minute,percentRemaining:60,samples}
  }))
  await withDashboard(activity(),sessions,async view=>{
    for (const scope of ['all','project:'+projectId,'all']) {
      await view.select(picker,scope)
      for (const [index,{duration,samples}] of agents.entries()) {
        const provider='Codex '+(index+1)
        const attribution=scope==='all' ? 'Desktop · '+provider : provider+' · Studio'
        const row=rowNodes(view,attribution)
        const eta='≈ '+duration+' min left'
        assertOrder(row,[textIs(branch),textIs('40%'),textIs(eta),bar(40),textIs(attribution)])
        const disclosures=row.filter(node=>node.type==='Markdown').map(node=>String(node.props?.content))
        assert.equal(disclosures.length,1)
        assert.ok(disclosures[0].includes('Current turn '+eta))
        assert.deepEqual(disclosures[0].match(/<div>Based on \d+ comparable turns<\/div>/g),
          ['<div>Based on '+samples+' comparable turns</div>'])
      }
    }
  })
})

test('pausing preserves branch attribution without showing a stale turn ETA or percentage',async()=>{
  const branch='paused-turn'
  const paused=session(branch,'paused',{forecast:{observedAt:now,finishAt:now+3*minute,percentRemaining:60,samples:6}})
  await withDashboard(activity(),[paused],async view=>{
    for (const selected of [false,true]) {
      if (selected) await view.select(picker,'project:'+projectId)
      const attribution=selected ? 'Codex · Studio' : 'Desktop · Codex'
      const row=rowNodes(view,attribution)
      const status=(node:TreeSnapshot)=>textIs('Paused · ETA paused')(node) ||
        node.type==='Markdown' && />Paused · ETA paused<\/summary>/.test(String(node.props?.content))
      assert.ok(row.some(textIs(branch)))
      assert.equal(row.filter(status).length,1)
      assert.ok(!row.some(node=>node.type==='Progress' || node.type==='Text' && /\d+%|≈/.test(textOf(node))))
      assert.ok(!branchDetails(view).flat().some(line=>/comparable turns|Current turn ≈/.test(line)))
    }
  },'Paused')
})

test('current-turn waiting keeps its target in the disclosure and its visible status short',async()=>{
  const view=await mount(()=>compactEffort('waiting-turn','Codex · Studio',true,{},now))
  try {
    assert.equal(view.find({type:'Progress'}),null)
    const disclosure=view.find({type:'Markdown',testId:'branch-status-details'})
    assert.match(String(disclosure?.props.content),/>Waiting for agent to finish<\/summary>/)
    assert.deepEqual(branchDetails(view,'branch-status-details'),[['Current turn · Waiting for agent to finish']])
    assert.deepEqual(view.errors,[])
  } finally {await view.unmount()}
})
