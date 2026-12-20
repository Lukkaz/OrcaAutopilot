import { atom, Badge, Box, Button, Heading, Input, Link, read, Row, set, Stack, Text, type Tone } from 'orca'
import { buildHomeData, type HomeData, type HomeEvent } from './home-data'
import type { RepositoryActivity } from './repository-activity'
import type { RepositoryWork } from './repository-work'

type Plan = {scope:string; expanded:boolean; date:string}
const plan=atom<Plan|null>(null)
export function resetDelivery() {
  if (read(plan)) set(plan,null)
}

function deliveryScope(projectId:string,activity:RepositoryActivity) {
  const {issuePage,mergedPage}=activity
  const identity=issuePage ?? mergedPage
  const verified=!!identity?.viewerId?.trim() && !!identity.repositoryId?.trim() &&
    (!issuePage || !mergedPage || (issuePage.viewerId===mergedPage.viewerId && issuePage.repositoryId===mergedPage.repositoryId))
  return {verified,scope:JSON.stringify([projectId,activity.repository.toLowerCase(),
    verified ? identity?.repositoryId : null,verified ? identity?.viewerId : null])}
}

// Compare against the owner of the saved plan even if a failed read cleared
// the last repository snapshot. A mismatch permanently retires that plan.
export function acceptDelivery(projectId:string,activity:RepositoryActivity) {
  const saved=read(plan)
  if (!saved) return
  const {scope,verified}=deliveryScope(projectId,activity)
  if (!verified || saved.scope!==scope) resetDelivery()
}

const outcomes:Record<HomeEvent['kind'],string>={
  'issue-completed':'Completed issue','issue-closed':'Closed issue','pr-merged':'Merged PR',
  'pr-closed':'Closed PR without merge','issue-open':'Updated open issue','pr-open':'Updated open PR'
}
const risks:Record<HomeData['forecast']['risk'],[string,Tone]>={
  overdue:['Deadline passed','danger'],high:['High risk','danger'],possible:['At risk','warning'],
  low:['Low risk','success'],unknown:['Risk unknown','neutral']
}
const messages:Record<Exclude<HomeData['forecast']['state'],'estimated'>,string>={
  empty:'No open issues remain.',blocked:'Resolve dependencies before estimating completion.',
  incomplete:'A completion range needs the full issue list, dependencies and recent history.',
  insufficient:'Too few completed issues to estimate a finish date.',
  stale:'Refresh to update the completion range.',unavailable:'Issue history unavailable.'
}

function deadline(text:string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return
  const end=Date.parse(text+'T23:59:59.999Z')
  if (Number.isFinite(end) && new Date(end).toISOString().slice(0,10)===text) return end
}
function stamp(ms:number|undefined) {
  if (ms===undefined || !Number.isFinite(new Date(ms).valueOf())) return 'Time unknown'
  const iso=new Date(ms).toISOString()
  return iso.slice(0,10)+' '+iso.slice(11,16)+' UTC'
}

const dates=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
function finishRange(start:number,end:number) {
  return dates.formatRange(start,end).replace(/[\u2009\u202f]/g,' ')
}

// Keep the timestamp honest across quiet scans. The panel otherwise ignores
// clock-only updates, even when a previously fresh snapshot becomes stale.
export function deliveryChanged(activity:RepositoryActivity,from:number,now:number) {
  const due=deadline(read(plan)?.date ?? '')
  return (due!==undefined && from<due && due<=now) ||
    buildHomeData(activity,from).stale!==buildHomeData(activity,now).stale
}

function eventRow(event:HomeEvent,repository:string) {
  const issue=event.kind.startsWith('issue-')
  const label=outcomes[event.kind]+' #'+event.number
  const url='https://github.com/'+repository+'/'+(issue?'issues':'pull')+'/'+event.number
  const safe=/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository) && !/\/\.{1,2}$/.test(repository) &&
    Number.isSafeInteger(event.number) && event.number>0 && event.url?.toLowerCase()===url.toLowerCase()
  return <Stack gap="none" key={String(event.number)}>
    <Row gap="xs" align="center" wrap>
      {safe ? <Link href={url}>{label}</Link> : <Text weight="medium">{label}</Text>}
      <Text size="xs" muted>{stamp(event.at)}</Text>
    </Row>
    <Text size="sm" truncate>{event.title}</Text>
  </Stack>
}

