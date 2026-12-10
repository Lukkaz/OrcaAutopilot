import {Box, Markdown, Progress, Row, Text} from 'orca'

function escapeHtml(text:string) {
  return text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}

export function branchHover(label:string, details:string[], value?:number, status?:string) {
  const lines=[...new Set([label,...details])]
  if (status && lines.length===1) return <Text size="xs" muted>{status}</Text>
  const escaped=lines.map(escapeHtml)
  const summary=escapeHtml(status ?? '')
  const disclosure=<Markdown key={status ? 'branch-status-details' : 'branch-progress-details'} content={'<details><summary title="'+escaped.join('&#10;')+'">'+summary+'</summary>'+
    escaped.map(line=>'<div>'+line+'</div>').join('')+'</details>'}/>
  if (status) return disclosure

  // Orca paints its positioned Progress above a summary. Keep its accessible value
  // in a zero-width box and draw the visible track with ordinary, non-positioned boxes
  // so the summary receives pointer and keyboard input across the whole track.
  return <Box gap="none" width="100%">
    <Box height={0} width={0}><Progress label={label} value={value} labelHidden/></Box>
    <Box height={0} shrink={false}>
      <Row gap="none" align="center">
        <Box width={20} shrink={false}/>
        <Box grow minWidth={0} height={20} justify="center">
          <Box width="100%" height={8} radius="full" background="muted">
            {value!==undefined && value>0 && <Box width={`${value}%`} height={8} radius="full" background="accent" border="accent"/>}
          </Box>
        </Box>
      </Row>
    </Box>
    {disclosure}
  </Box>
}
