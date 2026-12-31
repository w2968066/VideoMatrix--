const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), Module = require('node:module')
const esbuild = require('esbuild')
const filename = path.resolve(__dirname, '../src/main/windowsUpdate.ts')
const mod = new Module(filename, module); mod.paths = Module._nodeModulePaths(path.dirname(filename))
mod._compile(esbuild.buildSync({ entryPoints: [filename], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text, filename)
const { nsisUpdateArgs, WindowsUpdateInstaller, saveInstallRecord, installStartupNotice } = mod.exports
const installer = 'C:\\Users\\test\\更新 缓存\\Setup.exe', executable = 'D:\\测试 安装 & 保留\\VideoMatrix.exe'

test('uses official NSIS silent/force-run flags and pins the existing install directory last', () => {
  assert.deepEqual(nsisUpdateArgs(installer, executable), ['--updated', '/S', '--force-run', '/D=D:\\测试 安装 & 保留'])
  for (const invalid of ['Setup.exe', 'C:\\temp\\setup.cmd', 'C:\\bad"path\\Setup.exe', 'C:\\bad\npath\\Setup.exe']) assert.throws(() => nsisUpdateArgs(invalid, executable), /无效/)
  assert.throws(() => nsisUpdateArgs(executable, executable), /软件本身/)
  assert.throws(() => nsisUpdateArgs(installer, 'C:\\VideoMatrix.exe'), /根目录/)
})
function options(events, extra = {}) {
  return { installer, executable, fromVersion: '2.8.0', targetVersion: '2.8.1',
    prepare: async () => events.push('prepare'), recover: async () => events.push('recover'), quit: async () => events.push('quit'),
    launch: async (file, args) => { assert.equal(file, installer); assert.equal(args.at(-1), '/D=D:\\测试 安装 & 保留'); events.push('launch') },
    record: record => events.push(record.phase), ...extra }
}
test('drains backend before spawning, records handoff, then quits without installer UI', async () => {
  const events = []; await new WindowsUpdateInstaller().install(options(events))
  assert.deepEqual(events, ['preparing', 'prepare', 'handed-off', 'launch', 'quit'])
})
test('busy cleanup aborts before launch, and failed spawn recovers the original application', async () => {
  for (const stage of ['prepare', 'launch']) {
    const events = []
    await assert.rejects(new WindowsUpdateInstaller().install(options(events, { [stage]: async () => { throw new Error(`${stage} failed`) } })), /failed/)
    assert(!events.includes('quit')); assert(events.includes('recover')); assert.equal(events.at(-1), 'failed')
    if (stage === 'prepare') assert(!events.includes('handed-off'))
  }
})
test('does not restart old backend into files owned by an already running installer', async () => {
  const events = []
  await assert.rejects(new WindowsUpdateInstaller().install(options(events, { quit: async () => { throw new Error('quit failed') } })), /quit failed/)
  assert(!events.includes('recover'))
})
test('duplicate install is rejected while the first handoff is still preparing', async () => {
  const events = [], manager = new WindowsUpdateInstaller(); let release
  const promise = manager.install(options(events, { prepare: () => new Promise(resolve => { release = resolve }) }))
  await assert.rejects(manager.install(options(events)), /重复/)
  release(); await promise; assert.equal(events.filter(event => event === 'launch').length, 1)
})
test('startup confirms the expected healthy version; diagnostic paths are never executed', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-install-notice-')), file = path.join(directory, 'attempt.json')
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const record = { schema: 1, fromVersion: '2.8.0', targetVersion: '2.8.1', executable, installer, phase: 'handed-off', at: new Date().toISOString() }
  saveInstallRecord(file, record)
  assert.match(installStartupNotice(file, '2.8.0', executable), /尚未确认完成/)
  assert.equal(installStartupNotice(file, '2.8.1', 'D:\\other\\VideoMatrix.exe'), null)
  assert.match(installStartupNotice(file, '2.8.1', executable), /启动检查通过/)
  assert.equal(JSON.parse(fs.readFileSync(file)).phase, 'completed')
  assert.equal(installStartupNotice(file, '2.8.1', executable), null)
})
