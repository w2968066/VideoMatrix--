import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

export interface InstallRecord {
  schema: 1; fromVersion: string; targetVersion: string; executable: string; installer: string
  phase: 'preparing' | 'handed-off' | 'failed' | 'completed'; at: string; error?: string
}

export function nsisUpdateArgs(installer: string, executable: string): string[] {
  for (const file of [installer, executable]) {
    if (!path.win32.isAbsolute(file) || !/\.exe$/i.test(file) || /["\r\n\0]/.test(file)) throw new Error('更新安装路径无效')
  }
  if (path.win32.normalize(installer).toLowerCase() === path.win32.normalize(executable).toLowerCase()) throw new Error('安装包不能是当前软件本身')
  const directory = path.win32.dirname(executable)
  if (directory === path.win32.parse(directory).root) throw new Error('不允许在磁盘或共享根目录覆盖安装')
  // Same NSIS contract as electron-updater's NsisUpdater. /D must be last.
  return ['--updated', '/S', '--force-run', `/D=${directory}`]
}

export function spawnNsis(installer: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(installer, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

export function saveInstallRecord(file: string, record: InstallRecord) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = file + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 })
  fs.renameSync(temporary, file)
}

export function installStartupNotice(file: string, version: string, executable: string): string | null {
  try {
    if (fs.statSync(file).size > 8192) return null
    const record = JSON.parse(fs.readFileSync(file, 'utf8')) as InstallRecord
    if (record.schema !== 1 || record.executable !== executable || typeof record.targetVersion !== 'string') return null
    if (record.targetVersion === version && ['preparing', 'handed-off', 'failed'].includes(record.phase)) {
      saveInstallRecord(file, { ...record, phase: 'completed', at: new Date().toISOString() })
      return `已更新并重新打开 ${version}，前后端启动检查通过。`
    }
    if (['preparing', 'handed-off', 'failed'].includes(record.phase)) return '上次更新尚未确认完成，当前仍是 ' + version + '。可重新检查更新，或从安装包目录手动安装；配置与已有成片保留。'
  } catch { /* No previous attempt, or a damaged diagnostic file. Never execute paths read here. */ }
  return null
}

interface Handoff {
  installer: string; executable: string; fromVersion: string; targetVersion: string
  prepare: () => Promise<void>; recover: () => Promise<void>; quit: () => Promise<void>
  record: (record: InstallRecord) => void
  launch?: (installer: string, args: string[]) => Promise<void>
}

export class WindowsUpdateInstaller {
  private active = false
  async install(options: Handoff): Promise<void> {
    if (this.active) throw new Error('更新交接已在进行，请勿重复安装')
    const args = nsisUpdateArgs(options.installer, options.executable)
    this.active = true
    const record = (phase: InstallRecord['phase'], error?: string) => options.record({ schema: 1,
      fromVersion: options.fromVersion, targetVersion: options.targetVersion, executable: options.executable,
      installer: options.installer, phase, at: new Date().toISOString(), ...(error ? { error } : {}) })
    let launched = false
    try {
      record('preparing')
      await options.prepare()
      // Persist before launching: no file write may delay quitting once NSIS starts.
      record('handed-off')
      await (options.launch ?? spawnNsis)(options.installer, args)
      launched = true
      await options.quit()
    } catch (error) {
      let message = String((error as Error).message || error)
      // Once the installer owns the handoff, don't restart an old backend into
      // files it may be replacing. Before launch, recover the existing app.
      if (!launched) {
        try { await options.recover() } catch (recovery) { message += `；恢复后台失败：${(recovery as Error).message}` }
      }
      try { record('failed', message) } catch { /* Preserve original failure. */ }
      throw new Error(message)
    } finally { this.active = false }
  }
}
