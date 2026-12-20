import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import type { DashboardSnapshot, OperatorConfirmation, OperatorIntent, OperatorKind, TaskRepository } from './protocol'
import { orcaExecutable } from './local-orca'

const kinds: OperatorKind[] = ['createIssue','designate','readiness','mode','start','pause','sync','finishOnboarding','presence']
const panelId = 'autopilot'
const selectAgain = 'Open Workstream for Orca, select one visible local GitHub project, then run the command again.'

// The host command API can run built-in actions. Revealing a specific contribution is a CLI operation.
async function revealPanel(signal: AbortSignal) {
  const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  const run = async (args:string[]) => {
    const {stdout} = await promisify(execFile)(orcaExecutable(), ['plugin',...args,'--environment','local','--json'],
      {signal,timeout:5000,windowsHide:true,maxBuffer:2*1024*1024})
    const result = JSON.parse(stdout)
    if (result.ok !== true) throw new Error('Orca could not show the Workstream for Orca panel.')
    return result.result
  }
  // The publisher varies for a Git installation and a folder installation. Never guess which copy to open.
  const list = await run(['list'])
  const matches = list.plugins.filter((p:{pluginKey:string;status:string;panels:{id:string}[]}) =>
    p.pluginKey.endsWith('.'+manifest.id) && ['running','idle'].includes(p.status) && p.panels.some(panel=>panel.id===panelId))
  if (matches.length !== 1) throw new Error('Orca could not identify one enabled Workstream for Orca installation.')
  const key = matches[0].pluginKey
  const result = await run(['open',key,'--panel',panelId])
  if (result.kind !== 'panel' || result.pluginKey !== key || result.panelId !== panelId) throw new Error(selectAgain)
}

export function sameRepository(a:TaskRepository, b:TaskRepository) {
  return !!a && !!b && a.projectId===b.projectId && a.fullName===b.fullName && a.nodeId===b.nodeId
}

type Selection = { binding:string; repository:TaskRepository }
type Grant = { intent:OperatorIntent; panel:string; selection:Selection; accepted:boolean; consumed:boolean; acknowledge:(ok:boolean)=>void }
type Operations = {
  check:(kind:OperatorKind, repository:TaskRepository)=>Promise<void>
  confirm:(input:OperatorConfirmation, guard:()=>Promise<void>)=>Promise<DashboardSnapshot>
}

