const { test } = require('node:test')
const assert = require('node:assert/strict'), path = require('node:path'), Module = require('node:module')
const esbuild = require('esbuild')
function load() {
  const file = path.resolve(__dirname, '../src/renderer/privacy.ts'), mod = new Module(file, module)
  mod.paths = Module._nodeModulePaths(path.dirname(file))
  mod._compile(esbuild.buildSync({ entryPoints: [file], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false }).outputFiles[0].text, file)
  return mod.exports
}
test('privacy is an independent persisted display preference; paths and config are untouched', () => {
  const previous = global.localStorage, values = new Map([['vm-config', '{"hook_dir":"D:\\\\private"}']])
  global.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  try {
    const { usePrivacy, privateText, PRIVACY_KEY } = load()
    assert.equal(usePrivacy.getState().enabled, false)
    const config = values.get('vm-config'), path = 'D:\\客户 私密素材\\没有扩展名'
    usePrivacy.getState().setEnabled(true)
    assert.equal(privateText(path, true), '内容已隐藏'); assert.equal(privateText(path, false), path)
    assert.equal(privateText('', true), ''); assert.equal(values.get('vm-config'), config)
    assert.equal(values.get(PRIVACY_KEY), 'true'); assert.equal(load().usePrivacy.getState().enabled, true)
    usePrivacy.getState().setEnabled(false)
    assert.equal(values.get(PRIVACY_KEY), 'false'); assert.equal(values.get('vm-config'), config)
  } finally { global.localStorage = previous }
})
test('privacy still toggles if browser storage is unavailable', () => {
  const previous = global.localStorage
  global.localStorage = { getItem: () => { throw new Error('unavailable') }, setItem: () => { throw new Error('unavailable') } }
  try { const { usePrivacy } = load(); usePrivacy.getState().setEnabled(true); assert.equal(usePrivacy.getState().enabled, true) }
  finally { global.localStorage = previous }
})
