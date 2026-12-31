const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const esbuild = require('esbuild')
const fs = require('node:fs')
const os = require('node:os')

function load(source) {
  const filename = path.resolve(__dirname, '../', source)
  const result = esbuild.buildSync({ entryPoints: [filename], bundle: true,
    platform: 'node', format: 'cjs', packages: 'external', write: false })
  const mod = new Module(filename, module)
  mod.paths = Module._nodeModulePaths(path.dirname(filename))
  mod._compile(result.outputFiles[0].text, filename)
  return mod.exports
}

test('framing preview sends only source paths to the current backend and preserves cancellation', async () => {
  const previousWindow = global.window
  const previousFetch = global.fetch
  try {
    global.window = { electronAPI: { getBackendPort: async () => 54321 } }
    let call
    global.fetch = async (...args) => { call = args; return { ok: true, json: async () => ({ image_url: 'data:image/jpeg;base64,test' }) } }
    const { api } = load('src/renderer/api/client.ts')
    const controller = new AbortController()
    await api.framingPreview(['C:\\素材\\Hook', 'D:\\Body'], controller.signal)
    assert.equal(call[0], 'http://127.0.0.1:54321/api/framing/preview')
    assert.equal(call[1].method, 'POST')
    assert.deepEqual(JSON.parse(call[1].body), { paths: ['C:\\素材\\Hook', 'D:\\Body'] })
    assert.equal(call[1].signal, controller.signal)
    controller.abort()
    assert.equal(call[1].signal.aborted, true)
    global.fetch = async () => ({ ok: false, status: 429, json: async () => ({ detail: '另一个预览正在取帧' }) })
    await assert.rejects(api.framingPreview(['source']), /另一个预览正在取帧/)
  } finally { global.window = previousWindow; global.fetch = previousFetch }
})

test('task resume posts the original task ID without resubmitting edited settings', async () => {
  const previousWindow = global.window, previousFetch = global.fetch
  try {
    global.window = { electronAPI: { getBackendPort: async () => 54321 } }
    let call
    global.fetch = async (...args) => { call = args; return { ok: true, json: async () => ({ task_id: 'original-task' }) } }
    const { api } = load('src/renderer/api/client.ts')
    const result = await api.resumeTask('original-task')
    assert.equal(result.task_id, 'original-task')
    assert.equal(call[0], 'http://127.0.0.1:54321/api/tasks/original-task/resume')
    assert.equal(call[1].method, 'POST')
    assert.equal(call[1].body, undefined)
    global.fetch = async () => ({ ok: false, status: 409, json: async () => ({ detail: '停止清理中' }) })
    await assert.rejects(api.resumeTask('original-task'), /停止清理中/)
  } finally { global.window = previousWindow; global.fetch = previousFetch }
})

test('source zoom defaults, persistence and ten-group migration preserve existing parameters', () => {
  let saved = null
  global.localStorage = { getItem: () => saved, setItem: (key, value) => { if (key === 'vm-config') saved = value } }
  let { useStore } = load('src/renderer/store.ts')
  assert.equal(useStore.getState().config.hook_zoom_percent, 100)
  assert.equal(useStore.getState().config.body_zoom_percent, 100)
  assert.equal(useStore.getState().config.body_groups.length, 4)
  const groups = Array.from({ length: 10 }, (_, i) => ({ enabled: true, folder: `group-${i}`, clip_count: 1, clip_duration: 2 }))
  useStore.getState().setConfig({ hook_zoom_percent: 150, body_zoom_percent: 200, body_groups: groups, bitrate: '9000k' })
  ;({ useStore } = load('src/renderer/store.ts'))
  const config = useStore.getState().config
  assert.equal(config.hook_zoom_percent, 150)
  assert.equal(config.body_zoom_percent, 200)
  assert.equal(config.body_groups.length, 10)
  assert.equal(config.body_groups[9].folder, 'group-9')
  assert.equal(config.bitrate, '9000k')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  const request = normalizeConfigForRequest({ ...config, body_mode: 'grouped' })
  assert.equal(request.total_clips, 11)
  assert.equal(request.body_groups[9].folder, 'group-9')
  assert.equal(request.hook_zoom_percent, 150)
  assert.throws(() => normalizeConfigForRequest({ ...config, body_zoom_percent: 99 }), /100–300/)
  assert.throws(() => normalizeConfigForRequest({ ...config, body_groups: [...groups, groups[0]] }), /10/)
})

