import { atom, Badge, Box, Button, env, Heading, Link, List, ListItem, read, Row, set, Stack, Text, type Tone } from 'orca'
import { latestTime, sourceTime } from './activity-time'
import {roughDuration} from './forecast-display'
import type { DashboardSnapshot, TaskStage } from './protocol'
import type { RepositoryActivity } from './repository-activity'
import { pullState } from './repository-work'

type Entry = {
  key:string; title:string; status:string; tone:Tone; at?:number
  ref:string; href?:string; audit?:true; forecastEvidence?:string
}
const pageSize=6
const paging=atom<{repository:string; page:number} | null>(null)
const taskTone:Record<TaskStage,Tone>={queue:'neutral',active:'accent',review:'warning',ci:'accent',merge:'accent',blocked:'danger',complete:'success'}

function scopedDashboard(repository:string, data:DashboardSnapshot | null) {
  if (!data?.onboarded || !data.repositoryId || (data.issueRepository && data.issueRepository.projectId!==data.repositoryId)) return null
  const origins=[data.observedRepository,data.issueRepository?.fullName,
    data.readiness.find(item=>item.label==='GitHub origin' && item.ready)?.detail].filter(origin=>origin!==undefined)
  return origins.length && origins.every(origin=>origin.toLowerCase()===repository) ? data : null
}

const auditTitles:Record<string,string>={
  start:'Scheduler started', pause:'Scheduler paused', emergencyStop:'Emergency stop completed',
  finishOnboarding:'Project setup completed', setMode:'Automation mode changed'
}

