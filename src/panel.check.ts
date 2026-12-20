import { defineCheck } from 'orca/testing'
import type { DashboardTask, Overview } from './protocol'
import type { RepositoryActivity } from './repository-activity'

const observedAt=Date.now()
const repository='studio/build-tools'
const activity:RepositoryActivity={repository,base:'main',observedAt,partial:false,
  pulls:[{number:144,title:'Restore build cache on Windows',url:'https://github.com/'+repository+'/pull/144',author:'mira',
    head:'a'.repeat(40),base:'main',draft:false,merged:false,review:'REVIEW_REQUIRED',checks:'SUCCESS',issues:[82],overlaps:[145]},
    {number:145,title:'Update runner image',url:'https://github.com/'+repository+'/pull/145',author:'dan',
      head:'b'.repeat(40),base:'main',draft:false,merged:false,review:'NONE',checks:'PENDING',issues:[],overlaps:[144]}],
  issues:[{number:42,title:'Resume interrupted builds',url:'https://github.com/'+repository+'/issues/42',assignees:['mira'],
    labels:[],subIssues:{completed:2,total:8}},
    {number:82,title:'Restore Windows cache',url:'https://github.com/'+repository+'/issues/82',assignees:['mira'],labels:['taken']}]}
const issues:DashboardTask[]=[
  {id:'issue-42',issue:'#42',title:'Resume interrupted builds',stage:'active',state:'IMPLEMENTING',role:'author',agent:'codex',execution:'execution-42',
    effort:{completedUnits:5,remainingUnits:3,percentRemaining:38,observedAt:observedAt-2*60_000},eta:observedAt+4*60_000,
    validation:'Executor checkpoint received.',retries:0,dependencies:[],actions:[],activity:[]},
  {id:'issue-39',issue:'#39',title:'Stream deployment logs',stage:'review',state:'REVIEWING',role:'reviewer',
    validation:'Reviewing the published head.',retries:0,dependencies:[],actions:[],activity:[]},
  {id:'issue-34',issue:'#34',title:'Index the build manifest',stage:'complete',state:'Merged',
    validation:'GitHub confirmed the merge.',retries:0,dependencies:[],actions:[],activity:[]}
]
const preview:Overview={observedAt,partial:false,projects:[{
  projectId:'tools',repository:'studio/build-tools',policy:{base:'main',branchProtection:'enabled',mode:'assisted'},
  tasks:issues,claims:[{issue:42,installation:'workstation-2',developer:'Mira',execution:'execution-42',branch:'feat/resume-builds',
    heartbeatAt:observedAt,expiresAt:observedAt+10*60_000}],
  stations:[{id:'workstation-2',name:'Studio desktop',assigned:1,at:observedAt-60_000,branches:[
    {branch:'fix/runner-image',provider:'claude'},{branch:'fix/windows-cache',provider:'codex'}]}],
  sources:{tasks:'current',claims:'current',stations:'current'}
}]}

