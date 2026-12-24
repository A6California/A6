const { execFileSync } = require('node:child_process')
const path = require('node:path')

function codesignArgs(appPath) {
  return ['--force', '--deep', '--sign', '-', appPath]
}

async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appName = context.packager.appInfo.productFilename
  const appPath = path.join(context.appOutDir, `${appName}.app`)
  execFileSync('codesign', codesignArgs(appPath), { stdio: 'inherit' })
}

module.exports = afterPack
module.exports.codesignArgs = codesignArgs
module.exports.default = afterPack