export function registerOperatorCommands(orca:OrcaWorkerApi, operations:Operations, reveal = revealPanel) {
  const selections = new Map<string,Selection>()
  // Only the newest palette invocation can be confirmed. Nothing survives a worker restart.
  let grant:Grant|undefined
  let invocation = 0
  const currentPanel = (ctx:PanelRequestContext) => ctx.panel.surface==='panel' && ctx.panel.contributionId===panelId && !ctx.signal.aborted
  function revoke() {
    grant?.acknowledge(false)
    grant = undefined
    invocation++
  }
  orca.panels.handle('operator.selection',(input,ctx)=>{
    if (!currentPanel(ctx)) throw new Error(selectAgain)
    if (typeof input.binding!=='string' || !input.binding.length || input.binding.length>128) throw new Error('Invalid panel selection.')
    const id = ctx.panel.id
    const old = selections.get(id)
    if (old && input.binding===old.binding && input.repository && sameRepository(old.repository,input.repository)) return null
    if (old || input.repository) revoke()
    selections.delete(id)
    if (input.repository) {
      const {projectId,fullName,nodeId} = input.repository
      if (typeof projectId!=='string' || !projectId || projectId.length>512 || typeof fullName!=='string' || !fullName ||
          fullName.length>160 || typeof nodeId!=='string' || !nodeId || nodeId.length>256)
        throw new Error('Invalid operator repository.')
      if (selections.size>=16) selections.clear()
      selections.set(id,{binding:input.binding,repository:{projectId,fullName,nodeId}})
    }
    return null
  })
  function matches(candidate:Grant|undefined, intent:OperatorIntent, ctx:PanelRequestContext) {
    return !!candidate && currentPanel(ctx) && candidate.panel===ctx.panel.id && selections.get(ctx.panel.id)===candidate.selection &&
      candidate.intent.expiresAt>Date.now() && candidate.intent.token===intent?.token && candidate.intent.expiresAt===intent.expiresAt && candidate.intent.kind===intent.kind &&
      candidate.intent.binding===intent.binding && sameRepository(candidate.intent.repository,intent.repository)
  }
  orca.panels.handle('operator.accept',(intent,ctx)=>{
    // A repeated read-only delivery can cross its first acknowledgement in flight.
    if (!grant || grant.consumed || !matches(grant,intent,ctx)) return false
    grant.accepted = true
    grant.acknowledge(true)
    return true
  })
  for (const kind of kinds) orca.commands.register('operator.'+kind,async (_args,{signal})=>{
    revoke()
    const attempt = invocation
    const targets = [...selections]
    await reveal(signal)
    // Never adopt a selection created by opening/restoring the sidebar for this invocation.
    if (targets.length!==1) {
      if (targets.length>1 && attempt===invocation) selections.clear()
      throw new Error(selectAgain)
    }
    const [panel,selection] = targets[0]
    const stillCurrent = () => !signal.aborted && invocation===attempt && selections.get(panel)===selection
    if (!stillCurrent()) throw new Error(selectAgain)
    await operations.check(kind,selection.repository)
    if (!stillCurrent()) throw new Error(selectAgain)
    const intent:OperatorIntent = {kind,...selection,token:randomUUID(),expiresAt:Date.now()+600_000}
    let acknowledge!:(ok:boolean)=>void
    const delivered = new Promise<boolean>(resolve=>{ acknowledge=resolve })
    const issued = grant = {intent,panel,selection,acknowledge,accepted:false,consumed:false}
    const cancel = () => acknowledge(false)
    signal.addEventListener('abort',cancel,{once:true})
    // The restored visibility atom may reach an already mounted panel just after the CLI receipt.
    const retry = setTimeout(()=>{
      if (stillCurrent() && grant===issued && !grant.accepted) orca.panels.post('operator.open',intent,{panel})
    },300)
    const deadline = setTimeout(cancel,2_000)
    try {
      orca.panels.post('operator.open',intent,{panel})
      if (!await delivered || !stillCurrent()) throw new Error(selectAgain)
      return 'Opened '+selection.repository.fullName+' in Workstream for Orca.'
    } catch (error) {
      if (grant===issued) {
        revoke()
        selections.delete(panel)
      }
      throw error
    } finally {
      clearTimeout(retry)
      clearTimeout(deadline)
      signal.removeEventListener('abort',cancel)
    }
  })
  function consume(kind:OperatorKind, repository:TaskRepository, intent:OperatorIntent|undefined, ctx:PanelRequestContext) {
    const current = grant
    if (!intent || !current?.accepted || current.consumed || kind!==intent.kind || !sameRepository(repository,intent.repository) ||
        !matches(current,intent,ctx)) throw new Error('Reopen this command for the current project before confirming.')
    current.consumed = true
    return async () => {
      await operations.check(kind,repository)
      if (current!==grant || !matches(current,intent,ctx)) throw new Error(selectAgain)
    }
  }
  orca.panels.handle('operator.confirm',(input,ctx)=>{
    const {kind,repository} = input.intent
    const guard = consume(kind,repository,input.intent,ctx)
    return operations.confirm(input,guard)
  })
  return {
    consume,
    designationToken(ctx:PanelRequestContext, repository:TaskRepository) {
      return grant?.accepted && !grant.consumed && grant.intent.kind==='designate' && sameRepository(repository,grant.intent.repository)
        && matches(grant,grant.intent,ctx) ? grant.intent.token : undefined
    },
    clearSelections() {
      revoke()
      selections.clear()
    }
  }
}
