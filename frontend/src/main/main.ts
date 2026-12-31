import { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeImage, clipboard, net } from 'electron'
import { spawn, ChildProcess } from 'child_process'
import path from 'path'
import os from 'os'
import fs from 'fs'
import { randomUUID } from 'crypto'
import { validateIdentity } from './backendHandshake'
import { listDirectory, createDirectory } from './directoryBrowser'
import { createThumbnailReader } from './nativeThumbnails'
import { createDirectoryActions } from './directoryActions'
import type { DirectoryAction } from '../shared/directory'
import { UpdateManager } from './updateManager'
import { createUpdateDemo } from './updateDemo'
import { WindowsUpdateInstaller, installStartupNotice, saveInstallRecord } from './windowsUpdate'
import { DEFAULT_UPDATE_PREFERENCES } from './updateProtocol'
import { UPDATE_PUBLIC_KEY } from '../shared/updatePublicKey'
import type { UpdateActivity, UpdatePreferences, UpdateTestScenario } from '../shared/updates'

const variantComparison = import.meta.env.VITE_VARIANT_COMPARE === '1'
let mainWindow: BrowserWindow | null = null
let backendProcess: ChildProcess | null = null
let isQuitting = false
let updateManager: UpdateManager | null = null
let updateDemo: UpdateManager | null = null
let updateHandoff = false
const windowsInstaller = new WindowsUpdateInstaller()
const activeUpdater = () => updateDemo ?? updateManager

async function setBackendUpdateLock(locked: boolean) {
  if (!backendVerified) throw new Error('无法确认当前后台，不允许更新')
  const response = await fetch(`http://127.0.0.1:${backendPort}/api/runtime/update-lock?locked=${locked}`, {
    method: 'POST', headers: { 'X-VideoMatrix-Instance': backendInstance }, signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) throw new Error(response.status === 409 ? '任务状态已改变，请等待生产或停止清理结束后再更新' : '后台未能进入安全更新状态')
  const result = await response.json()
  if (result.locked !== locked || (locked && result.busy)) throw new Error('后台更新状态异常，已取消安装')
  return result as UpdateActivity & { locked: boolean }
}

async function waitBackendExit(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.removeListener('exit', done); reject(new Error('后台进程仍未退出，已阻止覆盖安装')) }, 5000)
    const done = () => { clearTimeout(timer); resolve() }
    child.once('exit', done)
  })
}

async function updateActivity(): Promise<UpdateActivity> {
  if (!backendVerified || isQuitting) throw new Error('后端尚未就绪')
  const response = await fetch(`http://127.0.0.1:${backendPort}/api/tasks/activity`, { signal: AbortSignal.timeout(2500) })
  if (!response.ok) throw new Error('无法确认任务状态')
  return response.json()
}

