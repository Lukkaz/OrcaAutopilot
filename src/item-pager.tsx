import {Box, Button, Row, Stack, Text, type OrcaNode} from 'orca'

type PageLayout = {
  height:number
  gap:'xs'|'sm'
  group?:string
  pending?:boolean
}

// Only multi-page sections reserve space. Long rows and their disclosures scroll
// inside that space, keeping this footer and the sections below it stationary.
export function pagedSection(page:number, pages:number, change:(page:number)=>void,
    content:OrcaNode, {height,gap,group='items',pending=false}:PageLayout) {
  if (pages<=1) return content
  return <>
    <Box key={'page-'+page} height={height} minWidth={0} scroll="y" shrink={false}>
      <Stack gap={gap}>{content}</Stack>
    </Box>
    {pageControls(page,pages,change,group,pending)}
  </>
}

export function pageControls(page:number, pages:number, change:(page:number)=>void, group='items', pending=false) {
  if (pages<=1) return null
  const suffix=group ? ' '+group : ''
  return <Row justify="between" align="center">
    <Box grow width={0} align="start"><Button size="xs" variant="ghost" disabled={!page || pending} onPress={()=>change(page-1)}>{'Previous'+suffix}</Button></Box>
    <Text size="xs" muted>{page+1} / {pages}</Text>
    <Box grow width={0} align="end"><Button size="xs" variant="ghost" disabled={page+1>=pages || pending} onPress={()=>change(page+1)}>{'Next'+suffix}</Button></Box>
  </Row>
}
