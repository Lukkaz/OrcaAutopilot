import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const checkout='actions/checkout@11d5960a326750d5838078e36cf38b85af677262'
const setupNode='actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020'
const setupGo='actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff'
const setupPython='actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065'

/** Inspect root manifests only. Emit YAML on stdout for the maintainer to review. */
export function ciTemplate(args) {
  const [action,root,selection]=args
  if(action!=='generate' || !root || args.length>3) throw new Error('Usage: generate PROJECT_DIRECTORY [npm|go|rust|pytest]')
  const has=file=>existsSync(join(root,file))
  const read=file=>readFileSync(join(root,file),'utf8')
  const candidates=new Map()
  if(has('package.json') && (has('package-lock.json') || has('npm-shrinkwrap.json'))) {
    const pkg=JSON.parse(read('package.json'))
    if(typeof pkg.scripts?.test==='string' && pkg.scripts.test.trim()) {
      const nodeVersion=['.nvmrc','.node-version'].find(has)
      candidates.set('npm',[
        '      - uses: '+setupNode,'        with:',nodeVersion ? '          node-version-file: '+nodeVersion : "          node-version: '22.x'",
        '      - run: npm ci','      - run: npm test'])
    }
  }
  if(has('go.mod')) candidates.set('go',['      - uses: '+setupGo,'        with:','          go-version-file: go.mod','      - run: go test ./...'])
  if(has('Cargo.toml') && has('Cargo.lock')) candidates.set('rust',['      - run: cargo test --locked --workspace'])
  const requirements=['requirements-dev.txt','requirements-test.txt','requirements.txt'].filter(has)
  const testRequirements=requirements.find(file=>/^\s*pytest(?:\s*(?:$|[=<>!~;[#]))/im.test(read(file)))
  if(testRequirements) {
    const install=['requirements.txt',testRequirements].filter((file,i,a)=>has(file) && a.indexOf(file)===i)
    candidates.set('pytest',['      - uses: '+setupPython,'        with:',has('.python-version')?'          python-version-file: .python-version':"          python-version: '3.12'",
      '      - run: python -m pip install '+install.map(file=>'-r '+file).join(' '),'      - run: python -m pytest'])
  }
  if (!selection && candidates.size!==1) throw new Error(candidates.size?
    'Multiple test frameworks found. Select one of '+[...candidates.keys()].join(', ')+'.':'No supported root test manifest and dependency setup found.')
  const steps=candidates.get(selection??[...candidates.keys()][0])
  if (!steps) throw new Error('Requested framework is missing its required project manifests.')
  return ['name: Autopilot CI','on:','  pull_request:','  merge_group:','permissions:','  contents: read','jobs:','  test:',
    '    name: test','    runs-on: ubuntu-latest','    timeout-minutes: 30','    steps:',
    '      - uses: '+checkout,'        with:','          persist-credentials: false',...steps,''].join('\n')
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(ciTemplate(process.argv.slice(2))) }
  catch(error) { console.error(error.message); process.exitCode=1 }
}