test('directory browser shows files, folders and empty directories without selecting a file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'videomatrix-browser-'))
  try {
    fs.mkdirSync(path.join(root, 'Empty'))
    fs.mkdirSync(path.join(root, '素材目录'))
    fs.writeFileSync(path.join(root, 'video.mp4'), '')
    fs.writeFileSync(path.join(root, '.hidden.txt'), '')
    const { listDirectory } = load('src/main/directoryBrowser.ts')
    const result = await listDirectory(root)
    assert.equal(result.path, root)
    assert.deepEqual(result.entries.map(row => row.directory), [true, true, false, false])
    assert(result.entries.some(row => row.name === 'video.mp4' && !row.directory))
    assert(result.entries.some(row => row.name === '.hidden.txt'))
    const media = result.entries.find(row => row.name === 'video.mp4')
    assert.equal(media.size, 0)
    assert.equal(media.modifiedAt, fs.statSync(media.path).mtimeMs)
    assert.equal(result.entries.find(row => row.name === 'Empty').size, null)
    assert.equal((await listDirectory(path.join(root, 'Empty'))).entries.length, 0)
    await assert.rejects(listDirectory(path.join(root, 'missing')), { code: 'ENOENT' })
    await assert.rejects(listDirectory(path.join(root, 'video.mp4')), { code: 'ENOTDIR' })
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('new folders are created only under the selected parent, never overwrite existing items', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'videomatrix-create-folder-'))
  try {
    const { createDirectory, listDirectory } = load('src/main/directoryBrowser.ts')
    const result = await createDirectory(root, '测试产出')
    assert.equal(result, path.join(root, '测试产出'))
    assert(fs.statSync(result).isDirectory())
    assert((await listDirectory(root)).entries.some(entry => entry.name === '测试产出' && entry.directory))
    await assert.rejects(createDirectory(root, '测试产出'), { code: 'EEXIST' })
    fs.writeFileSync(path.join(root, 'existing.txt'), 'keep')
    await assert.rejects(createDirectory(root, 'existing.txt'), { code: 'EEXIST' })
    assert.equal(fs.readFileSync(path.join(root, 'existing.txt'), 'utf8'), 'keep')
    for (const name of ['', '.', '..', '../outside', 'a/b', 'a\\b', 'C:\\outside', 'bad*name', 'CON', 'nul.txt', 'name.', 'name ', '\0']) {
      await assert.rejects(createDirectory(root, name), /名称无效/)
    }
    await assert.rejects(createDirectory('relative', 'test'), /路径无效/)
    await assert.rejects(createDirectory(root, 'x'.repeat(256)), /太长/)
    await assert.rejects(createDirectory(path.join(root, 'missing'), 'test'), { code: 'ENOENT' })
    assert.deepEqual(fs.readdirSync(root).sort(), ['existing.txt', '测试产出'].sort())
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('file management validates exact children, protects directories and never falls back from trash failures', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'videomatrix-management-'))
  try {
    const { createDirectoryActions } = load('src/main/directoryActions.ts')
    const files = ['a.mp4', 'b.mp4'].map(name => path.join(root, name))
    for (const file of files) fs.writeFileSync(file, 'keep')
    const protectedDir = path.join(root, 'protected')
    fs.mkdirSync(protectedDir)
    let active = false, confirmations = 0, trashCalls = 0, confirm = true
    const actions = createDirectoryActions({ protectedPaths: [protectedDir],
      assertIdle: async () => { if (active) throw Error('任务运行中') },
      confirmTrash: async paths => { confirmations += 1; assert.equal(paths.length, 2); return confirm },
      trashItem: async () => { trashCalls += 1; throw Error('系统回收站不可用') } })
    await assert.rejects(actions.trash(root, [files[0], path.join(root, '..', 'outside')]), /当前目录/)
    await assert.rejects(actions.trash(root, [root]), /当前目录/)
    await assert.rejects(actions.trash(root, [protectedDir]), /不能删除/)
    assert.equal((await actions.targets(root, [protectedDir])).length, 1, 'Read-only reveal/copy are allowed')
    assert.equal(confirmations, 0)
    active = true
    await assert.rejects(actions.trash(root, files), /任务运行中/)
    await assert.rejects(actions.rename(root, files[0], 'renamed'), /任务运行中/)
    assert.equal(confirmations, 0)
    active = false; confirm = false
    assert.equal((await actions.trash(root, files)).cancelled, true)
    assert.equal(trashCalls, 0)
    confirm = true
    const result = await actions.trash(root, files)
    assert.equal(result.removed.length, 0)
    assert.equal(result.failed.length, 2)
    assert.equal(trashCalls, 2)
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), 'keep')
    const activeAfterConfirm = createDirectoryActions({ protectedPaths: [],
      assertIdle: async () => { if (active) throw Error('任务运行中') },
      confirmTrash: async () => { active = true; return true },
      trashItem: async () => { throw Error('must not be called') } })
    await assert.rejects(activeAfterConfirm.trash(root, files), /任务运行中/)
    for (const file of files) assert(fs.existsSync(file))
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('native rename preserves extensions and refuses existing destinations for files and folders', { skip: !['win32', 'darwin'].includes(process.platform) }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'videomatrix-rename-'))
  try {
    const { createDirectoryActions } = load('src/main/directoryActions.ts')
    const { renameWithoutReplace } = load('src/main/renameWithoutReplace.ts')
    const actions = createDirectoryActions({ protectedPaths: [], assertIdle: async () => {}, confirmTrash: async () => false, trashItem: async () => {} })
    const file = path.join(root, '素材.mp4'), other = path.join(root, '已有.mp4')
    fs.writeFileSync(file, 'original'); fs.writeFileSync(other, 'existing')
    await assert.rejects(actions.rename(root, file, '已有'), /不会覆盖/)
    await assert.rejects(actions.rename(root, file, '../outside'), /名称无效/)
    await assert.rejects(renameWithoutReplace(file, other))
    assert.equal(fs.readFileSync(other, 'utf8'), 'existing')
    const changed = await actions.rename(root, file, '新素材')
    assert.equal(changed, path.join(root, '新素材.mp4'))
    assert.equal(fs.readFileSync(changed, 'utf8'), 'original')
    fs.mkdirSync(path.join(root, 'Folder')); fs.mkdirSync(path.join(root, 'ExistingFolder'))
    await assert.rejects(renameWithoutReplace(path.join(root, 'Folder'), path.join(root, 'ExistingFolder')))
    assert(fs.statSync(path.join(root, 'Folder')).isDirectory())
    const next = await actions.rename(root, path.join(root, 'Folder'), 'RenamedFolder')
    assert(fs.statSync(next).isDirectory())
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('rename and trash remap asset references and descendants without changing sibling prefixes', () => {
  const { remapPath, remapConfiguredPaths } = load('src/renderer/directoryPathUpdates.ts')
  const changes = [{ from: 'C:\\assets\\Old', to: 'C:\\assets\\New' }]
  assert.equal(remapPath('c:\\assets\\old\\child', changes), 'C:\\assets\\New\\child')
  assert.equal(remapPath('C:\\assets\\Older', changes), 'C:\\assets\\Older')
  const config = { hook_dir: 'C:\\assets\\Old', body_dirs: ['C:\\assets\\Old\\child', 'C:\\assets\\Other'],
    body_groups: [{ enabled: true, folder: 'C:\\assets\\Old', clip_count: 2 }],
    bgm_tracks: { full: { path: 'C:\\assets\\Old\\music.wav', enabled: true } }, bgm_dir: '', base_out_dir: 'D:\\output' }
  const renamed = remapConfiguredPaths(config, changes)
  assert.equal(renamed.hook_dir, 'C:\\assets\\New')
  assert.equal(renamed.bgm_tracks.full.path, 'C:\\assets\\New\\music.wav')
  const removed = remapConfiguredPaths(config, [{ from: 'C:\\assets\\Old', to: null }])
  assert.equal(removed.hook_dir, '')
  assert.deepEqual(removed.body_dirs, ['C:\\assets\\Other'])
  assert.equal(removed.body_groups[0].folder, '')
  assert.equal(removed.bgm_tracks.full.path, '')
  assert.equal(removed.base_out_dir, undefined)
})

test('directory view sorts naturally with folders first and unknown metadata last', () => {
  const { sortDirectoryEntries, formatFileSize, formatModifiedAt } = load('src/renderer/directoryView.ts')
  const rows = [
    { name: 'video10.mp4', directory: false, size: 2048, modifiedAt: 2000 },
    { name: 'video2.mp4', directory: false, size: 0, modifiedAt: 1000 },
    { name: 'unknown.mp4', directory: false, size: null, modifiedAt: null },
    { name: 'folder', directory: true, size: null, modifiedAt: 500 },
  ]
  assert.deepEqual(sortDirectoryEntries(rows, 'name', false).map(r => r.name), ['folder', 'unknown.mp4', 'video2.mp4', 'video10.mp4'])
  assert.deepEqual(sortDirectoryEntries(rows, 'modifiedAt', true).map(r => r.name), ['folder', 'video10.mp4', 'video2.mp4', 'unknown.mp4'])
  assert.deepEqual(sortDirectoryEntries(rows, 'modifiedAt', false).map(r => r.name), ['folder', 'video2.mp4', 'video10.mp4', 'unknown.mp4'])
  assert.equal(sortDirectoryEntries(rows, 'size', true)[1].name, 'video10.mp4')
  assert.equal(rows[0].name, 'video10.mp4', 'Sorting must not mutate the original listing')
  assert.equal(formatFileSize(0), '0 B')
  assert.equal(formatFileSize(2048), '2.0 KB')
  assert.equal(formatFileSize(null), '—')
  assert.equal(formatModifiedAt(null), '—')
})

test('browser favorites, view and sorting persist independently of mixing config', () => {
  let saved
  global.localStorage = { getItem: () => saved, setItem: (key, value) => { assert.equal(key, 'vm-directory-browser'); saved = value } }
  const { readBrowserPreferences, writeBrowserPreferences, favoriteName } = load('src/renderer/directoryView.ts')
  assert.equal(readBrowserPreferences().view, 'thumbnails')
  writeBrowserPreferences({ view: 'details', sort: 'modifiedAt', descending: true, favorites: ['C:\\素材', 'D:\\音乐'] })
  assert.deepEqual(readBrowserPreferences().favorites, ['C:\\素材', 'D:\\音乐'])
  assert.equal(readBrowserPreferences().view, 'details')
  assert.equal(readBrowserPreferences().descending, true)
  assert.equal(favoriteName('D:\\音乐'), '音乐')
  saved = '{invalid'
  assert.equal(readBrowserPreferences().sort, 'name')
  saved = JSON.stringify({ view: 'invalid', favorites: [null, '', 'a', 'a'] })
  assert.deepEqual(readBrowserPreferences().favorites, ['a'])
  global.localStorage = { getItem: () => { throw Error('blocked') }, setItem: () => { throw Error('blocked') } }
  assert.equal(readBrowserPreferences().view, 'thumbnails')
  assert.doesNotThrow(() => writeBrowserPreferences(readBrowserPreferences()))
})

test('native thumbnails deduplicate, cache, invalidate and limit concurrent OS requests', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'videomatrix-thumbnails-'))
  try {
    const { createThumbnailReader } = load('src/main/nativeThumbnails.ts')
    let active = 0, peak = 0, calls = 0
    const read = createThumbnailReader(async () => {
      calls += 1; active += 1; peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active -= 1
      return 'data:image/png;base64,test'
    })
    const files = Array.from({ length: 6 }, (_, i) => path.join(root, `${i}.mp4`))
    for (const file of files) fs.writeFileSync(file, 'fixture')
    await Promise.all([read(files[0]), read(files[0]), ...files.map(read)])
    assert.equal(calls, 6)
    assert.equal(peak, 2)
    await read(files[0]); assert.equal(calls, 6)
    fs.appendFileSync(files[0], 'changed')
    await read(files[0]); assert.equal(calls, 7)
    assert.equal(await read('relative.mp4'), null)
    assert.equal(await read(path.join(root, 'missing.mp4')), null)
    assert.equal(await read(path.join(root, 'text.txt')), null)
    const failure = createThumbnailReader(async () => { throw Error('unsupported codec') })
    assert.equal(await failure(files[0]), null)
    assert.equal(await read(files[1]), 'data:image/png;base64,test')
  } finally { fs.rmSync(root, { recursive: true }) }
})

