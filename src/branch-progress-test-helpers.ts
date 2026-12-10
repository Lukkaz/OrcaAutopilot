import type {mount} from 'orca/testing'

type View=Awaited<ReturnType<typeof mount>>

export function branchDetails(view:View, testId?:string) {
  return view.findAll({type:'Markdown',testId}).flatMap(node=>{
    const title=/^<details><summary title="([^"]*)">/.exec(String(node.props.content))
    if (!title) return []
    return [title[1].split('&#10;').map(line=>line.replace(/&quot;/g,'"').replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&'))]
  })
}

export function branchBars(view:View) {
  const disclosures=branchDetails(view,'branch-progress-details')
  return view.findAll({type:'Progress'}).map((node,index)=>{
    const label=String(node.props.label)
    return {label,value:node.props.value,details:disclosures[index] ?? []}
  })
}
