import {Box, Button, Row, Text} from 'orca'

export function itemPager(page:number,pages:number,change:(page:number)=>void,pending=false) {
  return pages>1 && <Row justify="between" align="center">
    <Box grow width={0} align="start"><Button size="xs" variant="ghost" disabled={!page || pending} onPress={()=>change(page-1)}>Previous items</Button></Box>
    <Text size="xs" muted>{page+1} / {pages}</Text>
    <Box grow width={0} align="end"><Button size="xs" variant="ghost" disabled={page+1>=pages || pending} onPress={()=>change(page+1)}>Next items</Button></Box>
  </Row>
}