test('three-track migration preserves legacy audio and makes Body-duration conversion explicit', () => {
  const { migrateBgmConfig } = load('src/renderer/bgmConfig.ts')
  const body = migrateBgmConfig({ bgm_dir: 'body music', vol_bgm: 45, bgm_r: .7,
    apply_bgm_to_hook: false, duration_mode: 'bgm' })
  assert.equal(body.tracks.full.path, '')
  assert.equal(body.tracks.body.path, 'body music')
  assert.equal(body.tracks.body.volume, 45)
  assert.equal(body.tracks.body.overlap, .7)
  assert.equal(body.durationMode, 'clips')
  assert.match(body.notice, /全片 BGM/)
  const full = migrateBgmConfig({ bgm_dir: 'full music', apply_bgm_to_hook: true, duration_mode: 'bgm' })
  assert.equal(full.durationMode, 'bgm')
  assert.equal(full.notice, null)
  assert.equal(migrateBgmConfig({ bgm_tracks: body.tracks, duration_mode: 'clips' }).notice, null)
})

test('three-track settings normalize numeric values and disabled full track cancels master duration', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  let config = useStore.getState().config
  const tracks = { ...config.bgm_tracks,
    full: { ...config.bgm_tracks.full, path: ' full.wav ', volume: '0' },
    hook: { ...config.bgm_tracks.hook, enabled: true, path: 'hook.wav', fade_in: '0.5', fade_out: '1' } }
  useStore.getState().setConfig({ bgm_tracks: tracks, duration_mode: 'bgm', finished_hook: true })
  config = normalizeConfigForRequest(useStore.getState().config)
  assert.equal(config.bgm_dir, 'full.wav')
  assert.equal(config.bgm_tracks.full.volume, 0)
  assert.equal(config.bgm_tracks.hook.fade_in, .5)
  assert.equal(config.duration_mode, 'bgm')
  assert.equal(config.finished_hook, true)
  useStore.getState().setConfig({ bgm_tracks: { ...tracks, full: { ...tracks.full, enabled: false } } })
  assert.equal(useStore.getState().config.duration_mode, 'clips')
  assert.equal(useStore.getState().config.bgm_tracks.hook.path, 'hook.wav')
  config = normalizeConfigForRequest({ ...config, bgm_tracks: { ...config.bgm_tracks,
    body: { ...config.bgm_tracks.body, enabled: false, fade_in: '', overlap: '' } } })
  assert.equal(config.bgm_tracks.body.fade_in, 0)
  assert.equal(config.bgm_tracks.body.overlap, .3)
})

