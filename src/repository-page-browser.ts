import {atom, read, set} from 'orca'
import type {IssuePageInfo, IssuePageRequest, RepositoryActivity} from './repository-activity'

export type PageWindow<T>={repository:string;info:IssuePageInfo;items:T[]}
type Chunk<T>={offset:number;requestedAfter:string|null;after:string|null;items:T[]}
type State<T>={key:string;first:Chunk<T>;chunks:Chunk<T>[];total:number;pending?:boolean;error?:string}
type CursorLocation={after:string;offset:number;repositoryId:string;viewerId:string}
export const pageSize=5

function itemAt<T>(chunks:Chunk<T>[],index:number) {
  const chunk=chunks.find(c=>index>=c.offset && index<c.offset+c.items.length)
  return chunk && {item:chunk.items[index-chunk.offset],chunk}
}

export function createPageBrowser<T extends {number:number}>(label:string,source:(activity:RepositoryActivity)=>PageWindow<T>|undefined,
    fetchPage:(input:IssuePageRequest)=>Promise<PageWindow<T>>,selected:()=>boolean,current:()=>number,
    move:(page:number)=>void,anchor:()=>number|undefined) {
  const state=atom<State<T>|null>(null)
  const key=(project:string,w:PageWindow<T>)=>JSON.stringify([project,w.repository,w.info.repositoryId,w.info.viewerId])
  function first(w:PageWindow<T>):Chunk<T>{return {offset:0,requestedAfter:null,after:w.info.after,items:w.items}}
  function request(projectId:string,w:PageWindow<T>,after:string) {
    const {viewerId,repositoryId}=w.info
    return fetchPage({projectId,repository:w.repository,repositoryId,viewerId,after})
  }
  function restore(project:string,w:PageWindow<T>,position:CursorLocation,continuation:PageWindow<T>,matches:(item:T)=>boolean) {
    if (w.repository!==continuation.repository || [continuation.info,w.info].some(info=>
        info.repositoryId!==position.repositoryId || info.viewerId!==position.viewerId) ||
        !continuation.items.some(matches) || w.items.some(matches) || position.offset+continuation.items.length>w.info.total) return false
    set(state,{key:key(project,w),first:first(w),total:w.info.total,chunks:[{offset:position.offset,requestedAfter:position.after,
      after:continuation.info.after,items:continuation.items}]})
    return true
  }
  let refreshGeneration=0
  function sync(project:string,activity:RepositoryActivity|undefined,refresh:boolean,visible:()=>boolean,trackInsertions=false,previous?:RepositoryActivity) {
    const generation=++refreshGeneration
    let saved=read(state)
    const w=activity && source(activity)
    const old=previous && source(previous)
    if (!saved && trackInsertions && selected() && old && w && key(project,old)===key(project,w) && old.info.total!==w.info.total)
      saved={key:key(project,old),first:first(old),total:old.info.total,chunks:[]}
    if (!saved) return
    if (!w || key(project,w)!==saved.key) {
      set(state,null)
      if (selected()) move(0)
      return
    }
    const changed=w.info.total!==saved.total || w.info.after!==saved.first.after ||
      w.items.map(i=>i.number).join(',')!==saved.first.items.map(i=>i.number).join(',')
    if ((refresh || trackInsertions) && changed) {
      const delta=w.info.total-saved.total
      // New merges arrive ahead of the old window. Keep the displaced rows and the old
      // cursor so a disclosed item stays addressable on its new five-row page.
      const overlap=w.items.length-delta
      if (trackInsertions && delta>0 && overlap>0 && overlap<=saved.first.items.length &&
          w.items.slice(delta).every((item,i)=>item.number===saved!.first.items[i].number)) {
        const tail=saved.first.items.slice(overlap)
        const chunks=saved.chunks.map(c=>({...c,offset:c.offset+delta}))
        if (tail.length) chunks.unshift({offset:w.items.length,requestedAfter:w.info.after,after:saved.first.after,items:tail})
        saved={key:saved.key,total:w.info.total,first:first(w),chunks}
        set(state,saved)
      } else {
        set(state,null)
        if (selected()) move(0)
        return
      }
    }
    if (trackInsertions && !changed && JSON.stringify(w.items)!==JSON.stringify(saved.first.items)) {
      saved={...saved,first:first(w),pending:false}
      set(state,saved)
    }
    if (!refresh || !selected() || !visible() || saved.pending) return
    const wanted=anchor()
    const open=wanted!==undefined && saved.chunks.find(c=>c.items.some(i=>i.number===wanted))
    const start=(open ? Math.floor((open.offset+open.items.findIndex(i=>i.number===wanted))/pageSize) : current())*pageSize
    const c=saved.chunks.find(c=>c.requestedAfter && start<c.offset+c.items.length && c.offset<start+pageSize)
    if (!c?.requestedAfter) return
    const beforePage=current()
    const valid=()=>generation===refreshGeneration && selected() && visible() && read(state)===saved && current()===beforePage
    return request(project,w,c.requestedAfter).then(result=>{
      if (!valid() || key(project,result)!==saved.key || result.info.total!==w.info.total) return
      if (!saved.error && result.info.after===c.after && JSON.stringify(result.items)===JSON.stringify(c.items)) return
      const end=c.offset+result.items.length
      if (!result.items.length || end>saved.total || (result.info.after===null)!==(end===saved.total)) throw Error()
      const chunks=saved.chunks.filter(other=>other.offset<c.offset || other.offset>=end && result.info.after===c.after)
      const seen=new Set([saved.first,...chunks].flatMap(chunk=>chunk.items.map(item=>item.number)))
      for (const item of result.items) {
        if (seen.has(item.number)) throw Error()
        seen.add(item.number)
      }
      chunks.push({...c,items:result.items,after:result.info.after})
      set(state,{...saved,chunks,error:undefined})
    }).catch(()=>{
      if (valid() && !saved.error) set(state,{...saved,error:'Could not refresh this '+label+' page. Refresh the project to try again.'})
    })
  }
  function view(project:string,w:PageWindow<T>) {
    const id=key(project,w)
    const saved=read(state)
    const prior=saved?.key===id ? saved : null
    const head=prior?.first ?? first(w)
    const chunks=[head,...(prior?.chunks ?? [])]
    const total=prior?.total ?? w.info.total
    async function load(next:number,visible:()=>boolean) {
      if (read(state)?.pending || !selected() || !visible()) return
      const loaded=chunks.slice(1)
      const ticket={key:id,first:head,total,chunks:loaded.slice(),pending:true}
      set(state,ticket)
      const valid=()=>selected() && visible() && read(state)===ticket
      try {
        let reads=0
        for (let i=next*pageSize;i<Math.min(total,(next+1)*pageSize);i++) {
          while (!itemAt([head,...loaded],i)) {
            if (!valid()) return
            if (++reads>3) {
              set(state,{...ticket,pending:false,chunks:loaded,error:'More items are available. Select the page button again to continue.'})
              return
            }
            const prev=[head,...loaded].filter(c=>c.offset+c.items.length<=i)
              .sort((a,b)=>b.offset+b.items.length-a.offset-a.items.length)[0]
            if (!prev?.after) throw Error()
            const result=await request(project,w,prev.after)
            if (!valid()) return
            const offset=prev.offset+prev.items.length,end=offset+result.items.length
            if (key(project,result)!==id || result.info.total!==total || !result.items.length ||
                result.info.after===prev.after || (result.info.after===null ? end!==total : end>=total)) throw Error()
            const seen=new Set([head,...loaded].filter(c=>c.offset+c.items.length<=offset).flatMap(c=>c.items.map(item=>item.number)))
            for (const item of result.items) {if (seen.has(item.number)) throw Error();seen.add(item.number)}
            loaded.push({offset,requestedAfter:prev.after,after:result.info.after,items:result.items})
          }
        }
        if (valid()) {
          set(state,{key:id,first:head,total,chunks:loaded})
          move(next)
        }
      } catch {
        if (valid()) set(state,{key:id,first:head,total,chunks:loaded,error:'Could not load that '+label+' page. Try again or refresh the project.'})
      } finally {
        if (read(state)===ticket) set(state,prior)
      }
    }
    function at(index:number) {
      const found=itemAt(chunks,index)
      return found && {item:found.item,location:found.chunk.requestedAfter ? {offset:found.chunk.offset,after:found.chunk.requestedAfter,
        repositoryId:w.info.repositoryId,viewerId:w.info.viewerId} : undefined}
    }
    function indexOf(matches:(item:T)=>boolean) {
      for (const chunk of chunks) {
        const index=chunk.items.findIndex(matches)
        if (index>=0) return chunk.offset+index
      }
      return -1
    }
    return {at,total,indexOf,load,error:prior?.error,pending:prior?.pending}
  }
  function cancel(reset:boolean) {
    const saved=read(state)
    if (reset) set(state,null)
    else if (saved?.pending) set(state,{...saved,pending:false})
  }
  return {view,sync,restore,cancel}
}