function setupUpdates() {
  if (variantComparison) return
  updateManager = new UpdateManager({
    version: app.getVersion(), platform: `${process.platform}-${process.arch}`, development: !app.isPackaged,
    publicKey: UPDATE_PUBLIC_KEY, cacheDir: path.join(app.getPath('userData'), 'update-cache'),
    settingsFile: path.join(app.getPath('userData'), 'update-preferences.json'),
    fetcher: (url, init) => net.fetch(url, init), activity: updateActivity,
    changed: state => { if (!updateDemo && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:changed', state) },
    apply: async (installer, activity) => {
      const mac = process.platform === 'darwin'
      const detail = [
        activity.resumable ? `有 ${activity.resumable} 个未完成任务，重启后不能继续旧任务；已有成片保留。` : '已有成片、素材、配置和使用记录保留。',
        mac ? '将打开 DMG，请先退出 VideoMatrix，再将新版拖入应用程序。Mac 包目前未开发者签名及公证。' : '将退出当前软件，静默更新到原安装目录，完成后自动重新打开。无需安装向导；系统要求权限时仍可能出现授权提示。',
      ].join('\n\n')
      const answer = await dialog.showMessageBox(mainWindow!, { type: 'question', title: '确认更新 VideoMatrix', message: '是否现在安装新版？', detail,
        buttons: ['稍后', mac ? '打开 DMG' : '更新并重启'], defaultId: 0, cancelId: 0 })
      if (answer.response !== 1) return false
      if ((await updateActivity()).busy) throw new Error('任务状态已改变，请等待生产结束后再安装')
      // The confirmation can stay open for minutes; revalidate after it closes.
      if (await updateManager!.installerPath() !== installer) throw new Error('安装包已改变，请重新下载')
      if ((await updateActivity()).busy) throw new Error('生产任务优先，请等待结束后再安装')
      if (mac) {
        const error = await shell.openPath(installer)
        if (error) throw new Error(error)
      } else {
        if (!app.isPackaged || process.platform !== 'win32') throw new Error('只有 Windows 正式安装版可以静默更新')
        let previousBackend: ChildProcess | null = null
        const statusFile = path.join(app.getPath('userData'), 'update-install-status.json')
        await windowsInstaller.install({ installer, executable: process.execPath, fromVersion: app.getVersion(),
          targetVersion: updateManager!.snapshot().version!, record: record => saveInstallRecord(statusFile, record),
          prepare: async () => {
            const reserved = await setBackendUpdateLock(true)
            if (isQuitting) throw new Error('软件正在退出，已取消更新')
            if (reserved.resumable > activity.resumable) throw new Error('未完成任务数量已变化，请重新确认更新；已有结果保留')
            updateHandoff = true
            previousBackend = backendProcess
            await stopBackend()
            await waitBackendExit(previousBackend)
          },
          recover: async () => {
            if (isQuitting) return
            try {
              if (previousBackend && previousBackend.exitCode === null && previousBackend.signalCode === null) {
                backendProcess = previousBackend
                const health = await fetch(`http://127.0.0.1:${backendPort}/api/health`, { signal: AbortSignal.timeout(2500) }).then(result => result.json())
                validateIdentity({ ...health, port: backendPort }, app.getVersion(), backendInstance)
                backendVerified = true
              } else if (!backendVerified) await startBackend()
              await setBackendUpdateLock(false)
            } finally { updateHandoff = false }
          },
          quit: shutdownApp,
        })
      }
      return true
    },
  })
  if (process.platform === 'win32') {
    const notice = installStartupNotice(path.join(app.getPath('userData'), 'update-install-status.json'), app.getVersion(), process.execPath)
    if (notice) updateManager.showInstallNotice(notice)
  }
  updateManager.start()
  logDev('在线更新器已初始化；开发版不自动检查或执行安装。')
}
ipcMain.handle('updates:state', () => activeUpdater()?.snapshot())
ipcMain.handle('updates:check', () => activeUpdater()?.check())
ipcMain.handle('updates:download', () => activeUpdater()?.download())
ipcMain.handle('updates:pause', () => activeUpdater()?.pause())
ipcMain.handle('updates:install', event => { assertDirectorySender(event); return activeUpdater()?.install() })
ipcMain.handle('updates:presets', () => structuredClone(DEFAULT_UPDATE_PREFERENCES.sources))
ipcMain.handle('updates:probe', (event, preferences: UpdatePreferences) => {
  assertDirectorySender(event)
  if (!activeUpdater()) throw new Error('更新器尚未就绪')
  return activeUpdater()!.probeSources(preferences)
})
ipcMain.handle('updates:demo', (event, scenario: UpdateTestScenario | null) => {
  assertDirectorySender(event)
  if (app.isPackaged) throw new Error('更新演练仅限开发版')
  if (!activeUpdater()?.canSwitch()) throw new Error('请先暂停更新操作，再切换演练')
  updateDemo?.dispose(); updateDemo = null
  if (scenario !== null) updateDemo = createUpdateDemo({ development: !app.isPackaged, version: app.getVersion(), platform: `${process.platform}-${process.arch}`,
    directory: path.join(app.getPath('userData'), 'update-test'), scenario, activity: updateActivity,
    changed: state => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:changed', state) },
  })
  const state = activeUpdater()!.snapshot()
  mainWindow?.webContents.send('updates:changed', state)
  return state
})
ipcMain.handle('updates:preferences', (_event, preferences: UpdatePreferences) => {
  if (!updateManager) throw new Error('更新器尚未就绪')
  return activeUpdater()!.savePreferences(preferences)
})
ipcMain.handle('updates:reveal', async () => {
  if (!updateManager) throw new Error('更新器尚未就绪')
  shell.showItemInFolder(await activeUpdater()!.installerPath())
})

const PREPARE_ARG = '--videomatrix-prepare='
const PREPARE_FIELDS = new Set([
  'hook_full_duration', 'finished_hook',
  'task_name', 'hook_dir', 'body_dirs', 'body_mode', 'body_groups', 'bgm_dir', 'voice_dir', 'srt_dir',
  'hook_zoom_percent', 'body_zoom_percent',
  'watermark_path', 'base_out_dir', 't_hook', 't_body', 'total_clips',
  'target_count', 'hook_r', 'body_r', 'bgm_r', 'resolution', 'fps', 'bitrate',
  'random_resolution_enabled', 'random_resolution_min', 'random_resolution_max',
  'random_bitrate_enabled', 'random_bitrate_min', 'random_bitrate_max',
  'vol_orig', 'vol_hook_orig', 'vol_bgm', 'vol_voice', 'apply_bgm_to_hook',
  'apply_voice_to_hook', 'apply_srt_to_hook', 'apply_watermark_to_hook',
  'enable_srt', 'subtitle_y_percent', 'subtitle_font_size_percent', 'enable_gpu',
  'concurrent_tasks', 'enable_variants',
  'variant_master_pct', 'variant_seed',
  'enable_random_cover',
  'random_cover_mode',
])

interface PrepareRequest {
  config: Record<string, unknown>
  ackPath: string
  action: 'prepare' | 'preflight' | 'render'
  id: string
  confirm: boolean
  deadline: number
}

async function dispatchPrepare(request: PrepareRequest) {
  const win = mainWindow
  if (!win || !request.ackPath && request.action !== 'prepare') return
  const payload = JSON.stringify({
    action: request.action, id: request.id, config: request.config,
    confirm: request.confirm, deadline: request.deadline,
  }).replace(/</g, '\\u003c')
  let result
  try {
    result = await win.webContents.executeJavaScript('window.vmPrepared(' + payload + ')')
  } catch {
    result = { ok: false, render_started: null, message: '无法确认界面处理结果，请检查任务列表。' }
  }
  if (!request.ackPath) return
  try {
    fs.writeFileSync(request.ackPath, JSON.stringify(result), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  } catch (error) { errorDev('[Agent] acknowledgement failed: ' + String(error)) }
}

function readPrepareUpdate(argv: string[]): PrepareRequest | null {
  const argument = argv.find((value) => value.startsWith(PREPARE_ARG))
  if (!argument) return null
  const payloadPath = path.resolve(argument.slice(PREPARE_ARG.length))
  const tempDir = path.resolve(os.tmpdir()).toLowerCase()
  const validPayloadPath = path.dirname(payloadPath).toLowerCase() === tempDir
    && path.basename(payloadPath).startsWith('videomatrix-prepare-')
  if (!validPayloadPath) return null
  try {
    const payload = JSON.parse(fs.readFileSync(payloadPath, 'utf8')) as {
      version?: number
      config?: Record<string, unknown>
      ack_path?: string
      action?: string
      prepared_id?: string
      confirm_start?: boolean
      deadline?: number
    }
    const follow = payload.version === 2
    if (follow) {
      if (!['render', 'preflight'].includes(payload.action || '') ||
          !/^[a-f0-9-]{36}$/.test(payload.prepared_id || '') ||
          typeof payload.deadline !== 'number' || payload.deadline > Date.now() + 180000) return null
    } else if (payload.version !== 1 || !payload.config || typeof payload.config !== 'object') return null
    const ackPath = typeof payload.ack_path === 'string' ? path.resolve(payload.ack_path) : ''
    const validAckPath = ackPath
      && path.dirname(ackPath).toLowerCase() === tempDir
      && path.basename(ackPath).startsWith('videomatrix-prepare-ack-')
    return {
      config: Object.fromEntries(
        Object.entries(follow ? {} : payload.config || {}).filter(([key]) => PREPARE_FIELDS.has(key))
      ),
      ackPath: validAckPath ? ackPath : '',
      action: follow ? (payload.action === 'render' ? 'render' : 'preflight') : 'prepare',
      id: follow ? payload.prepared_id! : randomUUID(),
      confirm: follow && payload.confirm_start === true,
      deadline: payload.deadline || 0,
    }
  } catch (error) {
    errorDev(`[Agent] failed to read prepare payload: ${String(error)}`)
    return null
  } finally {
    try { fs.unlinkSync(payloadPath) } catch { /* one-shot file may already be gone */ }
  }
}

const isDev = process.env.NODE_ENV === 'development'
let backendPort = 0
const backendInstance = randomUUID()
let backendVerified = false
const backendStateRoot = variantComparison ? app.getPath('userData') : process.env.APPDATA || os.homedir()
const runtimeFile = path.join(backendStateRoot, 'VideoMatrix', 'desktop-runtime.json')
const hasSingleInstanceLock = app.requestSingleInstanceLock()
let pendingPrepareRequest = hasSingleInstanceLock ? readPrepareUpdate(process.argv) : null

function logDev(message: string) {
  if (isDev) {
    console.log(message)
  }
}

function errorDev(message: string) {
  if (isDev) {
    console.error(message)
  }
}

function getDevBackendDir(): string {
  return path.join(__dirname, '../../../backend')
}

/**
 * Locate the backend binary produced by PyInstaller.
 * In production it sits inside extraResources/backend/.
 * Returns null in dev mode (we use the Python interpreter instead).
 */
function getBundledBackendBinary(): string | null {
  if (isDev) return null
  const exeName = os.platform() === 'win32' ? 'videomatrix-backend.exe' : 'videomatrix-backend'
  const candidate = path.join(process.resourcesPath, 'backend', exeName)
  return fs.existsSync(candidate) ? candidate : null
}

async function startBackend(): Promise<void> {
  const bundled = getBundledBackendBinary()
  if (!bundled && !isDev) {
    throw new Error('安装目录缺少后端程序，请重新安装完整安装包。')
  }
  const child = spawn(bundled || (process.env.VIDEOMATRIX_PYTHON || (os.platform() === 'win32' ? 'python' : 'python3')),
    [...(bundled ? [] : ['run_backend.py']), '--port', '0', '--host', '127.0.0.1'], {
      cwd: bundled ? path.dirname(bundled) : getDevBackendDir(),
      stdio: 'pipe', windowsHide: true, detached: process.platform !== 'win32',
      env: {
        ...process.env,
        VIDEOMATRIX_INSTANCE: backendInstance,
        VIDEOMATRIX_VARIANT_COMPARE: variantComparison ? '1' : '0',
        ...(variantComparison ? { APPDATA: backendStateRoot } : {}),
        PYTHONIOENCODING: 'utf-8',
      },
    })
  backendProcess = child
  let errors = ''
  child.stderr?.on('data', data => { errors = (errors + data.toString()).slice(-4000) })
  child.stdin?.on('error', () => { /* Child may have exited before shutdown. */ })
  await new Promise<void>((resolve, reject) => {
    let settled = false
    let buffer = ''
    let checking = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => finish(new Error(`后端启动超时，可能安装不完整或被安全软件阻止。\n${errors}`)), 45000)
    child.on('error', error => finish(error))
    child.on('close', code => {
      if (!settled) finish(new Error(`后端启动失败（${code}）。\n${errors}`))
      else if (backendVerified && !isQuitting) {
        backendVerified = false
        dialog.showErrorBox('VideoMatrix 后端已退出', `请重新打开软件。\n${errors}`)
        void shutdownApp()
      }
    })
    child.stdout?.on('data', data => {
      buffer += data.toString()
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (!line.startsWith('VIDEOMATRIX_READY ') || checking || settled) continue
        checking = true
        void (async () => {
          try {
            const ready = JSON.parse(line.slice('VIDEOMATRIX_READY '.length))
            validateIdentity(ready, app.getVersion(), backendInstance)
            backendPort = ready.port
            while (!settled && !isQuitting) {
              let health: any
              try {
                const response = await fetch(`http://127.0.0.1:${backendPort}/api/health`, { signal: AbortSignal.timeout(1500) })
                if (response.ok) health = await response.json()
              } catch { /* Socket was bound before uvicorn finished startup. */ }
              if (health) {
                validateIdentity({ ...health, port: backendPort }, app.getVersion(), backendInstance)
                if (health.status !== 'ok') throw new Error('后端健康检查失败。')
                backendVerified = true
                try {
                  fs.mkdirSync(path.dirname(runtimeFile), { recursive: true })
                  const temporary = `${runtimeFile}.${backendInstance}.tmp`
                  fs.writeFileSync(temporary, JSON.stringify({ ...health, port: backendPort }), 'utf8')
                  fs.renameSync(temporary, runtimeFile)
                } catch (error) { errorDev(`无法保存本地连接信息：${String(error)}`) }
                finish()
                return
              }
              await new Promise(done => setTimeout(done, 150))
            }
          } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
        })()
      }
      if (buffer.length > 16000) buffer = buffer.slice(-16000)
    })
  })
}

async function stopBackend() {
  const child = backendProcess
  backendProcess = null
  backendVerified = false
  try {
    if (JSON.parse(fs.readFileSync(runtimeFile, 'utf8')).instance === backendInstance) fs.unlinkSync(runtimeFile)
  } catch { /* Another instance may own the discovery file. */ }
  if (!child?.pid || child.exitCode !== null) return
  // Kill only the process tree launched by this instance, including the
  // PyInstaller worker and FFmpeg children; never kill by executable name.
  if (process.platform === 'win32') {
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('close', () => resolve())
      killer.on('error', () => { child.stdin?.end(); child.kill(); resolve() })
    })
  } else {
    try { process.kill(-child.pid, 'SIGTERM') } catch { child.stdin?.end() }
    await new Promise(done => setTimeout(done, 500))
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* Already exited. */ }
  }
}