test('random short-music stitching survives settings migration and request normalization', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const { migrateBgmConfig } = load('src/renderer/bgmConfig.ts')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  const cfg = useStore.getState().config
  assert.equal(cfg.bgm_tracks.body.short_behavior, 'shuffle')
  for (const short_behavior of ['loop', 'stop']) {
    const saved = { bgm_tracks: { body: { enabled: true, path: 'music', short_behavior } } }
    assert.equal(migrateBgmConfig(saved).tracks.body.short_behavior, short_behavior)
  }
  const tracks = { ...cfg.bgm_tracks, body: { ...cfg.bgm_tracks.body,
    path: ' body music ', enabled: true, short_behavior: 'shuffle' } }
  const migrated = migrateBgmConfig({ bgm_tracks: tracks, duration_mode: 'clips' })
  assert.equal(migrated.tracks.body.short_behavior, 'shuffle')
  const normalized = normalizeConfigForRequest({ ...cfg, bgm_tracks: migrated.tracks, duration_mode: 'clips' })
  assert.equal(normalized.bgm_tracks.body.path, 'body music')
  assert.equal(normalized.bgm_tracks.body.short_behavior, 'shuffle')
  assert.equal(normalized.bgm_tracks.full.short_behavior, 'loop')
  assert.equal(normalized.bgm_tracks.hook.short_behavior, 'loop')
})

