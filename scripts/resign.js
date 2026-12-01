const { execSync } = require('child_process')
const path = require('path')

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return

  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)

  console.log(`Re-signing ${appPath} with ad-hoc identity...`)

  // Remove extended attributes that interfere with code signing
  execSync(`xattr -cr "${appPath}"`, { stdio: 'inherit' })

  // Ad-hoc sign the entire .app bundle (deep covers frameworks and helpers)
  execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'inherit' })

  console.log('Re-signing complete.')
}
