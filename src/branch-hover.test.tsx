import {Stack} from 'orca'
import {assert,mount,test} from 'orca/testing'
import {branchHover} from './branch-hover'
import {branchBars} from './branch-progress-test-helpers'

test('a branch track and its accessible value agree at both endpoints and while waiting',async()=>{
  for (const value of [undefined,0,1,40,100]) {
    const label=value===undefined ? 'Waiting for base' : 'Whole issue, '+value+'% remaining'
    const view=await mount({default:()=>branchHover(label,['Required CI passed'],value)})
    try {
      assert.deepEqual(branchBars(view),[{label,value,details:[label,'Required CI passed']}])
      const boxes=view.findAll({type:'Box'}).map(node=>node.props)
      assert.ok(boxes.some(box=>box.direction==='row' && box.height===8 && box.width==='100%'))
      assert.deepEqual(boxes.filter(box=>box.direction==='row' && box.height===6).map(box=>box.width),value ? [value+'%'] : [])
      const images=view.findAll({type:'Image'}).map(node=>node.props)
      assert.deepEqual(images.map(image=>image.src),value ? ['assets/branch-track.png','assets/branch-fill.png'] : ['assets/branch-track.png'])
      assert.ok(images.every(image=>image.alt===''))
      assert.deepEqual(view.errors,[])
    } finally {await view.unmount()}
  }
})

test('same-percentage branches keep independent multiline details and escape repository text',async()=>{
  const label='Current turn, 40% of estimated time elapsed'
  const dependency='Waiting for base <release>&"test"'
  const view=await mount({default:()=><Stack>
    {branchHover(label,[dependency,dependency,'Based on 19 comparable turns'],40)}
    {branchHover(label,['Based on 7 comparable turns'],40)}
  </Stack>})
  try {
    assert.deepEqual(branchBars(view).map(bar=>bar.details),[
      [label,dependency,'Based on 19 comparable turns'],[label,'Based on 7 comparable turns']])
    const markup=String(view.findAll({type:'Markdown'})[0].props.content)
    assert.ok(markup.includes('Waiting for base &lt;release&gt;&amp;&quot;test&quot;'))
    assert.ok(!markup.includes('<release>'))
    assert.ok(markup.includes('</summary><div>'+label+'</div>'))
  } finally {await view.unmount()}
})
