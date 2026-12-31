// Run after npm run build; requires Playwright (local install or NODE_PATH).
const { chromium } = require('playwright')
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

async function main() {
  const root = path.resolve(__dirname, '../dist/renderer')
  const server = http.createServer((req, res) => {
    const file = path.resolve(root, '.' + (req.url === '/' ? '/index.html' : req.url.split('?')[0]))
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404).end(); return }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
    res.end(fs.readFileSync(file))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
    const errors = []
    const taskLogs = []
    let taskFixtures = null
    const taskStopCalls = []
    const taskGetCalls = []
    let pendingStopRoute = null
    let failNextStop = false
    const taskResumeCalls = []
    let failNextResume = false
    let pendingResumeRoute = null
    const benchmarkCalls = []
    const preflightCalls = []
    let pendingBenchmarkRoute = null
    const previewCalls = []
    let failNextPreview = false
    let deferPreview = false
    let pendingPreviewRoute = null
    const previewImage = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960"><rect width="540" height="960" fill="#dd6c43"/><rect x="90" y="160" width="360" height="640" fill="#233e5b"/><circle cx="270" cy="400" r="90" fill="#e6bd68"/><text x="270" y="640" text-anchor="middle" font-size="34" fill="white">素材主体</text></svg>').toString('base64')
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/**', route => {
      const url = route.request().url()
      if (new URL(url).pathname === '/api/framing/preview') {
        previewCalls.push(route.request().postDataJSON())
        if (deferPreview) { pendingPreviewRoute = route; return }
        if (failNextPreview) {
          failNextPreview = false
          return route.fulfill({ status: 400, json: { detail: '测试素材取帧失败，请重试' } })
        }
        return route.fulfill({ json: { image_url: previewImage, file_path: 'C:\\assets\\sample.mp4', time_seconds: 2.34 } })
      }
      if (new URL(url).pathname === '/api/preflight' && route.request().method() === 'POST') {
        preflightCalls.push(route.request().postDataJSON())
        return route.fulfill({ json: { ok: true, capacity: 100, report: [] } })
      }
      if (new URL(url).pathname === '/api/benchmark' && route.request().method() === 'POST') {
        benchmarkCalls.push(route.request().postDataJSON())
        taskFixtures = [{ task_id: `benchmark-ui-${benchmarkCalls.length}`, task_name: `智能压测回归 ${benchmarkCalls.length}`,
          status: 'running', log_lines: [], output_files: [], progress: 17, current: 1, total: 6,
          message: '测试服务端真实进度 17%' }]
        pendingBenchmarkRoute = route
        return
      }
      const taskStopMatch = new URL(url).pathname.match(/^\/api\/tasks\/([^/]+)\/stop$/)
      if (taskStopMatch && route.request().method() === 'POST') {
        taskStopCalls.push(taskStopMatch[1])
        if (failNextStop) {
          failNextStop = false
          return route.fulfill({ status: 500, json: { detail: '测试停止失败' } })
        }
        pendingStopRoute = route
        return
      }
      const taskResumeMatch = new URL(url).pathname.match(/^\/api\/tasks\/([^/]+)\/resume$/)
      if (taskResumeMatch && route.request().method() === 'POST') {
        taskResumeCalls.push(taskResumeMatch[1])
        if (failNextResume) {
          failNextResume = false
          return route.fulfill({ status: 409, json: { detail: '测试仍在清理，请稍后重试' } })
        }
        pendingResumeRoute = route
        return
      }
      const taskGetMatch = new URL(url).pathname.match(/^\/api\/tasks\/([^/]+)$/)
      if (taskGetMatch && route.request().method() === 'GET' && taskFixtures) {
        taskGetCalls.push(taskGetMatch[1])
        return route.fulfill({ json: taskFixtures.find(task => task.task_id === taskGetMatch[1]) })
      }
      const body = url.includes('/health') ? { status: 'ok' } : url.includes('/tasks') ? (taskFixtures ?? (taskLogs.length ? [{ task_id: 'scroll-test', task_name: 'Scroll', status: 'running', log_lines: taskLogs, output_files: [], progress: 0, current: 0, total: 1 }] : []))
        : url.includes('/scan') ? { files: ['music.wav'], count: 1 }
        : url.includes('/probe') ? { audio_duration: 25, source_duration: 3 } : {}
      return route.fulfill({ json: body })
    })
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    async function assertFramingAlignment(theme, mode) {
      const hook = page.getByRole('button', { name: 'Hook画面设置', exact: true })
      const body = page.getByRole('button', { name: 'Body画面设置', exact: true })
      const h = await hook.boundingBox(), b = await body.boundingBox()
      assert(h && b && Math.abs(h.x - b.x) < 1, 'Hook / Body settings must align horizontally')
      assert.equal(h.height, b.height)
      for (const [scope, button] of [['Hook', hook], ['Body', body]]) {
        assert.equal(await button.locator(`xpath=ancestor::*[@aria-label="${scope}素材设置栏"]`).count(), 1)
      }
      assert.equal(await hook.count(), 1)
      assert.equal(await body.count(), 1)
      await page.screenshot({ path: path.resolve(__dirname, `../dist/ui-source-layout-${theme}-${mode}.png`) })
    }
    await assertFramingAlignment('dark', 'normal')
    async function exerciseFraming(theme) {
      const hookPath = page.getByRole('textbox', { name: 'Hook 首段', exact: true })
      const originalHookPath = await hookPath.inputValue()
      if (theme === 'dark') {
        await page.getByRole('button', { name: 'Hook画面设置', exact: true }).click()
        const emptySettings = page.getByRole('dialog', { name: 'Hook 素材放大裁切', exact: true })
        await emptySettings.getByRole('button', { name: 'Hook预览', exact: true }).click()
        assert.equal(await emptySettings.getByRole('alert').innerText(), '请先选择 Hook 素材目录')
        assert.equal(previewCalls.length, 0)
        await page.keyboard.press('Escape')
      }
      await hookPath.fill('C:\\assets\\framing-preview')
      for (const [scope, percent] of [['Hook', '150'], ['Body', '200']]) {
        const button = page.getByRole('button', { name: `${scope}画面设置`, exact: true })
        const requestsBefore = previewCalls.length
        await button.click()
        const settings = page.getByRole('dialog', { name: `${scope} 素材放大裁切`, exact: true })
        await settings.waitFor()
        assert.equal(previewCalls.length, requestsBefore, 'opening settings must not read video')
        await settings.getByRole('button', { name: `${scope}预览`, exact: true }).click()
        const currentImage = settings.getByRole('img', { name: `${scope}放大裁切预览`, exact: true })
        await currentImage.waitFor()
        assert.equal(previewCalls.length, requestsBefore + 1)
        const currentConfig = await page.evaluate(() => JSON.parse(localStorage.getItem('vm-config')))
        assert.deepEqual(previewCalls.at(-1).paths, scope === 'Hook' || !currentConfig.body_dirs.length
          ? ['C:\\assets\\framing-preview'] : currentConfig.body_dirs)
        const input = settings.getByRole('spinbutton', { name: `${scope}放大比例百分比`, exact: true })
        await input.fill('300')
        await settings.getByRole('heading').click()
        await input.fill('99')
        await settings.getByRole('heading').click()
        assert.equal(await settings.getByRole('alert').isVisible(), true)
        assert.equal(await page.evaluate(scope => JSON.parse(localStorage.getItem('vm-config'))[`${scope.toLowerCase()}_zoom_percent`], scope), 300)
        await input.fill(percent)
        await settings.getByRole('heading').click()
        assert.equal(await settings.getByRole('alert').count(), 0)
        assert.equal(await input.inputValue(), percent)
        assert.equal(await currentImage.evaluate(img => img.style.transform), `scale(${Number(percent) / 100})`)
        assert.equal(previewCalls.length, requestsBefore + 1, 'editing zoom must not decode or request another frame')
        const bounds = await settings.boundingBox()
        assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 1440 && bounds.y + bounds.height <= 1080)
        if (scope === 'Body') {
          await settings.getByRole('button', { name: '恢复 100%', exact: true }).click()
          assert.equal(await input.inputValue(), '100')
          const slider = settings.getByRole('slider', { name: 'Body放大比例', exact: true })
          await slider.focus()
          await page.keyboard.press('ArrowRight')
          assert.equal(await input.inputValue(), '101')
          await input.fill(percent)
          await settings.getByRole('heading').click()
        }
        await settings.screenshot({ path: path.resolve(__dirname, `../dist/ui-framing-${scope.toLowerCase()}-${theme}.png`) })
        failNextPreview = true
        await settings.getByRole('button', { name: `${scope}换一帧`, exact: true }).click()
        await settings.getByRole('alert').waitFor()
        assert.match(await settings.getByRole('alert').innerText(), /取帧失败/)
        assert.equal(await currentImage.isVisible(), true, 'a failed refresh keeps the previous good frame')
        await settings.getByRole('button', { name: `${scope}换一帧`, exact: true }).click()
        await settings.getByRole('alert').waitFor({ state: 'detached' })
        await page.keyboard.press('Escape')
        assert.equal(await settings.isVisible(), false)
        assert.equal(await button.evaluate(el => el === document.activeElement), true)
      }
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('vm-config')))
      assert.equal(saved.hook_zoom_percent, 150)
      assert.equal(saved.body_zoom_percent, 200)
      // Closing a pending request must not allow its late result to reappear.
      deferPreview = true
      await page.getByRole('button', { name: 'Hook画面设置', exact: true }).click()
      const pendingSettings = page.getByRole('dialog', { name: 'Hook 素材放大裁切', exact: true })
      await pendingSettings.getByRole('button', { name: 'Hook换一帧', exact: true }).click()
      await pendingSettings.getByRole('status').filter({ hasText: '正在读取素材' }).waitFor()
      await page.keyboard.press('Escape')
      if (pendingPreviewRoute) await pendingPreviewRoute.fulfill({ json: { image_url: previewImage, file_path: 'late.mp4', time_seconds: 0 } }).catch(() => {})
      pendingPreviewRoute = null
      deferPreview = false
      await hookPath.fill(originalHookPath)
    }
    await exerciseFraming('dark')
    const nativeResultsPath = path.resolve(__dirname, '../dist/native-thumbnail-results.json')
    const nativeResults = fs.existsSync(nativeResultsPath) ? JSON.parse(fs.readFileSync(nativeResultsPath, 'utf8')) : null
    await page.evaluate(nativeResults => {
      window.thumbnailCalls = []
      const createdFolders = new Map()
      const renamedFolders = new Map()
      const removedFiles = new Set()
      window.directoryOperationCalls = []
      window.menuAction = null
      window.trashMode = 'cancel'
      window.electronAPI = { getBackendPort: async () => 8765,
        directoryActionMenu: async (parent, items) => { window.directoryOperationCalls.push(['menu', items]); return window.menuAction },
        openEntry: async (parent, item) => { window.directoryOperationCalls.push(['open', item]) },
        revealEntry: async (parent, item) => { window.directoryOperationCalls.push(['reveal', item]) },
        copyEntryPaths: async (parent, items) => { window.directoryOperationCalls.push(['copy', items]) },
        renameEntry: async (parent, item, name) => {
          if (name === '存在') throw Error('同名文件或文件夹已存在，不会覆盖。')
          const oldName = item.split('\\').pop()
          const directory = ['Group A', 'Group B', 'Empty', ...(createdFolders.get(parent) || [])].includes(oldName)
          const extension = directory || !oldName.includes('.') ? '' : '.' + oldName.split('.').pop()
          const next = `${parent}\\${name}${extension}`
          renamedFolders.set(item, next)
          window.directoryOperationCalls.push(['rename', item, next])
          return next
        },
        trashEntries: async (parent, items) => {
          window.directoryOperationCalls.push(['trash', items])
          if (window.trashMode === 'cancel') return { cancelled: true, removed: [], failed: [] }
          const removed = window.trashMode === 'partial' ? items.slice(0, 1) : items
          removed.forEach(file => removedFiles.add(file))
          return { cancelled: false, removed, failed: window.trashMode === 'partial' ? items.slice(1).map(path => ({ path, message: '回收站失败' })) : [] }
        },
        createDirectory: async (parent, name) => {
          if (name === '存在') throw new Error('同名文件或文件夹已存在，请换个名称。')
          if (name === '无权限') throw new Error('没有权限在当前目录创建文件夹，请选择其他目录。')
          if (/[\\/]/.test(name)) throw new Error('文件夹名称无效，请勿使用路径。')
          const names = createdFolders.get(parent) || []
          if (names.includes(name)) throw new Error('同名文件或文件夹已存在，请换个名称。')
          createdFolders.set(parent, [...names, name])
          return `${parent}\\${name}`
        },
        readThumbnail: async file => {
          window.thumbnailCalls.push(file)
          return nativeResults ? (file.endsWith('.png') ? nativeResults.image : nativeResults.video) : null
        },
        readDirectory: async directory => {
          const current = directory || 'C:\\assets'
          if (current === 'C:\\missing') throw new Error('文件夹不存在，请检查路径。')
          const baseNames = current === 'C:\\assets' ? ['Group A', 'Group B', 'Empty', 'video-preview.mp4', 'preview.png', 'subtitle.srt', ...Array.from({ length: 60 }, (_, i) => `extra-${i}.mp4`)]
            : current.endsWith('Empty') ? [] : ['inside-folder.mp4', 'music.wav']
          const addedNames = createdFolders.get(current) || []
          const names = [...baseNames, ...addedNames]
          return { path: current, parent: current === 'C:\\assets' ? 'C:\\' : 'C:\\assets', home: 'C:\\assets', roots: ['C:\\', 'D:\\'],
            entries: names.map((name, index) => {
              const nextPath = renamedFolders.get(`${current}\\${name}`) || `${current}\\${name}`
              return { name: nextPath.split('\\').pop(), path: nextPath, directory: ['Group A', 'Group B', 'Empty', ...addedNames].includes(name),
                modifiedAt: 1700000000000 + index * 60000, size: ['Group A', 'Group B', 'Empty', ...addedNames].includes(name) ? null : index * 1024 }
            }).filter(entry => !removedFiles.has(entry.path)) }
        }, openPath: async () => {}, openFile: async () => null }
    }, nativeResults)
    await page.getByRole('button', { name: /^去重变换/ }).click()
    const variantPanel = page.getByRole('region', { name: '成品去重变换设置', exact: true })
    const toggle = variantPanel.getByRole('checkbox', { name: '启用去重变换' })
    const strength = variantPanel.getByRole('slider', { name: '总强度' })
    assert.equal(await variantPanel.getByRole('checkbox').count(), 1)
    assert.equal(await variantPanel.getByRole('slider').count(), 1)
    assert.equal(await toggle.isChecked(), false)
    assert.equal(await strength.isDisabled(), true)
    assert.equal(await strength.inputValue(), '40')
    await toggle.check()
    await strength.press('ArrowRight')
    assert.equal(await strength.inputValue(), '41')
    await toggle.uncheck()
    assert.equal(await strength.isDisabled(), true)
    await toggle.check()
    assert.equal(await strength.inputValue(), '41')
    const savedVariantConfig = await page.evaluate(() => JSON.parse(localStorage.getItem('vm-config')))
    assert.equal(savedVariantConfig.variant_master_pct, 41)
    assert.equal(savedVariantConfig.enable_variants, true)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-yidaobujian-enabled.png') })
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    assert.equal(await strength.inputValue(), '41')
    assert.equal(await toggle.isChecked(), true)
    await page.getByRole('button', { name: 'Dark', exact: true }).click()
    await strength.press('ArrowLeft')
    await toggle.uncheck()
    if (process.env.VARIANT_UI_ONLY === '1') return
    await page.getByRole('button', { name: /^日志/ }).click()
    const outputSettings = page.getByRole('region', { name: '输出设置', exact: true })
    const randomResolution = outputSettings.getByRole('checkbox', { name: '随机分辨率', exact: true })
    const randomBitrate = outputSettings.getByRole('checkbox', { name: '随机码率', exact: true })
    const fixedResolution = outputSettings.getByRole('textbox', { name: '分辨率', exact: true })
    const fixedBitrate = outputSettings.getByRole('textbox', { name: '码率', exact: true })
    const resolutionMin = outputSettings.getByRole('spinbutton', { name: '随机分辨率短边下限', exact: true })
    const resolutionMax = outputSettings.getByRole('spinbutton', { name: '随机分辨率短边上限', exact: true })
    const bitrateMin = outputSettings.getByRole('spinbutton', { name: '随机码率下限', exact: true })
    const bitrateMax = outputSettings.getByRole('spinbutton', { name: '随机码率上限', exact: true })
    assert.equal(await randomResolution.isChecked(), false)
    assert.equal(await randomBitrate.isChecked(), false)
    assert.equal(await resolutionMin.count(), 0)
    assert.equal(await bitrateMin.count(), 0)
    await fixedBitrate.fill('12000k')
    await randomResolution.click()
    assert.equal(await fixedResolution.isEnabled(), true, 'manual resolution remains the editable aspect-ratio basis')
    assert.equal(await fixedBitrate.isEnabled(), true, 'resolution randomization does not enable bitrate randomization')
    assert.equal(await resolutionMin.inputValue(), '1080')
    assert.equal(await resolutionMax.inputValue(), '1440')
    await outputSettings.getByText('比例依据 9:16 · 21 种尺寸 · 每条抽一次，允许重复', { exact: true }).waitFor()
    await randomBitrate.click()
    assert.equal(await fixedBitrate.isDisabled(), true)
    assert.equal(await fixedBitrate.inputValue(), '12000k')
    assert.equal(await bitrateMin.inputValue(), '8000')
    assert.equal(await bitrateMax.inputValue(), '14000')
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('vm-config')))).enable_variants, false)
    await outputSettings.getByRole('button', { name: '随机分辨率说明', exact: true }).click()
    const randomHelp = page.getByRole('dialog', { name: '随机分辨率说明', exact: true })
    await randomHelp.getByText(/不保证每条唯一/).waitFor()
    await page.keyboard.press('Escape')
    await outputSettings.scrollIntoViewIfNeeded()
    const randomScreenshot = path.resolve(__dirname, '../../build/random-output-ui.png')
    fs.mkdirSync(path.dirname(randomScreenshot), { recursive: true })
    await page.screenshot({ path: randomScreenshot })
    await fixedResolution.fill('1920*1080')
    await outputSettings.getByText('比例依据 16:9 · 21 种尺寸 · 每条抽一次，允许重复', { exact: true }).waitFor()
    await fixedResolution.fill('1080*1920')
    await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).fill('C:\\assets\\random-ui-hook')
    const preflightButton = page.getByRole('button', { name: '预检产能', exact: true })
    await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname === '/api/preflight'), preflightButton.click()])
    await page.getByRole('status').filter({ hasText: '预检完成' }).waitFor()
    assert.equal(preflightCalls.length, 1)
    assert.equal(preflightCalls[0].random_resolution_enabled, true)
    assert.equal(preflightCalls[0].random_bitrate_enabled, true)
    assert.equal(preflightCalls[0].random_resolution_min, 1080)
    assert.equal(preflightCalls[0].random_bitrate_max, 14000)
    await resolutionMin.fill('1081')
    await resolutionMax.fill('1081')
    await preflightButton.click()
    await page.getByRole('status').filter({ hasText: /范围内没有保持当前宽高比/ }).waitFor()
    assert.equal(preflightCalls.length, 1, 'invalid exact-ratio range is blocked before any API request')
    await randomResolution.click()
    await bitrateMin.fill('99')
    await preflightButton.click()
    await page.getByRole('status').filter({ hasText: /随机码率：范围须为 100–200000/ }).waitFor()
    assert.equal(preflightCalls.length, 1)
    await randomBitrate.click()
    assert.equal(await fixedBitrate.isEnabled(), true)
    assert.equal(await fixedBitrate.inputValue(), '12000k')
    await Promise.all([page.waitForResponse(response => new URL(response.url()).pathname === '/api/preflight'), preflightButton.click()])
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="status"]')).some(el => el.textContent.includes('预检完成')))
    assert.equal(preflightCalls.length, 2, 'disabled invalid ranges do not block preflight')
    assert.equal(preflightCalls[1].random_resolution_min, 1080)
    assert.equal(preflightCalls[1].random_resolution_max, 1440)
    assert.equal(preflightCalls[1].random_bitrate_min, 8000)
    assert.equal(preflightCalls[1].random_bitrate_max, 14000)
    await randomResolution.click()
    await randomBitrate.click()
    assert.equal(await resolutionMin.inputValue(), '1081', 'toggling preserves the range value')
    assert.equal(await bitrateMin.inputValue(), '99')
    await resolutionMin.fill('1080')
    await resolutionMax.fill('1440')
    await bitrateMin.fill('8000')
    await randomResolution.click()
    await randomBitrate.click()
    await fixedBitrate.fill('8000k')
    await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).fill('')
    if (process.env.RANDOM_OUTPUT_UI_ONLY === '1') {
      assert.deepEqual(errors, [])
      console.log('Random output UI smoke passed: independent controls, ranges, aspect ratio, defaults, preserved manual values and pre-request validation.')
      return
    }
    const hookBrowse = page.getByRole('textbox', { name: 'Hook 首段', exact: true }).locator('..').getByRole('button', { name: '浏览', exact: true })
    await hookBrowse.click()
    const picker = page.getByRole('dialog', { name: '选择文件夹', exact: true })
    await picker.getByText('video-preview.mp4', { exact: true }).waitFor()
    assert((await page.evaluate(() => window.thumbnailCalls)).length < 30, 'Offscreen files must not be eagerly loaded')
    if (nativeResults) {
      await picker.getByRole('img', { name: 'extra-0.mp4 缩略图', exact: true }).waitFor()
      await picker.getByText('video-preview.mp4', { exact: true }).scrollIntoViewIfNeeded()
      await picker.getByRole('img', { name: 'video-preview.mp4 缩略图', exact: true }).waitFor()
      await picker.getByText('preview.png', { exact: true }).scrollIntoViewIfNeeded()
      await picker.getByRole('img', { name: 'preview.png 缩略图', exact: true }).waitFor()
    }
    assert(!(await page.evaluate(() => window.thumbnailCalls)).some(file => file.endsWith('.srt')))
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-thumbnails-dark.png') })
    await picker.locator('.directory-picker-list').evaluate(el => { el.scrollTop = el.scrollHeight })
    await page.waitForFunction(() => window.thumbnailCalls.some(file => file.endsWith('extra-59.mp4')))
    await picker.getByRole('button', { name: '列表', exact: true }).click()
    assert.equal(await picker.locator('.directory-view-list').count(), 1)
    assert.equal(await picker.locator('.directory-thumbnail img').count(), 0, 'List mode uses small icons')
    await picker.getByRole('button', { name: '收藏当前目录', exact: true }).click()
    assert.equal(await picker.getByRole('button', { name: '打开收藏 C:\\assets', exact: true }).count(), 1)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-list.png') })
    await picker.getByRole('button', { name: '详细信息', exact: true }).click()
    const details = picker.getByRole('table', { name: '文件夹详细信息', exact: true })
    assert.equal(await details.getByRole('columnheader').count(), 5)
    await picker.getByRole('combobox', { name: '排序方式', exact: true }).selectOption('modifiedAt')
    let names = await details.locator('tbody .directory-entry-name').allTextContents()
    assert.deepEqual(names.slice(0, 4), ['Empty', 'Group B', 'Group A', 'extra-59.mp4'])
    await picker.getByRole('button', { name: '切换排序方向', exact: true }).click()
    names = await details.locator('tbody .directory-entry-name').allTextContents()
    assert.deepEqual(names.slice(0, 4), ['Group A', 'Group B', 'Empty', 'video-preview.mp4'])
    await details.getByRole('button', { name: '按名称排序', exact: true }).click()
    assert.equal(await details.getByRole('columnheader').first().getAttribute('aria-sort'), 'ascending')
    names = await details.locator('tbody .directory-entry-name').allTextContents()
    assert(names.indexOf('extra-2.mp4') < names.indexOf('extra-10.mp4'))
    assert.equal(await details.getByText('3.0 KB', { exact: true }).count(), 1)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-details-dark.png') })
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await hookBrowse.click()
    await details.waitFor()
    assert.equal(await picker.getByRole('combobox', { name: '排序方式', exact: true }).inputValue(), 'name')
    assert.equal(await picker.getByRole('button', { name: '打开收藏 C:\\assets', exact: true }).count(), 1)
    await picker.getByRole('button', { name: 'Group A', exact: true }).dblclick()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '后退', exact: true }).click()
    await picker.getByRole('button', { name: 'Group A', exact: true }).waitFor()
    await picker.getByRole('button', { name: '前进', exact: true }).click()
    await picker.getByRole('button', { name: 'inside-folder.mp4', exact: true }).waitFor()
    await picker.focus()
    await page.keyboard.press('Alt+ArrowLeft')
    await picker.getByRole('button', { name: 'Group A', exact: true }).waitFor()
    await picker.focus()
    await page.keyboard.press('Alt+ArrowRight')
    await picker.getByRole('button', { name: 'inside-folder.mp4', exact: true }).waitFor()
    await picker.getByRole('button', { name: '打开收藏 C:\\assets', exact: true }).click()
    await picker.getByText('video-preview.mp4', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '取消收藏 C:\\assets', exact: true }).click()
    assert.equal(await picker.getByRole('button', { name: '打开收藏 C:\\assets', exact: true }).count(), 0)
    await picker.getByRole('button', { name: 'Group A', exact: true }).dblclick()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '选择当前文件夹', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue(), 'C:\\assets\\Group A')
    await hookBrowse.click()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    assert.equal(await picker.getByRole('textbox', { name: '文件夹地址', exact: true }).inputValue(), 'C:\\assets\\Group A')
    await picker.getByRole('textbox', { name: '文件夹地址', exact: true }).fill('C:\\missing')
    assert.equal(await picker.getByRole('button', { name: '选择当前文件夹', exact: true }).isDisabled(), true)
    await picker.getByRole('button', { name: '前往', exact: true }).click()
    await picker.getByRole('alert').waitFor()
    assert.equal(await picker.getByRole('button', { name: '选择当前文件夹', exact: true }).isDisabled(), true)
    await picker.getByRole('textbox', { name: '文件夹地址', exact: true }).fill('C:\\assets\\Empty')
    await picker.getByRole('button', { name: '前往', exact: true }).click()
    await picker.getByText('空文件夹', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '新建文件夹', exact: true }).click()
    const folderNameInput = picker.getByRole('textbox', { name: '文件夹名称', exact: true })
    assert.equal(await folderNameInput.evaluate(el => el === document.activeElement), true)
    await folderNameInput.fill('')
    assert.equal(await picker.getByRole('button', { name: '创建', exact: true }).isDisabled(), true)
    for (const invalidName of ['../outside', '存在', '无权限']) {
      await folderNameInput.fill(invalidName)
      await picker.getByRole('button', { name: '创建', exact: true }).click()
      await picker.getByRole('alert').waitFor()
      assert.equal(await picker.getByText('空文件夹', { exact: true }).count(), 1)
    }
    await page.keyboard.press('Escape')
    assert.equal(await folderNameInput.count(), 0, 'Escape cancels naming without dismissing the picker')
    assert.equal(await picker.isVisible(), true)
    await picker.getByRole('button', { name: '新建文件夹', exact: true }).click()
    await folderNameInput.fill('测试产出')
    await picker.getByRole('button', { name: '创建', exact: true }).click()
    await picker.getByRole('button', { name: '测试产出', exact: true }).waitFor()
    assert.equal(await picker.getByRole('button', { name: '测试产出', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await picker.getByRole('button', { name: '选择此文件夹', exact: true }).isEnabled(), true)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-new-folder.png') })
    await page.keyboard.press('Escape')
    assert.equal(await hookBrowse.evaluate(el => el === document.activeElement), true)
    assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue(), 'C:\\assets\\Group A')
    await page.getByRole('button', { name: '追加', exact: true }).click()
    await picker.getByRole('button', { name: 'Group A', exact: true }).click()
    assert.equal(await picker.getByRole('checkbox', { name: '选择文件夹 Group A', exact: true }).isChecked(), false, 'Management selection must not select a material folder')
    await picker.getByRole('checkbox', { name: '选择文件夹 Group A', exact: true }).click()
    await picker.getByRole('button', { name: '查看文件夹 Group B', exact: true }).click()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '加入当前目录', exact: true }).click()
    await picker.getByRole('button', { name: '确认 2 个文件夹', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '文件夹', exact: true }).inputValue(), 'C:\\assets\\Group A; C:\\assets\\Group B')
    await page.getByRole('button', { name: '追加', exact: true }).click()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    assert.equal(await picker.getByRole('textbox', { name: '文件夹地址', exact: true }).inputValue(), 'C:\\assets\\Group B')
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-picker.png') })
    await picker.getByRole('button', { name: '新建文件夹', exact: true }).click()
    await folderNameInput.fill('新的Body')
    await picker.getByRole('button', { name: '创建', exact: true }).click()
    await picker.getByRole('checkbox', { name: '选择文件夹 新的Body', exact: true }).waitFor()
    assert.equal(await picker.getByRole('checkbox', { name: '选择文件夹 新的Body', exact: true }).isChecked(), true)
    assert.equal(await picker.getByRole('button', { name: '确认 1 个文件夹', exact: true }).isEnabled(), true)
    await picker.getByRole('button', { name: 'inside-folder.mp4', exact: true }).dblclick()
    assert((await page.evaluate(() => window.directoryOperationCalls)).some(call => call[0] === 'open'))
    await picker.getByRole('button', { name: 'inside-folder.mp4', exact: true }).click()
    await page.keyboard.press('F2')
    const renameNameInput = picker.getByRole('textbox', { name: '新名称', exact: true })
    assert.equal(await renameNameInput.inputValue(), 'inside-folder')
    await renameNameInput.fill('存在')
    await picker.getByRole('button', { name: '保存名称', exact: true }).click()
    await picker.getByText('同名文件或文件夹已存在，不会覆盖。', { exact: true }).waitFor()
    await renameNameInput.fill('renamed-video')
    await picker.getByRole('button', { name: '保存名称', exact: true }).click()
    await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).waitFor()
    await page.evaluate(() => { window.menuAction = 'copy' })
    await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).click({ button: 'right' })
    await page.waitForFunction(() => window.directoryOperationCalls.some(call => call[0] === 'copy'))
    await page.evaluate(() => { window.menuAction = 'reveal' })
    await picker.getByRole('button', { name: '操作', exact: true }).click()
    await page.waitForFunction(() => window.directoryOperationCalls.some(call => call[0] === 'reveal'))
    await picker.getByRole('button', { name: '清除管理选中', exact: true }).click()
    await picker.getByRole('button', { name: '新的Body', exact: true }).click()
    await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).click({ modifiers: ['Shift'] })
    await picker.getByText('管理选中 3 项', { exact: true }).waitFor()
    assert.equal(await picker.getByRole('checkbox', { name: '选择文件夹 新的Body', exact: true }).isChecked(), true)
    await page.keyboard.press('Control+a')
    await picker.getByText('管理选中 3 项', { exact: true }).waitFor()
    await picker.getByRole('button', { name: '清除管理选中', exact: true }).click()
    await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).click()
    await picker.getByRole('button', { name: 'music.wav', exact: true }).click({ modifiers: ['Control'] })
    await picker.getByText('管理选中 2 项', { exact: true }).waitFor()
    await page.keyboard.press('Control+c')
    await page.waitForFunction(() => window.directoryOperationCalls.filter(call => call[0] === 'copy').some(call => call[1].length === 2))
    await page.keyboard.press('Delete')
    await page.waitForFunction(() => window.directoryOperationCalls.some(call => call[0] === 'trash'))
    assert.equal(await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).count(), 1, 'Cancel must not remove files')
    await page.evaluate(() => { window.trashMode = 'partial' })
    await picker.getByRole('button', { name: '移入回收站', exact: true }).click()
    await picker.getByText(/1 项未删除/).waitFor()
    assert.equal(await picker.getByRole('button', { name: 'renamed-video.mp4', exact: true }).count(), 0)
    assert.equal(await picker.getByRole('button', { name: 'music.wav', exact: true }).count(), 1, 'Failed items stay visible')
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-management.png') })
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '简易教程', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '码率', exact: true }).inputValue(), '8000k')
    assert.equal(await page.getByRole('dialog', { name: '简易教程' }).isVisible(), true)
    await page.keyboard.press('Escape')
    assert.equal(await page.getByRole('dialog', { name: '简易教程' }).isVisible(), false)
    assert.equal(await page.getByRole('button', { name: '简易教程', exact: true }).evaluate(el => el === document.activeElement), true)
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    await exerciseFraming('light')
    await assertFramingAlignment('light', 'normal')
    await hookBrowse.click()
    await picker.getByText('inside-folder.mp4', { exact: true }).waitFor()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-details-light.png') })
    await picker.getByRole('button', { name: '缩略图', exact: true }).click()
    if (nativeResults) await picker.getByRole('img', { name: 'inside-folder.mp4 缩略图', exact: true }).waitFor()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-directory-thumbnails-light.png') })
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('checkbox', { name: '普通 Body 按原素材时长', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '后段', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('textbox', { name: 'Body', exact: true }).isDisabled(), true)
    await page.getByRole('checkbox', { name: '普通 Body 按原素材时长', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: '后段', exact: true }).isEnabled(), true)
    await page.getByRole('button', { name: '分组', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Body 1 按原素材时长', exact: true }).click()
    const addGroup = page.getByRole('button', { name: '添加Body分组', exact: true })
    for (let i = 4; i < 10; i++) await addGroup.click()
    assert.equal(await addGroup.isDisabled(), true)
    const groupTen = page.getByRole('switch', { name: '组 10', exact: true })
    assert.equal(await groupTen.isVisible(), true)
    await groupTen.click()
    const lastFolder = groupTen.locator('..').locator('input').first()
    await lastFolder.fill('C:\\assets\\Group B')
    assert.equal(await page.getByRole('checkbox', { name: 'Body 10 按原素材时长', exact: true }).isVisible(), true)
    const groupedSaved = await page.evaluate(() => JSON.parse(localStorage.getItem('vm-config')))
    assert.equal(groupedSaved.body_groups.length, 10)
    assert.equal(groupedSaved.body_groups[9].folder, 'C:\\assets\\Group B')
    await assertFramingAlignment('light', 'grouped')
    await page.getByRole('button', { name: 'Body画面设置', exact: true }).click()
    const groupedSettings = page.getByRole('dialog', { name: 'Body 素材放大裁切', exact: true })
    await groupedSettings.getByRole('button', { name: 'Body预览', exact: true }).click()
    await groupedSettings.getByRole('img', { name: 'Body放大裁切预览', exact: true }).waitFor()
    assert.deepEqual(previewCalls.at(-1).paths, groupedSaved.body_groups.filter(g => g.enabled && g.folder).map(g => g.folder))
    await page.keyboard.press('Escape')
    await groupTen.click()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-ten-body-groups-light.png') })
    assert.equal(await page.getByRole('spinbutton', { name: 'Body 1 每段时长', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('spinbutton', { name: 'Body 2 每段时长', exact: true }).isEnabled(), true)
    await page.getByRole('checkbox', { name: 'Body 1 按原素材时长', exact: true }).click()
    const colors = await page.locator('input:not([type=checkbox])').evaluateAll(inputs => inputs.map(el => {
      const css = getComputedStyle(el); return { bg: css.backgroundColor, text: css.color }
    }))
    assert(colors.length > 10)
    assert(colors.every(c => c.bg === 'rgb(255, 255, 255)' && c.text !== 'rgb(255, 255, 255)'), JSON.stringify(colors))
    await page.getByRole('button', { name: '全片 BGM说明' }).click()
    const help = page.getByRole('dialog', { name: '全片 BGM说明' })
    assert.equal(await help.isVisible(), true)
    const bounds = await help.boundingBox()
    assert(bounds.x >= 0 && bounds.x + bounds.width <= 1440 && bounds.y + bounds.height <= 1080)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-light-help.png') })
    await page.mouse.click(1435, 1075)
    assert.equal(await help.isVisible(), false)
    assert.equal(await page.getByRole('button', { name: '按全片 BGM 时长', exact: true }).isEnabled(), true)
    await page.getByRole('button', { name: '按全片 BGM 时长', exact: true }).click()
    await page.getByText('请先选择并启用全片 BGM，再开启按全片 BGM 时长', { exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: '全片 BGM 路径', exact: true }).evaluate(el => el === document.activeElement), true)
    assert.equal(await page.getByText('可选', { exact: true }).count(), 4)
    assert(Math.abs(await page.locator('.feature-help-glyph').first().evaluate(el => parseFloat(getComputedStyle(el).width)) - 9) < .1)
    await page.getByRole('textbox', { name: '全片 BGM 路径', exact: true }).fill('music')
    await page.getByRole('button', { name: '按全片 BGM 时长', exact: true }).click()
    await page.getByText('预计成片 25.000–25.000s', { exact: true }).waitFor()
    await page.getByRole('button', { name: '＋Hook 配乐', exact: true }).click()
    await page.getByRole('button', { name: '＋Body 配乐', exact: true }).click()
    await page.getByRole('textbox', { name: 'Hook BGM 路径', exact: true }).fill('hook.wav')
    await page.getByRole('textbox', { name: 'Body BGM 路径', exact: true }).fill('body.wav')
    await page.getByRole('button', { name: '成品 Hook', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '成品 Hook', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.getByRole('textbox', { name: '全片 BGM 路径', exact: true }).inputValue(), 'music')
    assert.equal(await page.getByRole('textbox', { name: 'Hook BGM 路径', exact: true }).inputValue(), 'hook.wav')
    await page.getByRole('textbox', { name: 'Hook BGM 路径', exact: true }).fill('newhook.wav')
    assert.equal(await page.getByRole('button', { name: '成品 Hook', exact: true }).getAttribute('aria-pressed'), 'true')
    await page.getByText('全片 BGM 设置', { exact: true }).click()
    await page.getByText('Hook BGM 设置', { exact: true }).click()
    await page.getByText('Body BGM 设置', { exact: true }).click()
    assert.equal(await page.getByRole('combobox', { name: '全片 BGM 播放起点' }).isDisabled(), true)
    assert.equal(await page.getByRole('combobox', { name: 'Hook BGM 播放起点' }).isEnabled(), true)
    await page.getByRole('spinbutton', { name: 'Hook BGM 渐入', exact: true }).fill('0.5')
    await page.getByRole('spinbutton', { name: 'Body BGM 渐出', exact: true }).fill('0.8')
    await page.getByRole('spinbutton', { name: '全片 BGM 音量', exact: true }).fill('0')
    assert.equal(await page.getByRole('button', { name: '按全片 BGM 时长', exact: true }).getAttribute('aria-pressed'), 'true')
    await page.getByRole('checkbox', { name: '启用全片 BGM', exact: true }).click()
    assert.equal(await page.getByRole('button', { name: '按片段数量', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.getByRole('textbox', { name: 'Body BGM 路径', exact: true }).inputValue(), 'body.wav')
    await page.getByRole('checkbox', { name: '启用全片 BGM', exact: true }).click()
    await page.getByRole('button', { name: '按全片 BGM 时长', exact: true }).click()
    await page.getByRole('textbox', { name: '全片 BGM 路径', exact: true }).fill('')
    assert.equal(await page.getByRole('button', { name: '按片段数量', exact: true }).getAttribute('aria-pressed'), 'true')
    await page.getByText('全片 BGM 已清空或关闭，已恢复按片段数量生成', { exact: true }).first().waitFor()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-three-track-light.png') })
    await page.getByRole('button', { name: '简易教程', exact: true }).click()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-light-tutorial.png') })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Dark', exact: true }).click()
    await page.getByText('建议打开', { exact: true }).waitFor()
    taskLogs.push(...Array.from({ length: 150 }, (_, i) => `回归日志 ${i}`))
    await page.getByText('回归日志 149', { exact: true }).waitFor()
    await hookBrowse.click()
    await picker.getByRole('button', { name: 'inside-folder.mp4', exact: true }).click()
    assert.equal(await picker.getByRole('button', { name: '重命名', exact: true }).isDisabled(), true)
    assert.equal(await picker.getByRole('button', { name: '移入回收站', exact: true }).isDisabled(), true)
    const callsBeforeBlockedDelete = await page.evaluate(() => window.directoryOperationCalls.filter(call => call[0] === 'trash').length)
    await page.keyboard.press('Delete')
    await picker.getByText('混剪任务进行中，暂禁删除和改名。', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => window.directoryOperationCalls.filter(call => call[0] === 'trash').length), callsBeforeBlockedDelete)
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    const logPanel = page.locator('[aria-label="运行日志"]')
    const atBottom = () => logPanel.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 10)
    assert.equal(await atBottom(), true)
    await logPanel.evaluate(el => { el.scrollTop = 80; el.dispatchEvent(new Event('scroll', { bubbles: true })) })
    taskLogs.push('新增日志不抢滚动位置')
    await page.getByText('新增日志不抢滚动位置', { exact: true }).waitFor({ state: 'attached' })
    assert(Math.abs(await logPanel.evaluate(el => el.scrollTop) - 80) < 2)
    await page.getByRole('button', { name: /^产出/ }).click()
    await page.getByRole('button', { name: /^日志/ }).click()
    assert(Math.abs(await logPanel.evaluate(el => el.scrollTop) - 80) < 2)
    await logPanel.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll', { bubbles: true })) })
    taskLogs.push('恢复底部跟随')
    await page.getByText('恢复底部跟随', { exact: true }).waitFor()
    assert.equal(await atBottom(), true)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-dark.png') })
    taskLogs.splice(0)
    await page.getByRole('button', { name: '普通', exact: true }).click()
    await hookBrowse.click()
    await picker.getByRole('button', { name: '收藏当前目录', exact: true }).click()
    await picker.getByRole('button', { name: '上一级', exact: true }).click()
    await picker.getByRole('button', { name: 'Group A', exact: true }).click()
    await page.waitForFunction(() => !Array.from(document.querySelectorAll('dialog[open] button')).find(el => el.textContent === '重命名')?.disabled)
    await page.keyboard.press('F2')
    await renameNameInput.fill('Renamed Hook')
    await picker.getByRole('button', { name: '保存名称', exact: true }).click()
    await picker.getByRole('button', { name: 'Renamed Hook', exact: true }).waitFor()
    assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue(), 'C:\\assets\\Renamed Hook')
    assert.match(await page.getByRole('textbox', { name: '文件夹', exact: true }).inputValue(), /Renamed Hook/)
    assert.equal(await picker.getByRole('button', { name: '打开收藏 C:\\assets\\Renamed Hook', exact: true }).count(), 1)
    await page.evaluate(() => { window.trashMode = 'success' })
    await picker.getByRole('button', { name: '移入回收站', exact: true }).click()
    await picker.getByRole('button', { name: 'Renamed Hook', exact: true }).waitFor({ state: 'detached' })
    assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue(), '')
    assert.equal(await picker.getByRole('button', { name: '打开收藏 C:\\assets\\Renamed Hook', exact: true }).count(), 0)
    assert.equal(await page.getByRole('textbox', { name: '文件夹', exact: true }).inputValue(), 'C:\\assets\\Group B')
    await picker.getByRole('button', { name: '取消', exact: true }).click()
    // Post-processing is still running: no premature final output or celebration.
    taskFixtures = [{ task_id: 'output-status-test', task_name: '封面状态回归', status: 'running',
      log_lines: [], output_files: [], progress: 50, current: 0, total: 2,
      message: '基础混剪完成，随机封面处理中' }]
    await page.getByRole('button', { name: /^任务/ }).click()
    await page.getByText('基础混剪完成，随机封面处理中', { exact: true }).waitFor()
    await page.getByRole('button', { name: /^产出/ }).click()
    await page.getByText('暂无产出', { exact: true }).waitFor()
    assert.equal(await page.getByText('任务完成', { exact: true }).count(), 0)
    const warningFile = 'C:\\output\\保留基础视频.mp4'
    const finalFile = '/output/正常成品.mp4'
    const outputWarning = '随机封面未完成：用户已停止，保留基础视频。'
    taskFixtures = [{ ...taskFixtures[0], status: 'partial', progress: 100, current: 2,
      message: '已保留 2 条视频，其中 1 条后处理未完成', output_files: [warningFile, finalFile],
      output_warnings: { [warningFile]: outputWarning }, output_elapsed: { [warningFile]: 12.5, [finalFile]: 13 } }]
    await page.getByRole('status').filter({ hasText: '部分完成：封面状态回归' }).waitFor()
    await page.getByText('保留基础视频.mp4', { exact: true }).waitFor()
    await page.getByText('正常成品.mp4', { exact: true }).waitFor()
    assert.equal(await page.getByText('任务完成', { exact: true }).count(), 0)
    assert.equal(await page.getByText('有警告 · 后处理未完成', { exact: true }).count(), 1)
    await page.getByText('有警告 · 后处理未完成', { exact: true }).click()
    await page.getByText(outputWarning, { exact: true }).waitFor()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-output-warning-dark.png') })
    await page.getByRole('button', { name: /^任务/ }).click()
    await page.getByText('部分完成', { exact: true }).waitFor()
    await page.getByText(taskFixtures[0].message, { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    await page.getByRole('button', { name: /^产出/ }).click()
    await page.getByText('有警告 · 后处理未完成', { exact: true }).click()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-output-warning-light.png') })
    // A row stop request must affect just that task, never the other active rows.
    const taskDefaults = { log_lines: [], output_files: [], progress: 0, current: 0, total: 2, message: '' }
    taskFixtures = [
      { ...taskDefaults, task_id: 'stop-a', task_name: '任务甲', status: 'running' },
      { ...taskDefaults, task_id: 'stop-b', task_name: '任务乙', status: 'pending' },
      { ...taskDefaults, task_id: 'already-done', task_name: '已完成任务', status: 'completed', progress: 100 },
    ]
    await page.getByRole('button', { name: /^任务/ }).click()
    const stopA = page.getByRole('button', { name: '停止任务 任务甲', exact: true })
    const stopB = page.getByRole('button', { name: '停止任务 任务乙', exact: true })
    await stopA.waitFor()
    assert.equal(await stopB.isEnabled(), true)
    assert.equal(await page.getByRole('button', { name: '停止任务 已完成任务', exact: true }).isDisabled(), true)
    assert.equal(await page.getByRole('button', { name: '继续任务 已完成任务', exact: true }).isDisabled(), true)
    await stopA.click()
    await page.getByText('停止中…', { exact: true }).waitFor()
    assert.equal(await stopA.isDisabled(), true)
    // Force a duplicate DOM click: disabled state and the request guard reject it.
    await stopA.evaluate(button => button.click())
    assert.equal(await stopB.isEnabled(), true)
    assert.deepEqual(taskStopCalls, ['stop-a'])
    assert(pendingStopRoute)
    taskFixtures[0] = { ...taskFixtures[0], status: 'stopped', message: '任务甲已停止', stopping: true,
      can_resume: false, resume_remaining: 1, current: 1, progress: 50, output_files: ['C:\\output\\任务甲已完成.mp4'] }
    await pendingStopRoute.fulfill({ json: { message: '停止指令已发送' } })
    pendingStopRoute = null
    await page.getByText('任务甲已停止', { exact: true }).waitFor()
    assert.equal(await stopA.isDisabled(), true)
    assert.deepEqual(taskGetCalls, ['stop-a'])
    assert.deepEqual(taskStopCalls, ['stop-a'])
    assert.equal(await stopB.isEnabled(), true)
    failNextStop = true
    await stopB.click()
    await page.getByRole('status').filter({ hasText: '停止失败：任务乙。测试停止失败' }).waitFor()
    assert.equal(await stopB.isEnabled(), true)
    assert.deepEqual(taskStopCalls, ['stop-a', 'stop-b'])
    assert.equal(taskFixtures[1].status, 'pending')
    const resumeA = page.getByRole('button', { name: '继续任务 任务甲', exact: true })
    assert.equal(await resumeA.isDisabled(), true)
    await page.getByText('等待子进程退出', { exact: true }).waitFor()
    // Resume is enabled only when the backend reports every old worker drained.
    taskFixtures[0] = { ...taskFixtures[0], stopping: false, can_resume: true }
    await page.getByText('剩余 1 个', { exact: true }).waitFor()
    assert.equal(await resumeA.isEnabled(), true)
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-task-resume-light.png') })
    await page.getByRole('button', { name: 'Dark', exact: true }).click()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-task-resume-dark.png') })
    await page.getByRole('button', { name: 'Light', exact: true }).click()
    // An API conflict keeps the same outputs/status and allows retry.
    failNextResume = true
    await resumeA.click()
    await page.getByRole('status').filter({ hasText: '继续失败：任务甲。测试仍在清理，请稍后重试' }).waitFor()
    assert.equal(await resumeA.isEnabled(), true)
    assert.deepEqual(taskFixtures[0].output_files, ['C:\\output\\任务甲已完成.mp4'])
    await resumeA.click()
    await page.getByText('继续中…', { exact: true }).waitFor()
    await resumeA.evaluate(button => button.click())
    assert.equal(await resumeA.isDisabled(), true)
    assert.equal(await stopB.isEnabled(), true, 'other tasks stay independently stoppable')
    assert.deepEqual(taskResumeCalls, ['stop-a', 'stop-a'])
    assert(pendingResumeRoute)
    taskFixtures[0] = { ...taskFixtures[0], status: 'running', can_resume: false, message: '任务甲继续生成剩余视频' }
    await pendingResumeRoute.fulfill({ json: { task_id: 'stop-a', message: '已继续原任务' } })
    pendingResumeRoute = null
    await page.getByText('任务甲继续生成剩余视频', { exact: true }).waitFor()
    assert.equal(await stopA.isEnabled(), true)
    assert.equal(await resumeA.isDisabled(), true)
    assert.deepEqual(taskFixtures[0].output_files, ['C:\\output\\任务甲已完成.mp4'])
    assert.deepEqual(taskGetCalls, ['stop-a', 'stop-a'])
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-task-stop-light.png') })
    // Production and benchmarking must not compete; preserve the existing stop isolation assertions above.
    const benchmarkButton = page.getByRole('button', { name: '智能压测', exact: true })
    const concurrencyInput = page.getByRole('textbox', { name: '并发', exact: true })
    await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).fill('C:\\assets\\benchmark-hook')
    await concurrencyInput.fill('4')
    assert.equal(await benchmarkButton.isDisabled(), true)
    assert.equal(benchmarkCalls.length, 0)
    taskFixtures[1] = { ...taskFixtures[1], status: 'running', message: '生产任务仍在运行' }
    await page.getByText('生产任务仍在运行', { exact: true }).waitFor()
    assert.equal(await benchmarkButton.isDisabled(), true)
    assert.equal(benchmarkCalls.length, 0)
    taskFixtures = []
    await page.getByText('暂无任务', { exact: true }).waitFor()
    await benchmarkButton.click()
    const realProgress = page.getByRole('button', { name: '压测中 17%', exact: true })
    await realProgress.waitFor()
    assert.equal(await page.getByRole('button', { name: '启动渲染', exact: true }).isDisabled(), true)
    // Keep backend progress unchanged beyond several old fake-progress timer ticks.
    await page.waitForTimeout(2600)
    assert.equal(await realProgress.count(), 1)
    taskFixtures[0] = { ...taskFixtures[0], progress: 43, current: 3, message: '测试服务端真实进度 43%' }
    await page.getByRole('button', { name: '压测中 43%', exact: true }).waitFor()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/ui-benchmark-progress.png') })
    // Cancel a registered benchmark through its individual task button.
    await page.getByRole('button', { name: '停止任务 智能压测回归 1', exact: true }).click()
    await page.getByText('停止中…', { exact: true }).waitFor()
    assert.equal(taskStopCalls.at(-1), 'benchmark-ui-1')
    taskFixtures[0] = { ...taskFixtures[0], status: 'stopped', message: '测试压测已停止' }
    await pendingStopRoute.fulfill({ json: { message: '停止指令已发送' } })
    pendingStopRoute = null
    await page.getByText('测试压测已停止', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '继续任务 智能压测回归 1', exact: true }).isDisabled(), true)
    await pendingBenchmarkRoute.fulfill({ json: { error: '用户已停止压测', cancelled: true, best_concurrent: null, results: {} } })
    pendingBenchmarkRoute = null
    await benchmarkButton.waitFor()
    assert.equal(await concurrencyInput.inputValue(), '4')
    assert.equal(await page.getByText('任务完成', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('status').filter({ hasText: '任务完成：智能压测' }).count(), 0)
    // Unstable/no-recommendation results keep the user's configured concurrency.
    await benchmarkButton.click()
    await realProgress.waitFor()
    taskFixtures[0] = { ...taskFixtures[0], status: 'completed', progress: 100, message: '测试无推荐已结束' }
    await pendingBenchmarkRoute.fulfill({ json: { best_concurrent: null, note: '不稳定样本不推荐', sample_count: 4,
      results: { 4: { concurrent: 4, total_time: 35, avg_video_elapsed: 28, stable: false, reason: '测试 GPU 重试' } },
      verification_results: {} } })
    pendingBenchmarkRoute = null
    await page.getByRole('status').filter({ hasText: '压测未得到可靠推荐，当前并发设置未改变' }).waitFor()
    await benchmarkButton.waitFor()
    await page.getByText('测试无推荐已结束', { exact: true }).waitFor()
    assert.equal(await concurrencyInput.inputValue(), '4')
    assert.equal(await page.getByText('任务完成', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('status').filter({ hasText: '任务完成：智能压测' }).count(), 0)
    // A reliable recommendation applies once; report throughput and actual latency separately.
    await benchmarkButton.click()
    await realProgress.waitFor()
    taskFixtures[0] = { ...taskFixtures[0], status: 'completed', progress: 100, message: '测试可靠推荐已结束' }
    await pendingBenchmarkRoute.fulfill({ json: { best_concurrent: 2, sample_count: 4,
      results: { 2: { concurrent: 2, total_time: 26, videos_per_minute: 9.23, avg_video_elapsed: 11, stable: true } },
      verification_results: { 2: { concurrent: 2, total_time: 27, videos_per_minute: 8.89, avg_video_elapsed: 12, stable: true } } } })
    pendingBenchmarkRoute = null
    await page.getByRole('status').filter({ hasText: '压测建议 2 路并发' }).waitFor()
    await benchmarkButton.waitFor()
    await page.getByText('测试可靠推荐已结束', { exact: true }).waitFor()
    assert.equal(await concurrencyInput.inputValue(), '2')
    assert.equal(benchmarkCalls.length, 3)
    assert.equal(await page.getByText('任务完成', { exact: true }).count(), 0)
    await page.getByRole('button', { name: /^日志/ }).click()
    await page.getByText(/\[初测\] 2 路，同批 4 条总耗时 26 秒，9\.23 条\/分，单条实际平均 11 秒/).waitFor()
    await page.getByText(/\[复测\] 2 路，同批 4 条总耗时 27 秒，8\.89 条\/分，单条实际平均 12 秒/).waitFor()
    await page.getByText(/不稳定：测试 GPU 重试/).waitFor()
    taskFixtures = null
    // Migrating legacy Body-duration settings must notify once and preserve music.
    await page.evaluate(() => localStorage.setItem('vm-config', JSON.stringify({ bgm_dir: 'legacy.wav',
      vol_bgm: 45, apply_bgm_to_hook: false, duration_mode: 'bgm' })))
    await page.reload()
    await page.getByText(/^旧版 Body 音乐与音量已保留/).waitFor()
    assert.equal(await page.getByRole('textbox', { name: 'Body BGM 路径', exact: true }).inputValue(), 'legacy.wav')
    assert.equal(await page.getByRole('spinbutton', { name: 'Body BGM 音量', exact: true }).inputValue(), '45')
    assert.equal(await page.getByRole('button', { name: '按片段数量', exact: true }).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.evaluate(() => localStorage.getItem('vm-bgm-migration-notice')), null)
    await page.reload()
    assert.equal(await page.getByText(/^旧版 Body 音乐与音量已保留/).count(), 0)
    assert.deepEqual(errors, [])
    console.log('UI smoke passed: directory/BGM controls, final-only outputs, partial warnings, isolated stopping, production/benchmark exclusion, real benchmark progress, cancellation, stable recommendations and throughput/latency reporting.')
  } finally {
    await browser?.close()
    await new Promise(resolve => server.close(resolve))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
