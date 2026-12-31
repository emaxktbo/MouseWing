// Run the real renderer and IPC in a hidden window with a fresh userData directory.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: sleep } = require('node:timers/promises')

module.exports = async (win, fixture) => {
  const js = (code, gesture = false) =>
    win.webContents.executeJavaScript(code, gesture).catch((cause) => {
      throw Error('Smoke failed at ' + code.slice(0, 100), { cause })
    })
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

  await fixture.ready
  await click('[data-tab=desktop]')
  await waitFor('live && live.status && !document.querySelector(".head select").disabled')
  await js("desktopSubmit('/click 42 54')")
  assert.equal(fixture.events.length, 0)
  await js("document.querySelector('.head .soft').click()", true)
  await waitFor("live && document.querySelector('video').videoWidth > 0")
  await waitFor("document.querySelector('.desktop-metrics').textContent.includes('FPS')")
  await sleep(1400)
  console.log(
    'Synthetic screen:',
    await js("document.querySelector('.desktop-metrics').textContent"),
  )
  await js(`(()=>{
    const v=document.querySelector('video').getBoundingClientRect()
    document.querySelector('.desktop-viewport').dispatchEvent(new MouseEvent('click',{clientX:v.left+v.width*.5,clientY:v.top+v.height*.5}))
  })()`)
  await js(
    "document.querySelector('.desktop-viewport').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))",
  )
  await click('.head button:not(.soft)')
  await waitFor('live.enabled')
  await sleep(250)
  await capture('desktop')
  await click('.desktop-tools button:nth-of-type(2)')
  await waitFor('!live.sending')
  assert.equal(fixture.events[1][0], 'mouseClick')
  assert.ok(Math.abs(fixture.events[0][1] - 400) <= 3)
  assert.ok(Math.abs(fixture.events[0][2] - 225) <= 3)
  const roundtrips = await js(`(async()=>{
    const t=[]
    for(let i=0;i<55;i++){
      const start=performance.now()
      await desktopSubmit('/move 10 20')
      if(i>=5)t.push(performance.now()-start)
    }
    return t.sort((a,b)=>a-b)
  })()`)
  assert.equal(fixture.events.filter((e) => e[0] === 'move').length, 56)
  console.log('Mock control IPC ms p50', roundtrips[24], 'p95', roundtrips[47])
  await js("desktopSubmit('/scroll -3 123 134')")
  assert.deepEqual(fixture.events.at(-1), ['scrollVertical', -3])
  await js(
    "window.fixtureTrack=document.querySelector('video').srcObject.getVideoTracks()[0];desktopSubmit('/type Hello')",
  )
  await waitFor("!live && window.fixtureTrack.readyState==='ended'")
  assert.deepEqual(fixture.events.at(-1), ['typeText', 'Hello'])
  assert.ok(!JSON.stringify(await js('data.sessions')).includes('Hello'))
  assert.ok(await js("(async()=>!!(await wing.call('desktop:input','/click 100 200')).error)()"))
  fixture.source.destroy()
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
