import { itemUrl } from './tasks-navigation'

export interface TimelineItem {
  projectId:string
  repository:string
  number:number
  kind:'issue'|'pr'
}

export function timelineUrl(item:TimelineItem) {
  if (!item || typeof item.projectId!=='string' || !item.projectId || typeof item.repository!=='string' ||
      (item.kind!=='issue' && item.kind!=='pr')) return undefined
  return itemUrl(item.repository,item.kind==='issue'?'issues':'pull',item.number)
}