test('BGM removal restores clip mode while preserving manual and audio settings', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  useStore.getState().setConfig({ bgm_dir: 'music', duration_mode: 'bgm', total_clips: 7, vol_bgm: 45 })
  assert.equal(useStore.getState().config.duration_mode, 'bgm')
  useStore.getState().setConfig({ bgm_dir: '  ' })
  assert.equal(useStore.getState().config.duration_mode, 'clips')
  assert.equal(useStore.getState().config.total_clips, 7)
  assert.equal(useStore.getState().config.vol_bgm, 45)
  useStore.getState().setConfig({ bgm_dir: 'new music' })
  assert.equal(useStore.getState().config.duration_mode, 'clips')
})

test('output defaults are 1080p 8000k 30fps GPU enabled, saved choices remain intact', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  let config = load('src/renderer/store.ts').useStore.getState().config
  assert.equal(config.resolution, '1080*1920')
  assert.equal(config.bitrate, '8000k')
  assert.equal(config.fps, '30')
  assert.equal(config.enable_gpu, true)
  global.localStorage = { getItem: () => JSON.stringify({ bitrate: '12000k', fps: '24', enable_gpu: false }), setItem: () => {} }
  config = load('src/renderer/store.ts').useStore.getState().config
  assert.equal(config.bitrate, '12000k')
  assert.equal(config.fps, '24')
  assert.equal(config.enable_gpu, false)
})

