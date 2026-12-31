import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
  throw Error('Usage: npm run pack -- [darwin|win32|linux] [arm64|x64]')
}
const [folder] = await packager({
  dir: root,
  name: 'MouseWing',
  platform,
  arch,
  out: path.join(root, 'dist'),
  overwrite: true,
  asar: true,
  appBundleId: 'io.github.emaxktbo.mousewing',
  icon: platform === 'darwin' ? path.join(root, 'assets/wing.icns') : undefined,
  // Only the runtime, icons and app manifest belong in releases.
  ignore: (file) =>
    !!file && !/^\/?(src|assets|package\.json)(\/|$)/.test(file.replaceAll('\\', '/')),
  prune: false,
})
if (platform === 'darwin' && process.platform === 'darwin') {
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(folder, 'MouseWing.app')])
}
console.log(folder)
