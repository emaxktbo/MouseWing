import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import checks from './check-secrets.cjs'

const root = fileURLToPath(new URL('../', import.meta.url))
export function buildLookup(platform, arch, folder) {
  const name = { darwin: 'darwin.m', win32: 'windows.c', linux: 'linux.c' }[platform]
  const output = path.join(folder, 'mousewing-lookup' + (platform === 'win32' ? '.exe' : ''))
  const src = 'native/' + name
  for (const input of [src, 'native/lookup.h']) {
    const full = path.join(root, input)
    if (!fs.lstatSync(full).isFile() || checks.inspect(input, fs.readFileSync(full)))
      throw Error('控件查询源文件检查失败')
  }
  fs.mkdirSync(folder, { recursive: true })
  const flags = ['-O2', '-Wall', src, '-o', output]
  const options = { cwd: root, stdio: 'inherit' }
  if (platform === 'darwin') {
    execFileSync(
      'xcrun',
      [
        'clang',
        '-arch',
        arch === 'arm64' ? 'arm64' : 'x86_64',
        '-mmacosx-version-min=12.0',
        '-fobjc-arc',
        '-framework',
        'AppKit',
        '-framework',
        'ApplicationServices',
        ...flags,
      ],
      options,
    )
  } else if (
    platform === 'linux' &&
    process.platform === 'linux' &&
    arch === process.arch &&
    !process.env.ZIG
  ) {
    execFileSync('cc', [...flags, '-ldl'], options)
  } else {
    const target =
      (arch === 'arm64' ? 'aarch64' : 'x86_64') +
      (platform === 'win32' ? '-windows-gnu' : '-linux-gnu.2.28')
    const libs = platform === 'win32' ? ['-lole32', '-loleaut32', '-luser32'] : ['-ldl']
    execFileSync(
      process.env.ZIG || 'zig',
      ['cc', '-target', target, '-s', ...flags, ...libs],
      options,
    )
  }
  if (
    !fs.lstatSync(output).isFile() ||
    checks.inspect(path.basename(output), fs.readFileSync(output))
  )
    throw Error('控件查询程序检查失败')
  return output
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = path.join(root, 'dist', 'dev')
  try {
    buildLookup(process.platform, process.arch, folder)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    console.warn('未找到本机编译工具，控件查询不可用。请参考 README。')
  }
}
