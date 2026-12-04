import { accessSync, constants, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'

export type DesktopTool = 'git'|'gh'

// Resolve to an absolute executable before spawning in a project checkout. Desktop
// apps can inherit an older or shorter PATH than the user's interactive terminal.
export function desktopExecutable(tool:DesktopTool, platform=process.platform, env=process.env, usable=(file:string)=>{
  try {
    accessSync(file,constants.X_OK)
    return statSync(file).isFile()
  } catch { return false }
}):string|undefined {
  const windows=platform==='win32'
  const path=windows ? win32 : posix
  const name=tool+(windows?'.exe':'')
  const pathValue=windows ? env[Object.keys(env).find(key=>key.toLowerCase()==='path') ?? 'PATH'] : env.PATH
  const dirs=(pathValue ?? '').split(path.delimiter).map(dir=>dir.replace(/^"(.*)"$/,'$1'))
  if (windows) {
    for (const root of [env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)']]) {
      if (root) dirs.push(path.join(root,tool==='git'?'Git/cmd':'GitHub CLI'))
    }
    if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA,'Programs',tool==='git'?'Git/cmd':'GitHub CLI'),
      path.join(env.LOCALAPPDATA,'Microsoft','WinGet','Links'))
  } else {
    dirs.push(...(platform==='darwin'?['/opt/homebrew/bin','/usr/local/bin']:['/home/linuxbrew/.linuxbrew/bin','/usr/local/bin']),'/usr/bin','/bin')
  }
  for (const dir of new Set(dirs)) {
    if (path.isAbsolute(dir)) {
      const file=path.join(dir,name)
      if (usable(file)) return file
    }
  }
}