test('random output settings default off and persist independently of variants and fixed values', () => {
  let saved = null
  global.localStorage = { getItem: () => saved, setItem: (key, value) => { if (key === 'vm-config') saved = value } }
  let { useStore } = load('src/renderer/store.ts')
  const defaults = useStore.getState().config
  assert.equal(defaults.random_resolution_enabled, false)
  assert.equal(defaults.random_resolution_min, 1080)
  assert.equal(defaults.random_resolution_max, 1440)
  assert.equal(defaults.random_bitrate_enabled, false)
  assert.equal(defaults.random_bitrate_min, 8000)
  assert.equal(defaults.random_bitrate_max, 14000)
  useStore.getState().setConfig({ resolution: '1920*1080', bitrate: '12000k', enable_variants: false,
    random_resolution_enabled: true, random_resolution_min: '1098', random_resolution_max: '1440',
    random_bitrate_enabled: true, random_bitrate_min: '9000', random_bitrate_max: '16000' })
  useStore.getState().setConfig({ random_resolution_enabled: false, random_bitrate_enabled: false })
  ;({ useStore } = load('src/renderer/store.ts'))
  const config = useStore.getState().config
  assert.equal(config.enable_variants, false)
  assert.equal(config.resolution, '1920*1080')
  assert.equal(config.bitrate, '12000k')
  assert.equal(config.random_resolution_enabled, false)
  assert.equal(config.random_bitrate_enabled, false)
  assert.equal(config.random_resolution_min, '1098')
  assert.equal(config.random_resolution_max, '1440')
  assert.equal(config.random_bitrate_min, '9000')
  assert.equal(config.random_bitrate_max, '16000')
})