async function stopBackendTasks(timeoutMs = 2500) {
  if (!backendVerified) return
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const health = await fetch(`http://127.0.0.1:${backendPort}/api/health`, { signal: controller.signal }).then(r => r.json())
    validateIdentity({ ...health, port: backendPort }, app.getVersion(), backendInstance)
    await fetch(`http://127.0.0.1:${backendPort}/api/tasks/stop-all`, {
      method: 'POST',
      signal: controller.signal,
    })
  } catch {
    // Backend may already be down; closing should still proceed.
  } finally {
    clearTimeout(timer)
  }
}

async function shutdownApp() {
  if (isQuitting) return
  isQuitting = true
  updateManager?.dispose()
  updateDemo?.dispose()
  await stopBackendTasks()
  await stopBackend()
  mainWindow?.destroy()
  app.quit()
}

function createWindow() {
  Menu.setApplicationMenu(null)

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 1080,
    minWidth: 1280,
    minHeight: 1080,
    maxWidth: 1280,
    maxHeight: 1080,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    title: `VideoMatrix ${app.getVersion()}${variantComparison ? ' 对照测试版' : ''}`,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    show: false,
    titleBarStyle: 'hiddenInset',
  })

  mainWindow.on('page-title-updated', event => event.preventDefault())

  // 加载渲染进程
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || !pendingPrepareRequest) return
    const request = pendingPrepareRequest
    pendingPrepareRequest = null
    void dispatchPrepare(request)
  })

  mainWindow.on('close', (event) => {
    if (updateHandoff && !isQuitting) { event.preventDefault(); return }
    if (!isQuitting) {
      event.preventDefault()
      void shutdownApp()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function resolveDialogDefaultPath(rawPath?: string): string | undefined {
  if (!rawPath?.trim()) return undefined

  let candidate = path.resolve(rawPath.trim())
  try {
    if (fs.statSync(candidate).isFile()) candidate = path.dirname(candidate)
  } catch {
    let parent = candidate
    while (true) {
      const next = path.dirname(parent)
      if (next === parent) return undefined
      parent = next
      try {
        if (fs.statSync(parent).isDirectory()) {
          candidate = parent
          break
        }
      } catch { /* keep walking to the nearest existing parent */ }
    }
  }

  try {
    return fs.statSync(candidate).isDirectory() ? candidate : undefined
  } catch {
    return undefined
  }
}

// IPC 处理器
async function assertFilesystemIdle() {
  if (!backendVerified) throw new Error('无法确认混剪任务状态，暂不允许删除或改名。')
  let tasks: any
  try {
    const response = await fetch(`http://127.0.0.1:${backendPort}/api/tasks`, { signal: AbortSignal.timeout(2500) })
    if (!response.ok) throw new Error()
    tasks = await response.json()
  } catch { throw new Error('无法确认混剪任务状态，暂不允许删除或改名。') }
  if (!Array.isArray(tasks)) throw new Error('混剪任务状态异常，暂不允许删除或改名。')
  if (tasks.some(task => task.status === 'running' || task.status === 'pending' || task.stopping)) throw new Error('有混剪任务正在运行、排队或停止清理，请等待结束后再删除、改名。')
}
const directoryActions = createDirectoryActions({
  assertIdle: assertFilesystemIdle,
  protectedPaths: [os.homedir(), app.getAppPath(), process.resourcesPath, path.dirname(runtimeFile), app.getPath('userData')],
  trashItem: file => shell.trashItem(file),
  confirmTrash: async (paths, folders) => {
    if (!mainWindow) return false
    const result = await dialog.showMessageBox(mainWindow, { type: 'warning', title: '移入回收站',
      message: `将 ${paths.length - folders} 个文件、${folders} 个文件夹移入系统回收站？`,
      detail: `文件夹内的内容也会一起移入回收站；链接仅移除链接本身。可从系统回收站恢复；不会永久删除。\n\n${paths.join('\n')}`,
      buttons: ['取消', '移入回收站'], defaultId: 0, cancelId: 0, noLink: true })
    return result.response === 1
  },
})
function assertDirectorySender(event: Electron.IpcMainInvokeEvent) {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('无法访问文件管理功能。')
}
ipcMain.handle('directory:rename', async (event, parent: string, item: string, name: string) => {
  assertDirectorySender(event)
  return directoryActions.rename(parent, item, name)
})
ipcMain.handle('directory:trash', async (event, parent: string, items: string[]) => {
  assertDirectorySender(event)
  return directoryActions.trash(parent, items)
})
ipcMain.handle('directory:copy', async (event, parent: string, items: string[]) => {
  assertDirectorySender(event)
  clipboard.writeText((await directoryActions.targets(parent, items)).join('\n'))
})
ipcMain.handle('directory:reveal', async (event, parent: string, item: string) => {
  assertDirectorySender(event)
  const [file] = await directoryActions.targets(parent, [item])
  shell.showItemInFolder(file)
})
ipcMain.handle('directory:open', async (event, parent: string, item: string) => {
  assertDirectorySender(event)
  const [file] = await directoryActions.targets(parent, [item])
  if (/\.(exe|com|msi|bat|cmd|ps1|vbs|js|lnk|url|app|sh|command)$/i.test(file)) {
    const result = await dialog.showMessageBox(mainWindow!, { type: 'warning', title: '打开文件', message: '此文件可能执行程序或打开外部链接，确认打开？', detail: file, buttons: ['取消', '打开'], defaultId: 0, cancelId: 0, noLink: true })
    if (result.response !== 1) return
  }
  const error = await shell.openPath(file)
  if (error) throw new Error(`无法打开文件：${error}`)
})
ipcMain.handle('directory:menu', async (event, parent: string, items: string[]) => {
  assertDirectorySender(event)
  await directoryActions.targets(parent, items)
  let idle = false
  try { await assertFilesystemIdle(); idle = true } catch { /* Read-only menu items remain available. */ }
  return new Promise<DirectoryAction | null>(resolve => {
    let action: DirectoryAction | null = null
    const choose = (value: DirectoryAction) => { action = value }
    const menu = Menu.buildFromTemplate([
      { label: '打开', enabled: items.length === 1, click: () => choose('open') },
      { label: '在系统文件管理器中显示', enabled: items.length === 1, click: () => choose('reveal') },
      { label: '复制完整路径', click: () => choose('copy') },
      { type: 'separator' },
      { label: '重命名', accelerator: 'F2', enabled: idle && items.length === 1, click: () => choose('rename') },
      { label: `移入回收站（${items.length} 项）`, enabled: idle, click: () => choose('trash') },
      ...(!idle ? [{ label: '任务运行中或状态不可用：暂禁删除、改名', enabled: false }] : []),
    ])
    menu.popup({ window: mainWindow!, callback: () => resolve(action) })
  })
})
const readNativeThumbnail = createThumbnailReader(async file => {
  const thumbnail = await nativeImage.createThumbnailFromPath(file, { width: 192, height: 128 })
  return thumbnail.isEmpty() ? null : thumbnail.resize({ width: 192 }).toDataURL()
})
ipcMain.handle('directory:thumbnail', (event, file: string) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return null
  return readNativeThumbnail(file)
})
ipcMain.handle('directory:list', async (event, directory?: string) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('无法访问目录浏览器。')
  try {
    if (directory !== undefined && typeof directory !== 'string') throw new Error('目录路径无效。')
    return await listDirectory(directory)
  } catch (error: any) {
    const messages: Record<string, string> = {
      ENOENT: '文件夹不存在，请检查路径。', ENOTDIR: '请选择文件夹路径。',
      EACCES: '没有权限读取该文件夹。', EPERM: '没有权限读取该文件夹。',
    }
    throw new Error(messages[error.code] || '无法读取文件夹，请检查路径或权限。')
  }
})
ipcMain.handle('directory:create', async (event, parent: string, name: string) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error('无法访问目录浏览器。')
  try { return await createDirectory(parent, name) }
  catch (error: any) {
    const messages: Record<string, string> = {
      EEXIST: '同名文件或文件夹已存在，请换个名称。',
      EACCES: '没有权限在当前目录创建文件夹，请选择其他目录。',
      EPERM: '没有权限在当前目录创建文件夹，请选择其他目录。',
      ENOENT: '当前目录已不存在，请刷新或选择其他目录。',
      ENOTDIR: '当前路径不是文件夹，请选择其他目录。',
      ENOSPC: '磁盘空间不足，无法创建文件夹。',
      ENAMETOOLONG: '名称或路径太长，请缩短名称。',
      EROFS: '当前目录位于只读磁盘，无法创建文件夹。',
    }
    throw new Error(messages[error.code] || (error.code ? '创建失败，请检查名称和目录权限。' : error.message))
  }
})
ipcMain.handle('dialog:openDirectory', async (_, defaultPath?: string, multi = false) => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: multi ? ['openDirectory', 'multiSelections'] : ['openDirectory'],
    defaultPath: resolveDialogDefaultPath(defaultPath),
  })
  if (result.canceled) return null
  return multi ? result.filePaths : result.filePaths[0]
})