export default defineCheck({
  fresh: {},
  compactTeam:{requests:{
    'dashboard.inventory':{projects:[
      {id:'tools',name:'Build tools',kind:'git',local:true,hidden:false,workspaces:3,working:0,waiting:0,partial:false},
      {id:'web',name:'Studio web',kind:'git',local:true,hidden:false,workspaces:2,working:1,waiting:0,partial:false}],
      nativeSessions:[{projectId:'web',workspaceId:'web-nav',workspaceName:'Navigation',branch:'feat/keyboard-nav',local:true,
        title:'Keyboard navigation',provider:'codex',state:'working',terminalId:'web-terminal',
        forecast:{percentRemaining:25,finishAt:observedAt+120_000,observedAt,samples:8}}],localStation:{name:'Studio laptop',at:observedAt},partial:false},
    'dashboard.get':{revision:observedAt,repositoryId:null,repositories:[],onboarded:false,mode:'observe',status:'Idle',
      settingsEditable:false,readiness:[],permissions:[],modes:[],controls:[],tasks:[],activity:[],audit:[]},
    'dashboard.overview':{...preview,projects:[
      {...preview.projects[0],tasks:issues.map((task,i)=>({...task,activityAt:observedAt-(i+2)*60_000})),repositoryActivity:activity},
      {projectId:'web',repository:'studio/web',observationOnly:true,tasks:[],claims:[],localInstallation:'studio-laptop',localNameShared:true,
        stations:[{id:'studio-laptop',name:'Studio laptop',at:observedAt,assigned:1}],
        sources:{tasks:'unavailable',claims:'unavailable',stations:'unavailable'},repositoryActivityStatus:'current',
        repositoryActivity:{repository:'studio/web',base:'main',observedAt,partial:false,pulls:[
          {number:21,title:'Keyboard navigation',base:'main',head:'c'.repeat(40),headRepository:'studio/web',headRefName:'feat/keyboard-nav',
            branchIssue:16,issues:[16],author:'alex',url:'https://github.com/studio/web/pull/21',draft:true,merged:false,checks:'PENDING',
            review:'NONE',goalForecast:{percentComplete:11,eta:observedAt+18*60_000,etaLow:observedAt+9*60_000,etaHigh:observedAt+42*60_000,samples:8}}],
          issues:[
          {number:16,title:'Keyboard navigation',url:'https://github.com/studio/web/issues/16',assignees:['alex'],labels:['accessibility'],updatedAt:observedAt-60_000}]}}
    ]}
  }},
  agentEstimate:{requests:{
    'dashboard.inventory':{projects:[{id:'tools',name:'Build tools',kind:'git',local:true,hidden:false,workspaces:3,
      working:1,waiting:0,partial:false}],partial:false},
    'dashboard.get':{revision:observedAt,repositoryId:null,repositories:[],onboarded:false,mode:'observe',
      settingsEditable:false,status:'Idle',readiness:[],permissions:[],modes:[],controls:[],tasks:[],activity:[],audit:[]},
    'dashboard.overview':preview,
    'dashboard.repositoryActivity':activity
  }},
  studioRepository:{requests:{
    'dashboard.workspaceProject':'tools',
    'dashboard.inventory':{projects:[{id:'tools',name:'Build tools',kind:'git',local:true,hidden:false,workspaces:3,
      working:1,waiting:0,partial:false}],partial:false},
    'dashboard.get':{revision:observedAt,repositoryId:null,repositories:[],onboarded:false,mode:'observe',settingsEditable:false,status:'Idle',
      readiness:[],permissions:[],modes:[],controls:[],tasks:[],activity:[],audit:[]},
    'dashboard.overview':{...preview,projects:[{...preview.projects[0],tasks:[],claims:[],stations:[],repositoryActivity:activity,repositoryActivityStatus:'current'}]},
    'dashboard.repositoryActivity':{
      ...activity,openIssueTotal:2,openPullTotal:2,mergedPullTotal:42,
      completionHistory:{periodDays:28,previous:18,recent:5},
      issues:activity.issues.map(issue=>({...issue,updatedAt:observedAt,blockedBy:[]})),
      pulls:activity.pulls.map(pr=>({...pr,updatedAt:observedAt})),
      closedIssues:[{number:24,title:'Restore Linux tests',url:'https://github.com/'+repository+'/issues/24',
        labels:[],assignees:[],completedGoal:true,closedAt:observedAt-60_000}]
    }
  }},
  allProjects: {results:{
    'project.list': {projects:[
      {id:'tools', name:'Developer tools', kind:'git', hostId:'local', path:'/projects/tools'},
      {id:'notes', name:'Team notes', kind:'folder', hostId:'local', path:'/projects/notes'},
      {id:'server', name:'Build server', kind:'git', hostId:'ssh:build', path:'/projects/server', hidden:true}
    ], truncated:false},
    'workspace.list': {workspaces:[{id:'tools-main',projectId:'tools',name:'main',kind:'worktree',
      branch:'main',path:'/projects/tools',hostId:'local'}],truncated:false},
    'agents.list': {agents:[{terminalId:'terminal-tools',title:'Documentation',agent:'codex',state:'working',
      stateStartedAt:10,task:{title:'Update contributor guide'}}]}
  }}
})