export function deliveryHome(projectId:string,work:RepositoryWork) {
  const activity=work.unavailable ? undefined : work.sources[0]?.activity
  if (!activity) return <Text muted size="sm">{work.loading || !work.unavailable ?
    'Reading project delivery…' : 'Delivery unavailable. Check the GitHub connection and refresh.'}</Text>
  // Preserve the user-entered date across failed reads without letting an
  // account change or a same-name replacement inherit it after a gap.
  const {scope,verified}=deliveryScope(projectId,activity)
  const saved=read(plan)
  const current:Plan=saved?.scope===scope ? saved : {scope,date:'',expanded:false}
  const due=verified ? deadline(current.date) : undefined
  const invalid=!!current.date && due===undefined
  const now=Date.now()
  const data=buildHomeData(activity,now,due)
  const forecast=data.forecast
  const [risk,tone]=risks[forecast.risk]
  const history=activity.completionHistory
  const blocked=activity.issues.filter(i=>i.blockedBy?.length)
  const recent=data.events.filter(event=>!event.kind.endsWith('-open')).slice(0,4)
  const knownEmpty=data.openIssues===0 && data.openPulls===0 && data.mergedPulls===0
  const counts=[
    data.openIssues===undefined ? 'Issues unknown' : data.openIssues+(data.openIssues===1?' open issue':' open issues'),
    data.openPulls===undefined ? 'PRs unknown' : data.openPulls+(data.openPulls===1?' open PR':' open PRs')
  ]
  return <Box key={'delivery-'+projectId} gap="xs" padding="sm" border radius="md">
    <Row align="center" justify="between" gap="xs" wrap>
      <Heading level={2}>Delivery</Heading>
      {data.stale ? <Badge tone="warning">Stale snapshot</Badge> : data.incomplete ?
        <Badge tone="warning">Partial snapshot</Badge> : null}
      <Button variant="ghost" size="xs" onPress={()=>set(plan,{...current,expanded:!current.expanded})}>
        {current.expanded?'Hide details':'Delivery details'}
      </Button>
    </Row>
    <Text size="xs" muted>{data.repository+' · '+stamp(data.observedAt)}</Text>
    <Text weight="medium">{counts.join(' · ')}</Text>
    {history && <Text size="sm">{forecast.samples+(forecast.samples===1?' issue':' issues')+' completed in '+forecast.periodDays+' days'}</Text>}
    {(current.expanded ? blocked : blocked.slice(0,2)).map(issue=>{
      const ids=issue.blockedBy!
      const visible=current.expanded ? ids : ids.slice(0,3)
      return <Text key={'blocked-'+issue.number} tone="warning" size="sm">
        {'#'+issue.number+' blocked by '+visible.map(n=>'#'+n).join(', ')+
          (ids.length>visible.length?' · +'+(ids.length-visible.length)+' more':'')+
          (issue.blockersPartial?' · Partial list':'')}
      </Text>
    })}
    {!current.expanded && blocked.length>2 && <Text size="xs" muted>{(blocked.length-2)+' more blocked in details'}</Text>}
    <Text size="sm">{forecast.state==='estimated' ? 'Issue forecast · '+finishRange(forecast.earliestMs!,forecast.latestMs!)+' UTC' :
      messages[forecast.state]}</Text>
    {due!==undefined && forecast.state!=='empty' && <Row gap="xs" align="center" wrap>
      <Badge tone={tone}>{risk}</Badge><Text size="xs">{'Due '+current.date+' UTC'}</Text>
    </Row>}
    {recent.length>0 ? eventRow(recent[0],data.repository) :
      !data.events.length && <Text muted size="sm">{knownEmpty && !data.incomplete && !data.stale ?
        'No issues or pull requests in this snapshot.' : 'No recent outcomes available.'}</Text>}
    {current.expanded && <Stack gap="sm">
      {verified ? <>
        <Input label="Deadline (UTC)" placeholder="YYYY-MM-DD" value={current.date} maxLength={10} invalid={invalid}
          onChange={date=>set(plan,{...current,date})}/>
        {invalid && <Text size="xs" tone="warning">Enter a valid date in YYYY-MM-DD format.</Text>}
        <Text size="xs" muted>Uses the end of the day in UTC. Cleared when you switch projects.</Text>
      </> : <Text size="xs" muted>Refresh to verify the repository and account before comparing a deadline.</Text>}
      <Text size="sm">{history ? 'Completed per 14 days · '+history.previous+' previous · '+history.recent+' latest' :
        'The full completion history is unavailable.'}</Text>
      <Text muted size="xs">{forecast.assumptions}</Text>
      {data.mergedPulls!==undefined && <Text weight="medium">{'Merged PRs · '+data.mergedPulls+' total'}</Text>}
      {recent.slice(1).map(event=>eventRow(event,data.repository))}
      {data.events.filter(event=>event.kind.endsWith('-open')).slice(0,3).map(event=>eventRow(event,data.repository))}
    </Stack>}
  </Box>
}