ipcMain.handle('dialog:openFile', async (_, filters, defaultPath?: string) => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: filters || [{ name: 'All Files', extensions: ['*'] }],
    defaultPath: resolveDialogDefaultPath(defaultPath),
  })
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle('dialog:saveText', async (_, defaultName: string, content: string, filters) => {
  if (!mainWindow) return null
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName,
    filters: filters || [{ name: 'Text', extensions: ['txt'] }],
  })
  if (result.canceled || !result.filePath) return null
  fs.writeFileSync(result.filePath, content, 'utf8')
  return result.filePath
})

ipcMain.handle('shell:openPath', async (_, filePath: string) => {
  await shell.openPath(filePath)
})

ipcMain.handle('app:getBackendPort', () => backendPort)

// 应用生命周期
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, commandLine) => {
    const request = readPrepareUpdate(commandLine)
    if (request) {
      if (mainWindow && !mainWindow.webContents.isLoadingMainFrame()) void dispatchPrepare(request)
      else pendingPrepareRequest = request
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    try {
      await startBackend()
      if (!isQuitting) { createWindow(); setupUpdates() }
    } catch (error) {
      dialog.showErrorBox('VideoMatrix 启动失败', String(error))
      await shutdownApp()
    }
  })

  app.on('window-all-closed', () => {
    if (!isQuitting) {
      void shutdownApp()
    }
  })

  app.on('activate', () => {
    if (mainWindow === null && backendVerified && !isQuitting) {
      createWindow()
    }
  })

  app.on('before-quit', event => {
    if (updateHandoff && !isQuitting) { event.preventDefault(); return }
    if (!isQuitting) {
      event.preventDefault()
      void shutdownApp()
    }
  })
}
