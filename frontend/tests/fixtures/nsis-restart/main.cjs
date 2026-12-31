// Packaged, isolated test application. Never uses VideoMatrix's app ID,
// installation directory, profile, backend, update feed or signing key.
const { app } = require('electron')
const fs = require('node:fs'), path = require('node:path')
const { WindowsUpdateInstaller } = require('./windows-update.cjs')
const root = path.dirname(path.dirname(process.execPath))
const control = JSON.parse(fs.readFileSync(path.join(root, 'control.json'), 'utf8'))
if (control.root !== root || !path.basename(root).startsWith('vm-nsis-e2e-')) throw new Error('Invalid isolated test root')
app.setPath('userData', path.join(root, 'profile'))
app.whenReady().then(async () => {
  if (app.getVersion() === '1.0.1') {
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ version: app.getVersion(), argv: process.argv, executable: process.execPath, pid: process.pid }))
    app.quit(); return
  }
  if (app.getVersion() !== '1.0.0') throw new Error('Unexpected fixture version')
  await new WindowsUpdateInstaller().install({ installer: control.installer, executable: process.execPath,
    fromVersion: app.getVersion(), targetVersion: '1.0.1',
    prepare: async () => fs.writeFileSync(path.join(root, 'prepared'), 'old backend quiesced'),
    recover: async () => fs.writeFileSync(path.join(root, 'recovered'), 'failed launch'),
    record: record => fs.writeFileSync(path.join(root, 'attempt.json'), JSON.stringify(record)), quit: async () => app.quit(),
  })
}).catch(error => { fs.writeFileSync(path.join(root, 'error.txt'), String(error.stack || error)); app.exit(1) })
