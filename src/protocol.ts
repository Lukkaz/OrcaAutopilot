export type TaskAction = 'queue' | 'pause' | 'cancel' | 'retry' | 'review' | 'approve'
export type AutomationMode = 'observe' | 'assisted' | 'automatic'
export type TaskStage = 'queue' | 'active' | 'review' | 'ci' | 'merge' | 'blocked' | 'complete'
export type DashboardAction =
  | { type: 'selectRepository'; repositoryId: string }
  | { type: 'finishOnboarding' | 'start' | 'pause' | 'emergencyStop' }
  | { type: 'setMode'; mode: AutomationMode }
  | { type: 'task'; taskId: string; action: TaskAction }

export interface DashboardTask {
  id: string
  title: string
  issue: string
  stage: TaskStage
  state: string
  agent?: string
  workspace?: string
  pr?: string
  dependencies: string[]
  validation: string
  retries: number
  activity: string[]
  actions: TaskAction[]
}

export interface DashboardSnapshot {
  revision: number
  repositories: { id: string; name: string }[]
  repositoryId: string | null
  onboarded: boolean
  mode: AutomationMode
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
    'dashboard.get': { output: DashboardSnapshot }
    'dashboard.action': { input: DashboardAction; output: DashboardSnapshot }
  }
  interface PluginPanelEvents {
    'dashboard.changed': DashboardSnapshot
  }
}
