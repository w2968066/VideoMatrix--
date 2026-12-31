// Isolated renderer test. No user profile, real task, file picker or installer.
const { chromium } = require('playwright')
const http = require('node:http'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const secret = 'PRIVATE_CUSTOMER_七号'
const folder = `D:\\${secret}\\没有扩展名`, output = `${folder}\\私人视频.mp4`
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aPt8AAAAASUVORK5CYII='
async function main() {
  const root = path.resolve(__dirname, '../dist/renderer')
  const server = http.createServer((req, res) => {
    const file = path.resolve(root, '.' + (req.url === '/' ? '/index.html' : req.url.split('?')[0]))
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end()
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
    res.end(fs.readFileSync(file))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1280, height: 1080 } }), errors = [], submissions = []
    page.on('pageerror', error => errors.push(error.message))
    const job = { task_id: 'privacy-job', task_name: `${secret}款式`, status: 'partial', created_at: new Date().toISOString(), total: 5, current: 2, progress: 40,
      output_files: [output], output_elapsed: { [output]: 3.2 }, output_warnings: { [output]: `无法处理 ${output}` },
      log_lines: [`[${secret}款式] 处理 ${output}`, `仅文件名：${secret}无扩展名`], message: `已保留 ${output}`, can_resume: true, resume_remaining: 3 }
    await page.route('**/api/**', async route => {
      const url = route.request().url()
      let json = []
      if (url.endsWith('/health')) json = { status: 'ok' }
      else if (url.endsWith('/tasks') && route.request().method() === 'POST') { submissions.push(route.request().postDataJSON()); json = { task_id: 'created-fixture' } }
      else if (url.endsWith('/tasks')) json = [job]
      else if (url.endsWith('/framing/preview')) json = { image_url: image, file_path: output, time_seconds: 4.2, width: 1080, height: 1920 }
      await route.fulfill({ json })
    })
    await page.addInitScript(({ folder, output, secret }) => {
      localStorage.setItem('vm-config', JSON.stringify({ hook_dir: folder, body_dirs: [folder], body_mode: 'grouped', body_groups: [{ enabled: true, folder, clip_count: 2, clip_duration: 1 }],
        voice_dir: `${folder}\\配音.mp3`, srt_dir: folder, watermark_path: `${folder}\\水印.png`, base_out_dir: folder,
        variant_blend_path: output, bgm_tracks: Object.fromEntries(['full', 'hook', 'body'].map(scope => [scope, { enabled: true, path: `${folder}\\${scope}.mp3`, volume: 30, fade_in: 0, fade_out: 0, short_behavior: 'loop', source_mode: 'start', overlap: 0 }])) }))
      window.privateFileActions = []
      window.electronAPI = { getBackendPort: async () => 8765, openPath: async () => window.privateFileActions.push('openPath'), openFile: async () => { window.privateFileActions.push('openFile'); return null },
        getUpdateState: async () => ({ phase: 'ready', currentVersion: '2.8.1', version: '2.9.0', development: true, platform: 'win32-x64', busy: false, resumable: 0, received: 1, total: 1,
          message: `读取 ${folder} 失败`, source: secret, notes: [`${secret} 更新公告`], preferences: { autoCheck: true, autoDownload: true, sources: [{ id: 'private', label: secret, kind: 'feed', url: `https://example.invalid/${secret}/update.json`, enabled: true }] } }),
        getUpdatePresets: async () => [], onUpdateState: () => () => {} }
    }, { folder, output, secret })
    await page.goto(`http://127.0.0.1:${server.address().port}`)
    const toggle = page.getByRole('button', { name: '隐私模式', exact: true })
    await toggle.waitFor(); await page.getByText(`仅文件名：${secret}无扩展名`, { exact: true }).waitFor()
    const configBefore = await page.evaluate(() => localStorage.getItem('vm-config'))
    const original = await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue()
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    const privacyBounds = await toggle.boundingBox(), updateBounds = await page.getByRole('button', { name: '在线更新设置' }).boundingBox()
    assert(privacyBounds.x + privacyBounds.width <= updateBounds.x, 'Privacy button must sit immediately left of online updates')
    async function noLeaks() {
      const values = await page.evaluate(() => ({ text: document.body.innerText, fields: Array.from(document.querySelectorAll('input')).map(input => input.value).join('|'),
        hints: Array.from(document.querySelectorAll('[title],[aria-label],[alt]')).map(element => [element.getAttribute('title'), element.getAttribute('aria-label'), element.getAttribute('alt')].join('|')).join('|') }))
      for (const value of Object.values(values)) assert(!value.includes(secret), 'Sensitive filename/path leaked in visible text, input value or hover/accessibility label')
    }
    await noLeaks()
    assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).getAttribute('readonly'), '')
    assert.equal(await page.evaluate(() => localStorage.getItem('vm-config')), configBefore)
    await page.getByRole('button', { name: /^任务\s*1$/ }).click(); await noLeaks()
    await page.getByText('任务名称已隐藏', { exact: true }).first().waitFor()
    assert((await page.locator('body').innerText()).includes('2/5'))
    await page.getByRole('button', { name: /^产出\s*1$/ }).click(); await noLeaks()
    await page.getByText('文件名已隐藏', { exact: true }).first().waitFor()
    assert.equal(await page.getByRole('button', { name: '打开', exact: true }).isDisabled(), true)
    await page.getByRole('button', { name: /去重变换/ }).first().click(); await noLeaks()
    await page.getByRole('button', { name: 'Hook画面设置', exact: true }).click()
    const framing = page.getByRole('dialog', { name: 'Hook 素材放大裁切' })
    await framing.getByRole('button', { name: 'Hook预览', exact: true }).click()
    await framing.getByText(/文件名已隐藏/).waitFor(); await noLeaks()
    await framing.getByRole('button', { name: '关闭Hook设置', exact: true }).click()
    await page.getByRole('button', { name: '在线更新设置' }).click()
    const update = page.getByRole('dialog', { name: '在线更新', exact: true })
    await update.getByText('更新详情已隐藏', { exact: true }).waitFor(); await noLeaks()
    assert.equal(await update.getByRole('button', { name: '安装包目录', exact: true }).isDisabled(), true)
    assert.equal(await update.locator('.update-sources').count(), 0)
    await update.getByRole('button', { name: '关闭在线更新', exact: true }).click()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/privacy-dark.png') })
    await page.getByRole('button', { name: 'Light', exact: true }).click(); await noLeaks()
    await page.screenshot({ path: path.resolve(__dirname, '../dist/privacy-light.png') })
    await page.reload(); await toggle.waitFor(); assert.equal(await toggle.getAttribute('aria-pressed'), 'true'); await noLeaks()
    await toggle.click(); assert.equal(await page.getByRole('textbox', { name: 'Hook 首段', exact: true }).inputValue(), original)
    assert.equal(await page.evaluate(() => localStorage.getItem('vm-config')), configBefore)
    assert.deepEqual(await page.evaluate(() => window.privateFileActions), [])
    await toggle.click()
    const created = page.waitForResponse(response => response.url().endsWith('/tasks') && response.request().method() === 'POST')
    await page.getByRole('button', { name: '启动渲染', exact: true }).click(); await created
    assert.equal(submissions.length, 1); assert.equal(submissions[0].config.hook_dir, folder)
    assert.equal(submissions[0].config.body_groups[0].folder, folder)
    assert.deepEqual(errors, [])
    console.log('Privacy UI passed: paths/groups/BGM/files/logs/tasks/previews/updater, hidden titles, persisted toggle, unchanged config and actual render payload, dark/light.')
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
