// Manual integration test: installs ONLY a fresh, distinct fixture application
// under .release-tools, then silently updates/relaunches/uninstalls that fixture.
// Does not install or terminate the user's VideoMatrix application.
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process')
const assert = require('node:assert/strict'), esbuild = require('esbuild')
const { build, Platform, Arch } = require('electron-builder')
async function run(file, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, env, stdio: 'ignore' })
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} exited ${code}`)))
  })
}
async function until(predicate, timeout = 120000) {
  const start = Date.now()
  while (!predicate()) { if (Date.now() - start > timeout) throw new Error('Timed out waiting for fixture relaunch'); await new Promise(resolve => setTimeout(resolve, 250)) }
}
async function main() {
  if (process.platform !== 'win32') throw new Error('Windows-only isolated NSIS test')
  const workspace = path.resolve(__dirname, '../..'), base = path.join(workspace, '.release-tools')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'vm-nsis-e2e-')), project = path.join(root, 'project')
  const productName = `VMUpdateFixture${Date.now()}`, appId = `com.videomatrix.updatetest.${Date.now()}`
  fs.mkdirSync(project); fs.mkdirSync(path.join(root, 'profile'))
  fs.writeFileSync(path.join(root, 'profile', 'user-config.json'), '{"keep":"原配置"}')
  fs.copyFileSync(path.join(__dirname, 'fixtures/nsis-restart/main.cjs'), path.join(project, 'main.cjs'))
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'vm-update-fixture', version: '1.0.0', main: 'main.cjs', description: 'Isolated updater integration fixture', author: 'VideoMatrix tests' }))
  esbuild.buildSync({ entryPoints: [path.join(workspace, 'frontend/src/main/windowsUpdate.ts')], outfile: path.join(project, 'windows-update.cjs'), bundle: true, platform: 'node', format: 'cjs' })
  const installers = []
  for (const version of ['1.0.0', '1.0.1']) {
    const output = path.join(root, version)
    installers.push(path.join(output, `Fixture-${version}.exe`))
    await build({ projectDir: project, targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never', config: {
      appId, productName, electronVersion: require('electron/package.json').version,
      electronDist: path.join(workspace, 'frontend/node_modules/electron/dist'),
      extraMetadata: { version }, directories: { output }, files: ['main.cjs', 'windows-update.cjs'],
      artifactName: 'Fixture-${version}.exe', win: { icon: path.join(workspace, 'frontend/public/icon.ico') },
      nsis: { oneClick: false, allowToChangeInstallationDirectory: true, createDesktopShortcut: false, createStartMenuShortcut: false, runAfterFinish: false },
    } })
  }
  // Spaces, Chinese and & intentionally exercise argument-array quoting.
  const installDir = path.join(root, '测试 安装 & keep')
  assert(path.resolve(installDir).startsWith(root + path.sep))
  fs.writeFileSync(path.join(root, 'control.json'), JSON.stringify({ root, installer: installers[1] }))
  let installed = false
  try {
    await run(installers[0], ['/S', `/D=${installDir}`]); installed = true
    const executable = path.join(installDir, `${productName}.exe`)
    assert(fs.existsSync(executable), 'Initial fixture did not install into the requested path')
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    await run(executable, [], env)
    await until(() => fs.existsSync(path.join(root, 'result.json')) || fs.existsSync(path.join(root, 'error.txt')))
    if (fs.existsSync(path.join(root, 'error.txt'))) throw new Error(fs.readFileSync(path.join(root, 'error.txt'), 'utf8'))
    const result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'))
    assert.equal(result.version, '1.0.1'); assert.equal(result.executable, executable)
    assert(result.argv.includes('--updated'), 'New fixture was not relaunched by the update installer')
    assert(fs.existsSync(path.join(root, 'prepared')))
    assert(!fs.existsSync(path.join(root, 'recovered')))
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'attempt.json'))).phase, 'handed-off')
    assert.equal(fs.readFileSync(path.join(root, 'profile/user-config.json'), 'utf8'), '{"keep":"原配置"}')
    console.log('PASS: real NSIS 1.0.0 -> 1.0.1 silent overwrite and automatic relaunch; Chinese/space/& path; preserved isolated config.')
    console.log(`Evidence: ${root}`)
  } finally {
    if (installed) {
      // Only the unique fixture's own uninstaller, never VideoMatrix's.
      const uninstaller = path.join(installDir, `Uninstall ${productName}.exe`)
      if (fs.existsSync(uninstaller)) { await new Promise(resolve => setTimeout(resolve, 1500)); await run(uninstaller, ['/S']) }
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
