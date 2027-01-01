import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { nativeTarget } from '../src/control.cjs'
import checks from './check-secrets.cjs'
import { buildLookup } from './lookup.mjs'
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
  'src/transport.cjs',
  'src/provider.cjs',
  'src/ui/provider.js',
  'src/commands.cjs',
  'src/control.cjs',
  'src/desktop.cjs',
  'src/intent.cjs',
  'src/access.cjs',
  'src/ocr.cjs',
  'src/prediction.cjs',
  'src/vision.cjs',
  'src/computer.cjs',
  'src/ui/decision.js',
  'src/ui/desktop.js',
  'src/ui/frames.js',
  'src/ui/region.js',
  'src/ui/analysis.js',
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
// Resolve one platform binary from the integrity-pinned lockfile. No project
// secrets, npm configuration files or dev dependencies enter the native folder.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'mousewing-native-'))
try {
  for (const n of ['package.json', 'package-lock.json'])
    fs.copyFileSync(path.join(root, n), path.join(stage, n))
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      'ci',
      '--ignore-scripts',
      '--omit=dev',
      '--no-fund',
      '--no-audit',
      '--os=' + platform,
      '--cpu=' + arch,
    ],
    { cwd: stage, stdio: 'inherit' },
  )
  const target = nativeTarget(platform, arch)
  const modules = path.join(stage, 'node_modules', '@touchifyapp')
  const native = path.join(modules, 'enigo-' + target, 'enigo.' + target + '.node')
  const license = path.join(stage, 'Enigo-LICENSE.txt')
  fs.copyFileSync(path.join(modules, 'enigo', 'LICENSE'), license)
  for (const resource of [native, license]) {
    if (
      !fs.lstatSync(resource).isFile() ||
      checks.inspect(path.basename(resource), fs.readFileSync(resource))
    )
      throw Error('原生输入组件未通过检查')
  }
  // Only the SIMD LSTM core and two integer language packs ship. No downloader.
  const ocr = path.join(stage, 'ocr')
  fs.mkdirSync(ocr)
  const core = path.join(stage, 'node_modules', 'tesseract.js-core')
  const resources = [
    path.join(root, 'src', 'ocr.cjs'),
    path.join(root, 'src', 'prediction.cjs'),
    path.join(core, 'LICENSE'),
    path.join(core, 'tesseract-core-simd-lstm.js'),
    path.join(core, 'tesseract-core-simd-lstm.wasm'),
    ...['chi_sim', 'eng'].map((lang) =>
      path.join(
        stage,
        'node_modules',
        '@tesseract.js-data',
        lang,
        '4.0.0_best_int',
        lang + '.traineddata.gz',
      ),
    ),
    path.join(root, 'docs', 'OCR-NOTICE.txt'),
  ]
  for (const source of resources) {
    const file = path.basename(source)
    if (!fs.lstatSync(source).isFile() || checks.inspect(file, fs.readFileSync(source)))
      throw Error('OCR 资源检查失败 ' + file)
    fs.copyFileSync(source, path.join(ocr, file))
  }
  const [folder] = await packager({
    extraResource: [native, license, ocr, buildLookup(platform, arch, stage)],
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
    execFileSync('codesign', [
      '--force',
      '--deep',
      '--sign',
      '-',
      path.join(folder, 'MouseWing.app'),
    ])
  }
  console.log(folder)
} finally {
  fs.rmSync(stage, { recursive: true, force: true })
}
