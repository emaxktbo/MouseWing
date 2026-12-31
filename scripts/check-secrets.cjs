// Never print matched contents, subprocess stderr or environment variables.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const git = (...args) =>
  execFileSync('git', args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  })

const sensitivePath =
  /(^|\/)(?:secrets\/|\.env(?:\..*)?$|\.(?:npmrc|netrc|pypirc)$|id_(?:rsa|ed25519|ecdsa)$|(?:credentials|secrets)\.[^/]+$|service-account[^/]*\.json$|(?:sessions|model-provider)\.json(?:\.tmp)?$)|\.(?:pem|key|p12|pfx|jks|keystore|mobileprovision)$/i
const patterns = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{12,}|npm_[a-zA-Z0-9]{20,})/,
  /\bBearer[ \t]+[a-z0-9._~+\/-]{12,}/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:[^\s/@]+@/i,
  /[?&](?:access_token|api[_-]?key|token|password|secret)=[^&#\s"'`]+/i,
  /(?:^|[^\w])(?:[\w-]+[_-])?(?:api[_-]?key|access[_-]?key|token|secret|client[_-]?secret|private[_-]?key|password|passwd|auth[_-]?token)["']?\s*[:=]\s*["'`][^"'\s`$]+["'`]/i,
  /^\s*(?:export\s+)?(?:[\w-]+[_-])?(?:api[_-]?key|token|secret|password|passwd|access[_-]?key)\s*[:=]\s*[^\s"'$#`]+/i,
]
function inspect(name, contents) {
  if (sensitivePath.test(name) && name !== '.env.example') return '敏感文件'
  const text = contents.toString('utf8')
  const key = process.env.MOUSEWING_API_KEY
  if (key && key.length >= 8 && text.includes(key)) return '包含运行时密钥'
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (name === '.env.example' && !/^(?:\s*|#.*|[A-Z_][A-Z_0-9]*=)$/.test(line))
      return '配置示例必须留空，行 ' + (i + 1)
    if (patterns.some((pattern) => pattern.test(line))) return '疑似凭据，行 ' + (i + 1)
  }
  return null
}

function scan(mode, argument) {
  const seen = new Set()
  let count = 0
  function check(name, contents) {
    const issue = inspect(name, contents)
    if (issue) {
      console.error('MouseWing 拦截了更新', JSON.stringify(name), issue)
      process.exitCode = 1
    }
    count++
  }
  function snapshot(raw) {
    for (const entry of raw.toString().split('\0').filter(Boolean)) {
      if (seen.has(entry)) continue
      seen.add(entry)
      const tab = entry.indexOf('\t')
      const [type, oid] = entry.slice(0, tab).split(' ')
      if (type === '160000') continue
      check(entry.slice(tab + 1), git('cat-file', 'blob', oid))
    }
  }
  function commits(tip, base) {
    const args = ['rev-list', tip]
    if (base && !/^0+$/.test(base)) {
      try {
        git('cat-file', '-e', base)
        args.push('^' + base)
      } catch {
        /* Scan all reachable commits. */
      }
    }
    for (const sha of git(...args)
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)) {
      check('commit ' + sha.slice(0, 10), git('show', '-s', '--format=%B', sha))
      snapshot(git('ls-tree', '-rz', '--format=%(objectmode) %(objectname)%x09%(path)', sha))
    }
  }
  if (mode === '--staged') snapshot(git('ls-files', '--stage', '-z'))
  else if (mode === '--message') check('commit message', fs.readFileSync(argument))
  else if (mode === '--history') commits('HEAD')
  else if (mode === '--push') {
    for (const line of fs.readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
      const [, tip, , base] = line.split(' ')
      if (!/^[a-f0-9]{40,64}$/.test(tip) || !/^[a-f0-9]{40,64}$/.test(base)) throw Error()
      if (!/^0+$/.test(tip)) commits(tip, base)
    }
  } else if (mode === undefined) {
    const files = fs.existsSync(path.join(root, '.git'))
      ? git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
          .toString()
          .split('\0')
          .filter(Boolean)
      : fs
          .readdirSync(root, { recursive: true })
          .map((f) => f.replaceAll('\\', '/'))
          .filter((f) => !/^(?:node_modules|dist|coverage|\.git)\//.test(f))
    for (const file of files) {
      const full = path.join(root, file)
      if (!fs.existsSync(full)) continue
      const stat = fs.lstatSync(full)
      if (stat.isFile()) check(file, fs.readFileSync(full))
      else if (stat.isSymbolicLink()) check(file, fs.readlinkSync(full))
    }
  } else throw Error()
  if (!process.exitCode) console.log('MouseWing 密钥检查通过，共检查', count, '项')
}

if (require.main === module) {
  try {
    scan(process.argv[2], process.argv[3])
  } catch {
    console.error('MouseWing 无法完成密钥检查，已中止。请检查 Git、文件权限和 Node.js。')
    process.exitCode = 1
  }
}
module.exports = { inspect }