test('random requests normalize active integers and discard hidden invalid ranges without changing saved values', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  const base = useStore.getState().config
  const active = normalizeConfigForRequest({ ...base, enable_variants: false,
    random_resolution_enabled: true, random_resolution_min: '1080', random_resolution_max: '1440',
    random_bitrate_enabled: true, random_bitrate_min: '8000', random_bitrate_max: '14000' })
  assert.equal(active.enable_variants, false)
  assert.equal(active.random_resolution_enabled, true)
  assert.equal(active.random_bitrate_enabled, true)
  for (const [key, value] of Object.entries({ random_resolution_min: 1080, random_resolution_max: 1440,
    random_bitrate_min: 8000, random_bitrate_max: 14000 })) assert.equal(active[key], value)
  const hidden = { ...active, random_resolution_enabled: false, random_bitrate_enabled: false,
    random_resolution_min: '', random_resolution_max: 'invalid', random_bitrate_min: '-1', random_bitrate_max: '0', bitrate: '12000k' }
  const inactive = normalizeConfigForRequest(hidden)
  assert.equal(inactive.random_resolution_min, 1080)
  assert.equal(inactive.random_resolution_max, 1440)
  assert.equal(inactive.random_bitrate_min, 8000)
  assert.equal(inactive.random_bitrate_max, 14000)
  assert.equal(inactive.bitrate, '12000k')
  assert.equal(inactive.resolution, '1080*1920')
  assert.equal(hidden.random_resolution_min, '')
  assert.equal(hidden.random_bitrate_min, '-1')
})

test('random output validation enforces exact even aspect ratios, active ranges and an 8K size budget', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const base = load('src/renderer/store.ts').useStore.getState().config
  const { getRandomResolutionOptions, validateRandomOutputConfig, normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  for (const resolution of ['1080*1920', '1920x1080', ' 1080 × 1920 ']) {
    const options = getRandomResolutionOptions(resolution, 1080, 1440)
    assert.equal(options.count, 21)
    assert.equal(options.step, 18)
    assert.equal(options.first, 1080)
    assert.equal(options.last, 1440)
    assert.equal(Math.max(options.maxWidth, options.maxHeight), 2560)
  }
  const active = { ...base, random_resolution_enabled: true, random_bitrate_enabled: true }
  assert.equal(validateRandomOutputConfig(active), null)
  assert.equal(validateRandomOutputConfig({ ...active, random_resolution_min: 1440, random_resolution_max: 1440,
    random_bitrate_min: 100, random_bitrate_max: 200000 }), null)
  for (const [patch, message] of [
    [{ random_resolution_min: 1080.5 }, /整数/], [{ random_resolution_min: '' }, /整数/],
    [{ random_resolution_min: 127 }, /整数/], [{ random_resolution_max: 7681 }, /整数/],
    [{ random_resolution_min: 1440, random_resolution_max: 1080 }, /下限不能大于上限/],
    [{ random_resolution_min: 1081, random_resolution_max: 1081 }, /没有保持当前宽高比/],
    [{ resolution: 'invalid' }, /比例依据/], [{ resolution: '0*1920' }, /比例依据/],
    [{ resolution: '2*2000000' }, /尺寸预算/],
    [{ resolution: '1*1', random_resolution_min: 6000, random_resolution_max: 6000 }, /尺寸预算/],
    [{ random_bitrate_min: 99 }, /整数/], [{ random_bitrate_max: 200001 }, /整数/],
    [{ random_bitrate_min: '8000.1' }, /整数/], [{ random_bitrate_max: '' }, /整数/],
    [{ random_bitrate_min: 14000, random_bitrate_max: 8000 }, /下限不能大于上限/],
  ]) {
    assert.match(validateRandomOutputConfig({ ...active, ...patch }), message)
    assert.throws(() => normalizeConfigForRequest({ ...active, ...patch }), message)
  }
  assert.equal(validateRandomOutputConfig({ ...active, resolution: '1*1', random_resolution_min: 5948, random_resolution_max: 5948 }), null)
  assert.match(validateRandomOutputConfig({ ...active, resolution: '1*1', random_resolution_min: 5950, random_resolution_max: 5950 }), /尺寸预算/)
})

test('desktop prepare allowlist forwards all six random output settings', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/main/main.ts'), 'utf8')
  const fields = source.match(/const PREPARE_FIELDS = new Set\(\[([\s\S]*?)\]\)/)[1]
  for (const name of ['random_resolution_enabled', 'random_resolution_min', 'random_resolution_max',
    'random_bitrate_enabled', 'random_bitrate_min', 'random_bitrate_max']) assert(fields.includes(`'${name}'`))
})

