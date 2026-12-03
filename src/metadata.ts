export type Provider = 'codex' | 'claude'
export type Role = 'implementation' | 'review' | 'remediation'
export type RoleAgents = Partial<Record<Role,Provider>>
export interface IssueMetadata {
  priority?: 'low' | 'normal' | 'high' | 'urgent'
  risk?: 'low' | 'medium' | 'high'
  agentPreference?: Provider
  allowedPaths?: string[]
}

export function metadata(body: string): IssueMetadata {
  const result: IssueMetadata = {}
  const seen = new Set<string>()
  for (const line of body.split(/\r?\n/)) {
    const match = /^(Priority|Risk|Agent preference|Allowed paths):\s*(.*?)\s*$/i.exec(line)
    if (!match) continue
    const key = match[1].toLowerCase(), value = match[2]
    if (seen.has(key)) throw new Error('Duplicate issue metadata: ' + key)
    seen.add(key)
    if (key === 'priority' && ['low','normal','high','urgent'].includes(value)) result.priority = value as IssueMetadata['priority']
    else if (key === 'risk' && ['low','medium','high'].includes(value)) result.risk = value as IssueMetadata['risk']
    else if (key === 'agent preference' && (value === 'codex' || value === 'claude')) result.agentPreference = value
    else if (key === 'allowed paths') {
      const paths = value.split(',').map(s => s.trim())
      if (paths.length > 100 || paths.some(p => p.length > 255 || !p.split('/').every(part =>
        /^[\w. -]+$/.test(part) && part.trim() === part && part !== '.' && part !== '..'))) throw new Error('Invalid allowed paths')
      result.allowedPaths = paths
    } else throw new Error('Invalid issue metadata: ' + key)
  }
  return result
}

export function taskOrder(a: IssueMetadata & {number:number}, b: IssueMetadata & {number:number}) {
  const rank = {urgent:0, high:1, normal:2, low:3}
  return rank[a.priority ?? 'normal'] - rank[b.priority ?? 'normal'] || a.number - b.number
}

export function provider(config: {agent:string;roleAgents?:RoleAgents}, task: IssueMetadata, role: Role) {
  const fixed = config.roleAgents?.[role]
  if (fixed) return fixed
  const preference = task.agentPreference
  if (role === 'implementation' && preference && [config.agent,...Object.values(config.roleAgents ?? {})].includes(preference)) return preference
  return config.agent
}
