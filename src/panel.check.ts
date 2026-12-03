import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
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