function entries(repository:string, activity:RepositoryActivity | undefined, data:DashboardSnapshot | null) {
  const rows=new Map<string,Entry>()
  const prefix='https://github.com/'+repository+'/'
  function add(row:Entry) {
    const previous=rows.get(row.key)
    if (!previous || (row.at ?? -Infinity)>=(previous.at ?? -Infinity)) rows.set(row.key,row)
  }
  function item(path:'issues'|'pull', item:RepositoryActivity['issues'][number] | RepositoryActivity['pulls'][number], status:string, tone:Tone) {
    if (!Number.isSafeInteger(item.number) || item.number<=0) return
    const key=path+'/'+item.number
    const href=prefix+key
    if (item.url && item.url.toLowerCase()!==href) return
    const ref=(path==='pull'?'PR #':'Issue #')+item.number
    let forecastEvidence:string|undefined
    if ('goalForecast' in item && item.goalForecast && activity) {
      const {samples,etaLow,etaHigh}=item.goalForecast
      if (etaLow && etaHigh) {
        const minutes=(time:number)=>Math.ceil((time-activity.observedAt)/60_000)
        forecastEvidence=samples+' comparable completed issues took '+minutes(etaLow)+'–'+minutes(etaHigh)+' more min from the observed PR age.'
      }
    }
    add({key,ref,href,forecastEvidence,title:item.title || ref,status,tone,at:latestTime(item.updatedAt)})
  }
  if (activity) {
    for (const issue of activity.issues) item('issues',issue,'Open','neutral')
    for (const issue of activity.closedIssues ?? []) item('issues',issue,'Closed','neutral')
    for (const pr of activity.pulls) {
      const {label,priority}=pullState(pr)
      item('pull',pr,label,pr.merged?'success':priority<=0?'danger':priority===1?'warning':'accent')
    }
    for (const pr of activity.closedPulls ?? []) item('pull',pr,pr.merged?'Merged':'Closed',pr.merged?'success':'neutral')
  }
  for (const task of data?.tasks ?? []) {
    if (!/^#[1-9]\d*$/.test(task.issue) || !Number.isSafeInteger(Number(task.issue.slice(1)))) continue
    const path='issues/'+task.issue.slice(1)
    const at=latestTime(task.activityAt)
    const status=task.state===task.state.toUpperCase()
      ? task.state.slice(0,1)+task.state.slice(1).toLowerCase().replace(/_/g,' ') : task.state
    add({key:'task/'+path,title:task.title || 'Task '+task.issue,status:status || 'State unknown',tone:taskTone[task.stage],
      ref:'Task '+task.issue,href:prefix+path,at})
  }
  // A ready-issue projection can repeat the same GitHub update as a managed task.
  for (const task of rows.values()) {
    if (!task.key.startsWith('task/')) continue
    const issueKey=task.key.slice(5)
    if (rows.has(issueKey) && rows.get(issueKey)?.at===task.at) rows.delete(issueKey)
  }
  // The local project audit is newest first. Setup binds its profile to the observed origin.
  for (const line of data?.audit ?? []) {
    // Additional fields contain diagnostics. The first field after the timestamp names the action.
    const [instant,action]=line.split(' · ',2)
    const note=action?.trim()
    if (note==='selectRepository' || note==='Project selected') continue
    const at=sourceTime(instant)
    if (at!==undefined && note) {
      const issue=/^(?:Created issue|queue|pause|cancel|retry|review|approve) #([1-9]\d*)$/.exec(note)
      const number=issue && Number.isSafeInteger(Number(issue[1])) ? issue[1] : undefined
      const title=Object.hasOwn(auditTitles,note) ? auditTitles[note] : note.charAt(0).toUpperCase()+note.slice(1)
      add({key:'audit/'+at+'/'+note,title,status:'Recorded',tone:'neutral',at,audit:true,
        ref:number?'Issue #'+number:'Project log',href:number ? prefix+'issues/'+number : undefined})
    }
    if (note==='finishOnboarding') break
  }
  return [...rows.values()].sort((a,b)=>(b.at ?? -Infinity)-(a.at ?? -Infinity) || a.key.localeCompare(b.key,'en'))
}

export function projectActivity(repository:string | undefined, activity:RepositoryActivity | undefined, data:DashboardSnapshot | null,
    options:{loading?:boolean; unavailable?:boolean | string}={}) {
  const valid=repository && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository) && !/\/(?:\.|\.\.)$/.test(repository)
  const scope=valid ? repository.toLowerCase() : ''
  const github=scope && activity?.repository.toLowerCase()===scope ? activity : undefined
  const dashboard=scope ? scopedDashboard(scope,data) : null
  const checkpoint=github?.checkpointAccuracy
  const accuracy=github?.prePrAccuracy, latest=accuracy?.latest
  const rows=entries(scope,github,dashboard)
  const pages=Math.ceil(rows.length/pageSize)
  const saved=read(paging)
  const page=saved?.repository===scope ? Math.max(0,Math.min(saved.page,pages-1)) : 0
  const format=new Intl.DateTimeFormat(env.locale,{dateStyle:'medium',timeStyle:'short'})
  const notice=options.unavailable && github ? 'Latest repository read unavailable. Showing the last observation.' :
    options.unavailable ? 'Repository activity unavailable.' : options.loading ? 'Reading repository activity…' :
    !github ? 'Repository activity unavailable.' : undefined
  return <Stack gap="sm">
    <Stack gap="xs"><Heading level={2}>Project activity</Heading>{valid && <Text muted size="xs">{repository}</Text>}</Stack>
    {github?.pulls.some(pr=>pr.goalForecast) && <Text muted size="sm">A modeled branch percentage estimates the share of time remaining from issue creation to closure. The ETA uses comparable issues closed by merged PRs in this repository.</Text>}
    {notice && <Text muted size="sm">{notice}</Text>}
    {github?.prePrTrackingUnavailable && <Text size="xs" muted>Pre-PR prediction history is unavailable on this workstation.</Text>}
    {checkpoint && <Stack gap="xs"><Text size="sm" weight="semibold">Issue ETA at 20�40 minutes after PR opening</Text>
      <Text size="xs" muted>{checkpoint.issued+' estimates across '+checkpoint.observed+' observed PRs � '+checkpoint.scored+' scored'+
        (checkpoint.medianErrorMinutes===undefined ? '' : ' � median absolute error '+checkpoint.medianErrorMinutes+' min')+
        (checkpoint.intervals ? ' � '+checkpoint.inside+'/'+checkpoint.intervals+' within historical range (median width '+checkpoint.medianWidthMinutes+' min)' : '')}</Text>
    </Stack>}
    {accuracy && <Stack gap="xs"><Text size="sm" weight="semibold">Pre-PR estimate accuracy</Text>
      <Text size="xs" muted>{accuracy.pending+' pending · '+accuracy.completed+' scored'+
        (accuracy.medianErrorMs!==undefined ? ' · median absolute error '+roughDuration(accuracy.medianErrorMs) : '')}</Text>
      {latest?.closedAt && <Text size="xs" muted>{'Issue #'+latest.issue+' · '+latest.branch+' · predicted '+
        format.format(latest.eta)+' · completed '+format.format(latest.closedAt)+' · '+
        (latest.closedAt===latest.eta ? 'on time' : roughDuration(latest.closedAt-latest.eta)+(latest.closedAt<latest.eta ? ' early' : ' late'))}</Text>}
    </Stack>}
    {!!rows.length && <List label="Observed project activity">{rows.slice(page*pageSize,(page+1)*pageSize).map(row=>
      <ListItem key={row.key}><Stack gap="xs">
        <Row align="start" gap="sm">
          <Box grow minWidth={0}><Text size="sm" weight="semibold">{row.title}</Text></Box>
          <Box shrink={false}><Badge tone={row.tone}>{row.status}</Badge></Box>
        </Row>
        <Row gap="sm" wrap align="center">
          {row.href ? <Link href={row.href}>{row.ref}</Link> : <Text muted size="xs">{row.ref}</Text>}
          <Text muted size="xs">{row.at===undefined ? 'Update time unavailable' : (row.audit?'':'Updated ')+format.format(row.at)}</Text>
        </Row>
        {row.forecastEvidence && <Text size="xs" muted>{row.forecastEvidence}</Text>}
      </Stack></ListItem>
    )}</List>}
    {!rows.length && github && !options.loading && !options.unavailable && <Text muted size="sm">No project activity observed.</Text>}
    {pages>1 && <Row justify="between" align="center">
      <Button size="xs" variant="ghost" disabled={page===0} onPress={()=>set(paging,{repository:scope,page:page-1})}>Newer</Button>
      <Text muted size="xs">{page+1} / {pages}</Text>
      <Button size="xs" variant="ghost" disabled={page+1===pages} onPress={()=>set(paging,{repository:scope,page:page+1})}>Older</Button>
    </Row>}
  </Stack>
}
