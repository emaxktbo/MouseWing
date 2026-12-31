const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { inspect } = require('../scripts/check-secrets.cjs')

test('deny credential files and literal secrets, allow an empty template', () => {
  for (const f of ['assets/.env.local','test/identity.pem','keys/credentials.json','id_ed25519','x.pfx','src/.npmrc','sessions.json']) {
    assert.ok(inspect(f,''))
  }
  assert.equal(inspect('.env.example','MOUSEWING_API_KEY=\n'),null)
  assert.ok(inspect('.env.example','MODEL=unexpected'))
  const fake = randomBytes(20).toString('hex')
  for (const prefix of ['sk-', 'ghp_', 'Bearer ', 'MOUSEWING_API_KEY=', 'https://example.org/?token=']) {
    assert.ok(inspect('test.txt', prefix + fake))
  }
  assert.ok(inspect('config.json', JSON.stringify({apiKey:fake})))
  assert.ok(inspect('data.txt', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')))
  assert.equal(inspect('src/main.cjs','const apiKey = process.env.MOUSEWING_API_KEY'), null)
})

test('check the staged blob, redact output and catch secrets removed in later commits', t => {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'wing-check-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  fs.mkdirSync(path.join(cwd,'scripts'))
  const script=path.join(cwd,'scripts/check-secrets.cjs')
  fs.copyFileSync(require.resolve('../scripts/check-secrets.cjs'),script)
  const env = {...process.env}
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  function run(command,args,input='') {
    return spawnSync(command,args,{cwd,encoding:'utf8',input,env})
  }
  function git(...args) {
    const p=run('git',args)
    assert.equal(p.status,0,p.stderr)
    return p.stdout.trim()
  }
  git('init','-q')
  git('config','user.name','MouseWing Tests')
  git('config','user.email','tests@example.invalid')
  git('config','commit.gpgsign','false')
  git('config','core.hooksPath',path.join(cwd,'empty-hooks'))
  const fake = 'sk-' + randomBytes(18).toString('hex')
  const file=path.join(cwd,'example.txt')
  fs.writeFileSync(file,fake)
  git('add','example.txt')
  fs.writeFileSync(file,'clean')
  const staged=run(process.execPath,[script,'--staged'])
  assert.equal(staged.status,1)
  assert.match(staged.stderr,/example.txt/)
  assert.ok(!(staged.stdout+staged.stderr).includes(fake))
  git('commit','-qm','Synthetic test fixture')
  git('add','example.txt')
  assert.equal(run(process.execPath,[script,'--staged']).status,0)
  git('commit','-qm','Clean fixture')
  const line = 'refs/heads/main '+git('rev-parse','HEAD')+' refs/heads/main '+'0'.repeat(40)+'\n'
  const push=run(process.execPath,[script,'--push'],line)
  assert.equal(push.status,1)
  assert.match(push.stderr,/example.txt/)
  assert.ok(!push.stderr.includes(fake))
})
