import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import api from '../src/access.cjs'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-lookup-'))
const win = process.platform === 'win32'
const file = path.join(dir, win ? 'test.exe' : 'test')
try {
  const zig = win || !!process.env.ZIG
  execFileSync(
    zig ? process.env.ZIG || 'zig' : 'cc',
    [...(zig ? ['cc'] : []), '-O2', 'tests/native-fixture.c', '-o', file],
    { stdio: 'inherit' },
  )
  const finder = api.controlFinder(
    (query, signal) => api.scan(file, query, signal),
    (point) => point,
  )
  const bounds = { x: 0, y: 0, width: 1024, height: 768 }
  const find = (text) => finder.find(api.namedAction(text), bounds)
  process.env.MOUSEWING_API_KEY = randomUUID()
  const cold = performance.now()
  assert.equal(await api.scan(file, null, new AbortController().signal), 'READY')
  console.log('Native fixture warm-up (ms)', (performance.now() - cold).toFixed(2))
  assert.equal((await find('点击搜索按钮')).label, '搜索')
  assert.equal((await find('点击 Save 按钮')).reason, '存在多个同名控件')
  assert.equal((await find('点击设置')).reason, '未找到可见控件')
  const field = api.fieldIntent('在搜索框输入「test」')
  const focusTimes = []
  for (let i = 0; i < 22; i++) {
    const start = performance.now()
    const match = await finder.find(field.query, bounds, field.literal)
    const verified = await finder.take(match.id)
    assert.equal(await verified.focusedText(new AbortController().signal), field.literal)
    if (i >= 2) focusTimes.push(performance.now() - start)
  }
  focusTimes.sort((a, b) => a - b)
  console.log(
    '20 synthetic field lookups, rechecks and focus checks, ms p50',
    focusTimes[9].toFixed(2),
    'p95',
    focusTimes[18].toFixed(2),
  )
  const times = []
  for (let i = 0; i < 42; i++) {
    const start = performance.now()
    const result = await find('点击搜索框')
    assert.equal(result.label, 'Search')
    const approved = await finder.take(result.id)
    assert.deepEqual(approved.command, { kind: 'click', x: 175, y: 98 })
    if (i >= 2) times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log(
    '40 synthetic native lookups + rechecks (no desktop or input), ms p50',
    times[19].toFixed(2),
    'p95',
    times[37].toFixed(2),
  )
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
