import type { EffortEstimate, EffortState } from './effort'
import type { RepositoryActivity } from './repository-activity'

export interface RepositoryCollectionResult {
  scanned:number
  remoteDeleted:number
  localDeleted:number
  retained:number
  partial:boolean
}

export type CollectionStatus = 'enrolled'|'complete'|'partial'|'unavailable'|'stopped'|'permissionRequired'
export type CollectionReceipt = Readonly<RepositoryCollectionResult & {at:number; projectKey?:string; status:CollectionStatus}>

export type ReportedEffort = Omit<EffortEstimate, 'assignment'>
export type TaskAction = 'queue' | 'pause' | 'cancel' | 'retry' | 'review' | 'approve'
export type AutomationMode = 'observe' | 'assisted' | 'automatic'
export type TaskStage = 'queue' | 'active' | 'review' | 'ci' | 'merge' | 'blocked' | 'complete'
export type DashboardAction =
  | { type: 'selectRepository'; repositoryId: string }
  | { type: 'finishOnboarding' | 'start' | 'pause' }
  | { type:'emergencyStop'; projectId?:string }
  | { type: 'setPresence'; enabled: boolean; shareName?: string; shareBranches?: boolean; publicAccount?:string; repository: TaskRepository }
  | { type: 'setMode'; mode: AutomationMode }
  | { type: 'task'; taskId: string; action: Exclude<TaskAction, 'approve'> }
  | { type: 'task'; taskId: string; action: 'approve'; expectedHead: string; repository: TaskRepository }

export type TaskRepository = { projectId: string; fullName: string; nodeId: string }
export type OperatorKind = 'createIssue' | 'designate' | 'readiness' | 'mode' | 'start' | 'pause' | 'sync' | 'finishOnboarding' | 'presence'
export type OperatorIntent = { kind: OperatorKind; repository: TaskRepository; binding: string; token: string; expiresAt: number }
export type OperatorConfirmation = { intent: OperatorIntent; mode?: AutomationMode; enabled?: boolean; shareName?: string; shareBranches?: boolean; publicAccount?:string }
export type IssueSelection = { repository: TaskRepository; issueNumber: number }
export type IssuePreview = { issueNumber: number; title: string; body: string; digest: string; readyLabel: string; maintainer: string; alreadyDesignated: boolean }
export type NewIssue = { repository: TaskRepository; title: string; body: string }

export type Ownership = { issue: number; installation: string; developer: string; execution: string; heartbeatAt: number; expiresAt: number; branch?: string }

export interface DashboardTask {
  activityAt?: number
  /** Public GitHub claim execution ID. The private per-role assignment ID stays in the worker. */
  execution?: string
  /** Exact local host receipt for the active role. The ordinary workspace field still opens the implementation tree. */
  nativeSession?: {workspace:string; terminal:string; branch?:string}
  effort?: ReportedEffort
  effortState?: EffortState
  /** Estimated finish of the current assignment, in Unix milliseconds. */
  eta?: number
  journal?: true
  role?: 'author' | 'reviewer'
  id: string
  title: string
  issue: string
  stage: TaskStage
  state: string
  agent?: string
  workspace?: string
  head?: string
  pr?: string
  dependencies: string[]
  validation: string
  retries: number
  activity: string[]
  actions: TaskAction[]
}

export type TurnForecast = {percentRemaining:number; finishAt:number; observedAt:number; samples:number}
export type StationBranch = {branch:string; provider:string; agentKey?:string; dispatchedTask?:true; forecast?:TurnForecast; issue?:number; state?:'waiting'|'blocked';
  unavailable?:'insufficient-history'|'insufficient-tail'}
export type Station = { id: string; at: number; assigned: number; workingAgents?:number; name?: string; branches?: StationBranch[]; branchesPartial?: true }
export type SourceStatus = 'current' | 'partial' | 'unavailable'
export type StationMembership = {observedAt:number; complete:boolean}
export interface OverviewProject {
  workTasksComplete?:boolean
  waitingIssues?:number
  registeredOrigin?: true
  observationOnly?: true
  /** One transport copy per origin. Visible clones share the repository activity and its status. */
  repositoryActivity?: RepositoryActivity
  repositoryActivityStatus?: SourceStatus
  policy?: {branchProtection:'enabled'|'disabled'|'unknown'; mode:AutomationMode; base:string}
  localInstallation?: string
  localNameShared?: true
  projectId: string
  repository: string
  tasks: DashboardTask[]
  claims: Ownership[]
  stations: Station[]
  stationMembership?: StationMembership
  sources: Record<'tasks' | 'claims' | 'stations', SourceStatus>
}
export interface Overview { observedAt: number; partial: boolean; projects: OverviewProject[] }
export type NativeSession = {
  agentKey?: string
  projectId: string
  workspaceId: string
  workspaceName: string
  dispatchedTask?:true
  linkedIssue?: {repository:string;number:number}
  linkedPR?: number
  branch?: string
  title: string | null
  local: boolean | null
  provider: string
  state: 'working' | 'waiting' | 'blocked' | 'done'
  terminalId: string | null
  forecast?: TurnForecast
  forecastRange?: {etaLow:number;etaHigh:number}
  forecastUnavailable?: 'insufficient-history' | 'insufficient-tail'
}