test('full Body flags survive request normalization and ignore disabled duration values', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  const base = useStore.getState().config
  const normal = normalizeConfigForRequest({ ...base, body_full_duration: true, t_body: '', body_r: '' })
  assert.equal(normal.body_full_duration, true)
  assert.equal(normal.t_body, 3)
  assert.equal(normal.body_r, 0)
  const grouped = normalizeConfigForRequest({ ...base, body_mode: 'grouped', body_groups: [
    { enabled: true, folder: 'a', clip_count: 2, clip_duration: '', full_duration: true },
    { enabled: true, folder: 'b', clip_count: 1, clip_duration: 4, full_duration: false },
  ] })
  assert.deepEqual(grouped.body_groups.map(g => g.full_duration), [true, false])
  assert.equal(grouped.body_groups[1].clip_duration, 4)
})

test('startup rejects old versions, unrelated instances and invalid ports', () => {
  const { validateIdentity } = load('src/main/backendHandshake.ts')
  assert.doesNotThrow(() => validateIdentity({ port: 53001, version: '2.3.2', instance: 'owned' }, '2.3.2', 'owned'))
  for (const response of [
    { status: 'ok' },
    { port: 53001, version: '2.3.1', instance: 'owned' },
    { port: 53001, version: '2.3.2', instance: 'another-process' },
    { port: 0, version: '2.3.2', instance: 'owned' },
  ]) assert.throws(() => validateIdentity(response, '2.3.2', 'owned'))
})

test('real store shows backend logs once, retains cursor after clear and captures final logs', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const task = { task_id: 'a', status: 'running', log_lines: ['[加速] NVIDIA'] }
  useStore.getState().setTasks([task])
  useStore.getState().setTasks([task])
  assert.deepEqual(useStore.getState().logs, ['[加速] NVIDIA'])
  useStore.getState().clearLogs()
  useStore.getState().setTasks([task])
  assert.deepEqual(useStore.getState().logs, [])
  useStore.getState().setTasks([{ ...task, status: 'completed', log_lines: [...task.log_lines, '[加速降级] CPU'] }])
  assert.deepEqual(useStore.getState().logs, ['[加速降级] CPU'])
})

test('variant settings start disabled and preserve strength across launches', () => {
  let saved = JSON.stringify({ enable_variants: true, variant_strength: 'strong',
    variant_frame_mix: true, variant_blend_path: 'old-video.mp4' })
  global.localStorage = {
    getItem: key => { assert.equal(key, 'vm-config'); return saved },
    setItem: (key, value) => { assert.equal(key, 'vm-config'); saved = value },
  }
  let { useStore } = load('src/renderer/store.ts')
  const config = useStore.getState().config
  assert.equal(config.enable_variants, false)
  assert.equal(config.variant_master_pct, 40)
  assert.equal(config.variant_strength, undefined)
  assert.equal(config.variant_blend_path, undefined)
  useStore.getState().setConfig({ variant_master_pct: 0, enable_variants: true })
  assert.equal(useStore.getState().config.enable_variants, true)
  assert.equal(JSON.parse(saved).variant_master_pct, 0)
  ;({ useStore } = load('src/renderer/store.ts'))
  assert.equal(useStore.getState().config.variant_master_pct, 0)
  assert.equal(useStore.getState().config.enable_variants, false)
})

test('variant request clamps strength and ignores obsolete overrides', () => {
  global.localStorage = { getItem: () => null, setItem: () => {} }
  const { useStore } = load('src/renderer/store.ts')
  const { normalizeConfigForRequest } = load('src/renderer/api/client.ts')
  const base = useStore.getState().config
  const normalized = normalizeConfigForRequest({ ...base, variant_master_pct: 120, enable_variants: true,
    variant_blend_enabled: true, variant_blend_path: 'missing.mp4', variant_frame_mix: true })
  assert.equal(normalized.enable_variants, true)
  assert.equal(normalized.variant_master_pct, 100)
  assert.equal(normalized.variant_blend_path, undefined)
  assert.equal(normalized.variant_frame_mix, undefined)
})
