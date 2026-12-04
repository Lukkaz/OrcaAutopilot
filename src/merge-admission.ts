import type { PipelineTask } from './pipeline'
import { comparePullAge } from './queue-order.ts'

export function pathKey(path:string) { return path.normalize('NFC').toLowerCase() }

export function admissionPaths(task:PipelineTask) {
  const scope=task.admission
  if (scope && scope.head===task.head && Array.isArray(scope.paths) && scope.paths.length>0 && scope.paths.length<=100 &&
      scope.paths.every(p=>typeof p==='string' && p.length>0 && p.length<=4096)) return scope.paths
}

export function orderedAdmissions(tasks:PipelineTask[], completed:Set<number>) {
  const scopes = new Map<PipelineTask,Set<string>>()
  const eligible=new Set<PipelineTask>()
  let incomplete=false
  for (const task of tasks) {
    const scope=task.admission
    if (scope?.ready && scope.head===task.approvedHead && scope.head===task.head && !task.paused && !task.pending &&
        !task.retryWait && !task.submittedHead && task.risk!=='high' && task.dependsOn.every(n=>completed.has(n))) {
      eligible.add(task)
      const paths=admissionPaths(task)
      if (paths) scopes.set(task,new Set(paths.map(pathKey)))
      else incomplete=true
    }
  }
  const allPaths=new Set<string>(), overlaps=new Set<string>()
  for (const paths of scopes.values()) for (const path of paths) {
    if (allPaths.has(path)) overlaps.add(path)
    allPaths.add(path)
  }
  function rank(t:PipelineTask) {
    const paths=scopes.get(t)
    if (!paths) return eligible.has(t) ? 2 : 3
    if (incomplete) return 1
    for (const path of paths) if (overlaps.has(path)) return 1
    return 0
  }
  return [...tasks].sort((a,b)=>rank(a)-rank(b) ||
    comparePullAge({number:a.pr ?? a.number,createdAt:a.prCreatedAt},{number:b.pr ?? b.number,createdAt:b.prCreatedAt}))
}
