// Run the real renderer and IPC in a hidden window with a fresh userData directory.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: sleep } = require('node:timers/promises')

module.exports = async (win) => {
  const js = (code) => win.webContents.executeJavaScript(code)
  const waitFor = async (condition) => {
    for (let i = 0; i < 120; i++) {
      if (await js(condition)) return
      await sleep(40)
    }
    throw Error('Timed out: ' + condition + ' — ' + (await js('document.body.innerText')))
  }
  const click = (selector) => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
  const capture = async (name) => {
    if (!process.env.MOUSEWING_PREVIEW) return
    await sleep(180)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(process.env.MOUSEWING_PREVIEW, name + '.png'), image.toPNG())
  }
  await waitFor('document.body.dataset.ready')
  assert.equal(await js('panel.hidden'), true)
  await capture('bar')
  await js("input.value='125 * 8'; submit()")
  assert.equal(await js("$('.answer').textContent"), '1000')
  await click('[data-tab=sessions]')
  await click('.soft')
  await waitFor('data.sessions.length === 2')
  await js("input.value='准备 MouseWing 演示'; submit()")
  await click('[data-tab=sessions]')
  await click('.active [aria-label=重命名]')
  await js("$('.active input').value='项目笔记'")
  await click('[aria-label=保存]')
  await waitFor("current().name === '项目笔记'")
  await capture('sessions')
  await click('.row:not(.active) .body')
  await waitFor("page === 'session' && current().entries[0].output === '1000'")
  await click('[data-tab=history]')
  await capture('history')
  await js("$('#filter').value='演示'; $('#filter').oninput()")
  assert.equal(await js("document.querySelectorAll('.list .row').length"), 1)
  await click('.list .body')
  await waitFor("input.value === '准备 MouseWing 演示' && current().name === '项目笔记'")
  await click('[data-tab=settings]')
  await capture('settings')
  await js("$('select').value='dark'; $('select').onchange()")
  await waitFor("document.documentElement.classList.contains('dark')")
  await click('[aria-label=保存历史记录]')
  await waitFor('!data.settings.record')
  await js("input.value='private'; submit()")
  assert.equal(await js('current().entries.length'), 1)
  await click('[data-tab=sessions]')
  await click('.active [aria-label=删除会话]')
  await click('.danger')
  await waitFor('data.sessions.length === 1')
  await js('display()')
  await waitFor('window.innerHeight === 84')
  await capture('dark')
  const latency = await js(`(async () => {
    const samples = []
    for (let i = 0; i < 55; i++) {
      input.value = '125 * 8'
      const start = performance.now()
      await submit()
      if ($('.answer').textContent !== '1000') throw Error('Unexpected result')
      if (i >= 5) samples.push(performance.now() - start)
    }
    return samples.sort((a,b) => a-b)
  })()`)
  console.log(
    'Warm local calculation, no history, submit to DOM (ms): p50',
    latency[24],
    'p95',
    latency[47],
  )
  console.log('MouseWing UI smoke passed on ' + process.platform)
}
