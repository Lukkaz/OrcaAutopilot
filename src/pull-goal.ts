import { sourceTime } from './activity-time.ts'

export const goalHistoryLimit=60

// Interpolate into the existing bounded open and merged PR selections alongside activityPull.
export const pullGoalFields = `
  createdAt state isCrossRepository repository { nameWithOwner }
  goalIssue: closingIssuesReferences(first:1) { totalCount nodes {
    number repository { nameWithOwner } createdAt closedAt state stateReason
    subIssuesSummary { total } issueDependenciesSummary { blockedBy }
    closing: closedByPullRequestsReferences(first:1,includeClosedPrs:true) {
      totalCount nodes { number repository { nameWithOwner } }
    }
    changes: timelineItems(last:2,itemTypes:[CLOSED_EVENT,REOPENED_EVENT]) {
      pageInfo { hasPreviousPage } nodes { __typename ... on ClosedEvent {
        closer { __typename ... on PullRequest { number repository { nameWithOwner } } }
      } }
    }
  } }`

const hour = 3_600_000, day = 24 * hour
type Row = Record<string, unknown>
function row(value:unknown):Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}
function onlyNode(value:unknown) {
  const {totalCount,nodes}=row(value)
  if (totalCount===1 && Array.isArray(nodes) && nodes.length===1) return row(nodes[0])
}
function issueChanges(issue:Row) {
  const {nodes,pageInfo}=row(issue.changes)
  if (row(pageInfo).hasPreviousPage===false && Array.isArray(nodes)) return nodes
}
function identity(value:Row, repository:string) {
  const name=row(value.repository).nameWithOwner, number=value.number
  if (typeof name==='string' && name.toLowerCase()===repository &&
      typeof number==='number' && Number.isSafeInteger(number) && number>0) return number
}
function linked(value:unknown, repository:string, base:string) {
  const pr=row(value), issue=onlyNode(pr.goalIssue)
  const prNumber=identity(pr,repository), issueNumber=issue && identity(issue,repository)
  if (!prNumber || !issue || !issueNumber || issueNumber===prNumber || pr.baseRefName!==base ||
      pr.isCrossRepository!==false || row(issue.subIssuesSummary).total!==0 ||
      row(issue.issueDependenciesSummary).blockedBy!==0 || identity(onlyNode(issue.closing) ?? {},repository)!==prNumber) return
  const opened=sourceTime(pr.createdAt), started=sourceTime(issue.createdAt)
  if (opened===undefined || started===undefined || opened<started) return
  return {pr,issue,prNumber,issueNumber,opened,started}
}

/** Calendar-time model of the whole issue from creation through completed closure.
 * eligible is the caller's positive verification of a usable response, PR checks, review and merge state.
 * The ETA bounds span all comparable successful outcomes still outstanding at the candidate
 * PR's age. This small historical range is not a calibrated prediction interval.
 * Percentage measures modeled elapsed time; GitHub does not measure the fraction of coding steps done.
 */
export function pullGoalForecast(repository:string, defaultBranch:string, rawOpenPr:unknown, rawMergedNodes:unknown,
  observedAt:number, eligible:boolean) {
  if (eligible!==true || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !defaultBranch ||
      !Number.isSafeInteger(observedAt) || !Array.isArray(rawMergedNodes) || rawMergedNodes.length>goalHistoryLimit) return
  const repo=repository.toLowerCase()
  const current=linked(rawOpenPr,repo,defaultBranch)
  if (!current) return
  const {pr,issue,started,opened}=current
  const updated=sourceTime(pr.updatedAt)
  if (pr.state!=='OPEN' || pr.mergedAt!==null || issue.state!=='OPEN' || issue.stateReason!==null ||
      issue.closedAt!==null || issueChanges(issue)?.length!==0 ||
      updated===undefined || updated<opened || updated>observedAt || observedAt-updated>day ||
      observedAt-opened>7*day || observedAt-started>30*day) return
  const elapsed=observedAt-opened
  // Treat sub-hour intake differences as noise. Exclude issues whose pre-PR wait differs by
  // more than a factor of four so a long backlog cannot stand in for rapid same-day work.
  const lead=Math.max(hour,opened-started)
  const durations:number[]=[]
  const pulls=new Set([current.prNumber]), issues=new Set([current.issueNumber])
  let comparable=0
  for (const raw of rawMergedNodes) {
    const past=linked(raw,repo,defaultBranch)
    if (!past || past.pr.state!=='MERGED' || past.issue.state!=='CLOSED' || past.issue.stateReason!=='COMPLETED') continue
    const changes=issueChanges(past.issue)
    if (changes?.length!==1) continue
    const event=row(changes[0]), closer=row(event.closer)
    if (event.__typename!=='ClosedEvent' || closer.__typename!=='PullRequest' || identity(closer,repo)!==past.prNumber) continue
    if (pulls.has(past.prNumber) || issues.has(past.issueNumber)) return
    pulls.add(past.prNumber)
    issues.add(past.issueNumber)
    const merged=sourceTime(past.pr.mergedAt), closed=sourceTime(past.issue.closedAt)
    if (merged===undefined || closed===undefined || merged<past.opened || closed<merged ||
        closed>observedAt || observedAt-closed>30*day) continue
    const pastLead=Math.max(hour,past.opened-past.started)
    if (pastLead<lead/4 || pastLead>lead*4) continue
    comparable++
    const duration=closed-past.opened
    if (duration>elapsed) durations.push(duration)
  }
  // Avoid extrapolating a long-running PR from an isolated success in the extreme tail.
  if (durations.length<3 || durations.length<comparable/4) return
  durations.sort((a,b)=>a-b)
  const middle=(durations.length-1)/2
  const eta=opened+Math.round((durations[Math.floor(middle)]+durations[Math.ceil(middle)])/2)
  const etaLow=opened+durations[0], etaHigh=opened+durations[durations.length-1]
  if (etaHigh-observedAt>7*day) return
  return {percentComplete:Math.floor(100*(observedAt-started)/(eta-started)),eta,etaLow,etaHigh,samples:durations.length}
}
