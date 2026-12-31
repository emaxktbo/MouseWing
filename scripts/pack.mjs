import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import checks from './check-secrets.cjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [platform = process.platform, arch = process.arch] = process.argv.slice(2)
if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
  throw Error('Usage: npm run pack -- [darwin|win32|linux] [arm64|x64]')
}
// Inspect the actual release inputs, even if a file is ignored by Git.
const files = new Set([
  'package.json',
  'assets/wing.svg',
  'assets/wing.png',
  'assets/wing.icns',
  'src/main.cjs',
  'src/preload.cjs',
  'src/chat.cjs',
  'src/commands.cjs',
  'src/store.cjs',
  'src/ui/index.html',
  'src/ui/ui.js',
  'src/ui/style.css',
])
const directories = new Set(['assets', 'src', 'src/ui'])
for (const name of [...directories, ...files]) {
  const full = path.join(root, name)
  if (fs.lstatSync(full).isSymbolicLink()) throw Error('禁止打包符号链接 ' + name)
  if (files.has(name)) {
    const issue = checks.inspect(name, fs.readFileSync(full))
    if (issue) throw Error(name + ' ' + issue)
  }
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
  ignore: (file) => {
    const name = file.replaceAll('\\', '/').replace(/^\//, '')
    return !!name && !directories.has(name) && !files.has(name)
  },
  prune: false,
})
if (platform === 'darwin' && process.platform === 'darwin') {
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(folder, 'MouseWing.app')])
}
console.log(folder)