export type SharedWorkspaces = {count:number | null; branches:string[]}

export type ProjectInventory = {
  localStation?: {name:string; at:number}
  projects: {
    id: string
    name: string
    kind: 'git' | 'folder'
    sharedServer?: string
    pickerServer?: string
    folderLabel?: string
    pickerAliasOf?: string
    readOnly?: true
    local: boolean
    hidden: boolean
    workspaces: number | null
    workspaceLabels?: string[]
    localWorking?:number
    working: number | null
    waiting: number | null
    partial: boolean
  }[]
  partial: boolean
  nativeSessions?: NativeSession[]
  nativeSessionsPartial?: boolean
  directoryPartial?: boolean
}

export interface DashboardSnapshot {
  workTasksComplete?:boolean
  waitingIssues?:number
  observedRepository?: string
  discoveryAt?: number
  presence?: { target: TaskRepository; enabled: boolean; shareName?: boolean; shareBranches?: boolean; publicDecision?:{account:string;pending:boolean}; status: 'waiting' | 'reported' | 'unavailable'; rows: Station[]; membership?: StationMembership }
  ledger?: { status: 'current' | 'stale' | 'unknown' | 'partial'; observedAt?: number; claims: Ownership[] }
  resources?: { memoryPercent?: number; cliAgents?: string[]; assigned: number; preferredAgent?: string; roleAgents?: Partial<Record<'implementation' | 'review' | 'remediation', 'codex' | 'claude'>> }
  localInstallation?: string
  totals?: { queued: number; active: number; review: number; merged: number }
  omittedTasks?: number
  revision: number
  repositories: { id: string; name: string }[]
  issueRepository?: TaskRepository
  operatorRepository?: TaskRepository
  canOpenWorkspace?: boolean
  guardedQueueEligible?: boolean
  repositoryId: string | null
  onboarded: boolean
  mode: AutomationMode
  settingsEditable: boolean
  status: string
  readiness: { label: string; ready: boolean; detail: string }[]
  permissions: { label: string; granted: boolean; detail: string }[]
  controls: ('finishOnboarding' | 'start' | 'pause' | 'emergencyStop')[]
  modes: AutomationMode[]
  tasks: DashboardTask[]
  activity: string[]
  audit: string[]
}

declare module 'orca' {
  interface PluginRequests {
    'operator.selection': { input: {binding:string; repository:TaskRepository|null}; output: null }
    'operator.accept': { input: OperatorIntent; output: boolean }
    'operator.confirm': { input: OperatorConfirmation; output: DashboardSnapshot }
    'dashboard.openTasks': { input: import('./tasks-navigation').TasksReturn | undefined; output: { ran: true } }
    'timeline.agent': { input: import('./timeline-item').TimelineItem; output: string|null }
    'timeline.focusAgent': { input: {item:import('./timeline-item').TimelineItem; token:string}; output:boolean }
    'timeline.openTask': { input: {item:import('./timeline-item').TimelineItem;page:number}; output:{opened:'item'|'module'} }
    'dashboard.takeTasksReturn': { output: import('./tasks-navigation').TasksReturnResult | null }
    'dashboard.repositoryActivity': { input: {projectId:string; refresh?:boolean}; output: RepositoryActivity }
    'dashboard.mergedPage': {input:import('./repository-activity').IssuePageRequest; output:import('./repository-activity').MergedPageResult}
    'dashboard.issuePage': {input:import('./repository-activity').IssuePageRequest; output:import('./repository-activity').IssuePageResult}
    'dashboard.overview': { input:{projectId?:string; refresh?:boolean}|undefined; output: Overview }
    'dashboard.workspaceProject': { input:{workspaceId?:string}; output:string|null }
    'dashboard.inventory': { input:{refresh?:boolean}|undefined; output: ProjectInventory }
    'dashboard.sharedWorkspaces': { input:{projectId:string}; output:SharedWorkspaces|null }
    'dashboard.studioReadiness': { input: TaskRepository; output: import('./studio').StudioReport }
    'dashboard.get': { input:{refresh?:boolean}|undefined; output: DashboardSnapshot }
    'dashboard.cleanupHistory': {output:readonly CollectionReceipt[]}
    'dashboard.previewIssue': { input: IssueSelection; output: IssuePreview }
    'dashboard.confirmReady': { input: IssueSelection & { digest: string; intent?:OperatorIntent }; output: { issueNumber: number } }
    'dashboard.createIssue': { input: NewIssue & { intent?:OperatorIntent }; output: { number: number } }
    'dashboard.openWorkspace': { input: { repository: TaskRepository; taskId: string }; output: { opened: boolean } }
    'dashboard.tick': { output: DashboardSnapshot }
    'dashboard.action': { input: DashboardAction; output: DashboardSnapshot }
  }
  interface PluginPanelEvents {
    'operator.open': OperatorIntent
    'dashboard.inventoryChanged': ProjectInventory
    'dashboard.inventoryWake': null
    'dashboard.changed': DashboardSnapshot
  }
}
