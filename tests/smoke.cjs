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
  await js("input.value='/note 准备 MouseWing 演示'; submit()")
  await click('[data-tab=sessions]')
  await click('.active [aria-label=重命名]')
  await js("$('.active input').value='项目笔记'")
  await click('[aria-label=保存]')
  await waitFor("current().name === '项目笔记'")
  await click('.row:not(.active) .session-ai')
  await click('[data-permission="2"]')
  await waitFor('data.sessions[1].ai.permission===2')
  await click('[data-thinking="high"]')
  await waitFor("data.sessions[1].ai.thinking==='high'")
  assert.ok(
    await js(
      "current().name==='项目笔记'&&current().ai.permission===1&&current().ai.thinking==='default'",
    ),
  )
  await capture('session-ai')
  await click('.head button')
  await capture('sessions')
  await click('.row:not(.active) .body')
  await waitFor("page === 'session' && current().entries[0].output === '1000'")
  assert.ok(await js("current().ai.thinking==='high'&&current().ai.permission===2"))
  await click('[data-tab=history]')
  await capture('history')
  await js("$('#filter').value='演示'; $('#filter').oninput()")
  assert.equal(await js("document.querySelectorAll('.list .row').length"), 1)
  await click('.list .body')
  await waitFor("input.value === '准备 MouseWing 演示' && current().name === '项目笔记'")
  await click('[data-tab=settings]')
  assert.ok(
    await js(
      "document.querySelectorAll('[data-permission]').length===4&&$('.permission-choice [aria-pressed=true]').textContent==='逐步确认'",
    ),
  )
  await capture('settings')
  await click('[data-permission="3"]')
  await waitFor(
    "current().ai.permission===3&&$('.permission-choice [aria-pressed=true]').textContent==='自动导航'",
  )
  assert.equal(fixture.frames.length, 0)
  assert.equal(fixture.events.length, 0)
  await click('.configure')
  assert.equal(await js("$('.provider-permission select').value"), '3')
  await js("$('.provider-permission select').value='2';$('.provider-permission select').onchange()")
  await waitFor('current().ai.permission===2')
  await js('settingsView()')
  assert.equal(await js("$('.permission-choice [aria-pressed=true]').textContent"), '自动浏览')
  await click('[data-permission="1"]')
  await waitFor('current().ai.permission===1')
  await click('.configure')
  await js(
    "$('#provider-url').value=" +
      JSON.stringify(fixture.endpoint) +
      ";$('#provider-model').value='Vision'",
  )
  await click('#provider-temporary')
  await capture('provider')
  const noKeyNetwork = { ...fixture.network }
  for (const selector of ['.probe', '.measure', '.fetch-models', '.primary-save']) {
    await click(selector)
    assert.ok(await js("!busy && $('.provider-status').textContent.includes('请填写 API Key')"))
  }
  assert.deepEqual(fixture.network, noKeyNetwork)
  await js(
    "$('#provider-key').value=crypto.randomUUID();$('#provider-model').value='Unauthorized';void 0",
  )
  await click('.probe')
  await waitFor("!busy && $('.provider-status').textContent.includes('401')")
  assert.ok(await js("$('#provider-key').type==='password'"))
  await js("$('#provider-model').value=''")
  await click('.fetch-models')
  await waitFor("!busy && !$('.model-options').hidden")
  await js("$('.model-options').value='Vision';$('.model-options').onchange()")
  assert.equal(await js("$('#provider-model').value"), 'Vision')
  await click('.probe')
  await waitFor("!busy && panel.textContent.includes('定位正确')")
  assert.equal(fixture.frames.length, 1)
  assert.equal(fixture.frames.pop().goal, '点击绿色矩形的中心')
  assert.equal(fixture.events.length, 0)
  assert.equal(await js('data.provider.vision.hasKey'), undefined)
  assert.ok(await js("$('#provider-preheat').checked"))
  await js("$('#provider-thinking').value='auto';$('#provider-thinking').onchange()")
  assert.equal(await js('current().ai.thinking'), 'auto')
  const beforeSave = { ...fixture.network }
  await click('.primary-save')
  await waitFor("!busy && data.provider.vision.hasKey && $('#provider-key').value===''")
  assert.equal(await js('data.provider.vision.source'), 'session')
  assert.ok(await js("!('key' in data.provider.vision)"))
  await sleep(150)
  assert.equal(fixture.network.connections, beforeSave.connections + 1)
  assert.equal(fixture.network.requests, beforeSave.requests)
  await click('.measure')
  await waitFor("!busy && $('.provider-status').textContent.includes('移动与读回')")
  assert.equal(fixture.network.connections, beforeSave.connections + 1)
  assert.ok(await js("$('.provider-status').textContent.includes('预热')"))
  assert.equal(fixture.events.length, 1)
  assert.equal(fixture.events.pop()[0], 'move')
  assert.equal(fixture.frames.at(-1).effort, 'low')
  assert.equal(fixture.frames.pop().model, 'Vision')
  console.log(
    'Settings probe (local service + fake driver)',
    await js("$('.provider-status').textContent"),
  )
  await capture('measure')
  fixture.driver.mouseMove(8, 8)
  fixture.events.pop()
  await js("$('#provider-model').value='Slow'")
  await click('.measure')
  await waitFor('busy')
  await sleep(100)
  await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))")
  await waitFor("!busy && $('.provider-status').textContent.includes('取消')")
  assert.equal(fixture.events.length, 0)
  await js("$('#provider-url').value='https://example.invalid/v1'")
  await click('.probe')
  await waitFor("!busy && $('.provider-status').textContent.includes('地址已更换')")
  assert.ok(
    await js(
      "!$('#chat-url')&&$('#provider-thinking').value==='auto'&&$('#provider-protocol').value==='chat'",
    ),
  )
  assert.ok(await js("(async()=>!!(await wing.call('provider:clear',{role:'chat'})).error)()"))
  await js('providerView()')
  await click('.fetch-models')
  await waitFor("!busy && !$('.model-options').hidden")
  await capture('models')
  await click('.edit-model')
  assert.ok(await js("!$('#provider-model').hidden && $('#provider-model').value==='Vision'"))
  for (const [mode, effort] of [
    ['high', 'high'],
    ['auto', 'low'],
  ]) {
    await js('sessionsView()')
    await click('.row:not(.active) .body')
    await waitFor("page==='session' && current().ai.thinking==='" + mode + "'")
    await js('providerView()')
    assert.equal(await js("$('#provider-thinking').value"), mode)
    await click('.probe')
    await waitFor("!busy && panel.textContent.includes('定位正确')")
    assert.equal(fixture.frames.pop().effort, effort)
  }
  await js('settingsView()')
  await click('[data-theme=dark]')
  await waitFor("document.documentElement.classList.contains('dark')")
  await click('[data-theme=light]')
  await waitFor("!document.documentElement.classList.contains('dark')")
  await click('[data-theme=dark]')
  await waitFor("document.documentElement.classList.contains('dark')")
  await click('[aria-label=保存历史记录]')
  await waitFor('!data.settings.record')
  await js("input.value='/ask smoke';submit()")
  assert.ok(await js("$('.answer').textContent.includes('已移除')"))
  await js("input.value='/note private'; submit()")
  assert.equal(await js('current().entries.length'), 1)
  await click('[data-tab=sessions]')
  await click('.active [aria-label=删除会话]')
  await click('.danger')
  await waitFor('data.sessions.length === 1')
  assert.ok(await js("current().ai.thinking==='high'&&current().ai.permission===2"))
  await js('providerView()')
  assert.ok(
    await js(
      "$('#provider-thinking').value==='high'&&$('.provider-permission select').value==='2'&&$('#provider-model').value==='Vision'",
    ),
  )
  await click('.probe')
  await waitFor("!busy && panel.textContent.includes('定位正确')")
  assert.equal(fixture.frames.pop().effort, 'high')
  await js('display()')
  await waitFor('window.innerHeight === 84')
  await capture('dark')

  await js("update('setting',{key:'record',value:true})")
  assert.ok(await js('data.settings.record'))
  assert.ok(await js("(async()=>!!(await wing.call('run','/do 点击搜索框')).error)()"))
  await fixture.ready
  assert.equal(fixture.controls.warmed, 1)
  assert.equal(fixture.controls.calls, 0)
  await js("saveSessionOption(data.active,'permission',3)")
  await js("input.value='查看蓝色图标然后核对结果';submit()")
  await waitFor(
    "page==='desktop'&&live.ai&&live.status&&!document.querySelector('.head select').disabled",
  )
  assert.ok(!JSON.stringify(await js('data.sessions')).includes('蓝色图标'))
  await js("document.querySelector('.head .soft').click()", true)
  await waitFor("live.streaming&&!$('.task-permission').hidden")
  assert.ok(await js("$('.task-permission').disabled&&$('.task-permission').value==='0'"))
  await click('.head button:not(.soft)')
  await waitFor("live.enabled&&!$('.task-permission').hidden&&$('.task-permission').value==='3'")
  assert.equal(await js("$('.decision .soft').textContent"), '授权并开始')
  assert.equal(fixture.frames.length, 0)
  assert.equal(fixture.events.length, 0)
  await js('display()')
  await js("saveSessionOption(data.active,'permission',1)")
  const networkBefore = { ...fixture.network }
  await js("input.value='/do 点击搜索框';submit()")
  await waitFor("page==='desktop' && input.value==='点击搜索框'")
  await waitFor('live && live.status && !document.querySelector(".head select").disabled')
  await capture('local')
  await click('.local-examples button:first-child')
  assert.equal(await js('input.value'), '下一个标签页')
  assert.equal(fixture.events.length, 0)
  await js("input.value='点击搜索框'")
  await js("desktopSubmit('/click 42 54')")
  assert.equal(fixture.events.length, 0)
  const enable = '.head button:not(.soft)'
  await click(enable)
  await waitFor('live.enabled')
  await js('submit()')
  assert.ok(
    await js(
      "!live.streaming && !$('.control-map').hidden && $('.decision .soft').textContent==='确认单击'",
    ),
  )
  await capture('controls')
  assert.equal(fixture.events.length, 0)
  await click('.decision .soft')
  await waitFor('!live.sending')
  assert.ok(await js("lastTiming.includes('复核')&&!lastTiming.includes('模型')"))
  assert.equal(fixture.controls.calls, 2)
  assert.deepEqual(fixture.events.splice(0), [
    ['move', 216, 112],
    ['mouseClick', 'left'],
  ])
  await js("input.value='点击搜索框'; submit()")
  fixture.controls.answer = 'OK 9000001 7 56 90 336 44 2 0'
  await click('.decision .soft')
  await waitFor("!live.sending&&live.status.textContent.includes('变化')")
  assert.equal(fixture.events.length, 0)
  assert.equal(fixture.frames.length, 0)
  const localSamples = await js(`(async()=>{
    const samples=[]
    for(let i=0;i<55;i++){
      const start=performance.now()
      for(let j=0;j<10;j++)await desktopSubmit(j%2?'鼠标向左移动 1 像素':'鼠标向右移动 1 像素')
      if(i>=5)samples.push((performance.now()-start)/10)
    }
    return samples.sort((a,b)=>a-b)
  })()`)
  assert.equal(fixture.events.length, 550)
  assert.deepEqual(fixture.events.at(-2), ['move', 217, 112])
  assert.deepEqual(fixture.events.at(-1), ['move', 216, 112])
  assert.ok(await js("lastTiming.includes('本机解析')"))
  console.log(
    '50 batches of 10 warm relative moves through UI and simulated input, mean ms/move p50',
    localSamples[24],
    'p95',
    localSamples[47],
  )
  fixture.events.length = 0
  fixture.controls.answer = 'MANY'
  await js("input.value='在搜索框输入「MouseWing」';submit()")
  assert.ok(await js("$('.decision').hidden&&live.status.textContent.includes('未发送文字')"))
  fixture.controls.answer = 'OK 9000001 7 48 90 336 44 2 0'
  await js('submit()')
  assert.equal(await js("$('.decision .soft').textContent"), '确认点击并输入')
  assert.equal(fixture.events.length, 0)
  await capture('fill')
  await click('.decision .soft')
  await waitFor("!live.sending&&!live.enabled&&live.status.textContent.includes('填框已停止')")
  assert.deepEqual(fixture.events.splice(0), [
    ['move', 216, 112],
    ['mouseClick', 'left'],
  ])
  await click(enable)
  await waitFor('live.enabled')
  fixture.controls.focused = 'FOCUSED ' + fixture.controls.answer
  await js('submit()')
  await click('.decision .soft')
  await waitFor('!live')
  assert.deepEqual(fixture.events.splice(0), [
    ['move', 216, 112],
    ['mouseClick', 'left'],
    ['typeText', 'MouseWing'],
  ])
  await waitFor("lastTiming.includes('焦点') && !lastTiming.includes('模型')")
  await js("desktopView('全选并复制')")
  await click(enable)
  await waitFor('live.enabled')
  await js('submit()')
  await waitFor('!live')
  const mod = process.platform === 'darwin' ? 'meta' : 'control'
  assert.deepEqual(
    fixture.events.splice(0),
    ['a', 'c'].flatMap((k) => [
      ['keyDown', mod],
      ['keyPress', process.platform === 'win32' ? k.toUpperCase() : k],
      ['keyUp', mod],
    ]),
  )
  assert.equal(fixture.controls.warmed, 1)
  assert.deepEqual(fixture.network, networkBefore)
  assert.equal(fixture.frames.length, 0)
  assert.ok(!JSON.stringify(await js('data.sessions')).includes('在搜索框输入'))
  console.log(
    'Local move, select/copy and verified field input: zero model requests and zero new connections',
  )
  await js("desktopView('点击搜索框')")
  await click(enable)
  await waitFor('live.enabled')
  await click(enable)
  await waitFor('!live.enabled')
  const beforePreview = { ...fixture.network }
  await js("document.querySelector('.head .soft').click()", true)
  await waitFor("live && document.querySelector('video').videoWidth > 0")
  await waitFor("document.querySelector('.desktop-metrics').textContent.includes('FPS')")
  await sleep(1400)
  await click('.extract')
  await waitFor("!$('.ocr-text').hidden || live.status.classList.contains('danger')")
  assert.ok(
    await js(
      "!live.enabled && $('.ocr-text').value.includes('MouseWing') && $('.ocr-text').value.includes('搜索')",
    ),
  )
  assert.deepEqual(fixture.network, beforePreview)
  await capture('extract')
  await click('.decision button:not(.soft)')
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
      await desktopSubmit('鼠标移到 10，20')
      if(i>=5)t.push(performance.now()-start)
    }
    return t.sort((a,b)=>a-b)
  })()`)
  assert.equal(fixture.events.filter((e) => e[0] === 'move').length, 56)
  console.log(
    'Local natural language to mock driver IPC ms p50',
    roundtrips[24],
    'p95',
    roundtrips[47],
  )
  await js("desktopSubmit('/scroll -3 123 134')")
  assert.deepEqual(fixture.events.at(-1), ['scrollVertical', -3])
  assert.equal(fixture.frames.length, 0)
  await js('submit()')
  assert.ok(await js("$('.source-tag').textContent==='系统控件' && !$('.aim').hidden"))
  await capture('controls-live')
  await click('.decision button:not(.soft)')
  const drag = async (x1, y1, x2, y2) =>
    js(`(()=>{
    const viewport=$('.desktop-viewport'), rect=$('video').getBoundingClientRect()
    for(const [type,x,y] of [['pointerdown',${x1},${y1}],['pointermove',${x2},${y2}],['pointerup',${x2},${y2}]]){
      viewport.dispatchEvent(new PointerEvent(type,{pointerId:3,clientX:rect.left+x*rect.width/800,clientY:rect.top+y*rect.height/450}))
    }
  })()`)
  const noRemote = { ...fixture.network }
  const beforeOcr = fixture.events.length
  fixture.controls.answer = 'MISS'
  await js('submit()')
  assert.ok(await js("$('.decision span').textContent.startsWith('本机 OCR')"))
  assert.equal(fixture.events.length, beforeOcr)
  await capture('ocr')
  const original = await fixture.source.webContents.executeJavaScript(
    "document.querySelector('div').textContent",
  )
  await fixture.source.webContents.executeJavaScript(
    "document.querySelector('div').textContent='Moved'",
  )
  await sleep(250)
  await click('.decision .soft')
  await waitFor("live.status.textContent.includes('变化')")
  assert.equal(fixture.events.length, beforeOcr)
  await fixture.source.webContents.executeJavaScript(
    "document.querySelector('div').textContent=" + JSON.stringify(original),
  )
  await sleep(250)
  await js('submit()')
  await click('.decision .soft')
  await waitFor("!live.sending && lastTiming.includes('OCR')")
  assert.deepEqual(fixture.events.at(-1), ['mouseClick', 'left'])
  const [, ocrX, ocrY] = fixture.events.at(-2)
  assert.ok(ocrX >= 64 && ocrX <= 130 && ocrY >= 90 && ocrY < 135)
  assert.equal(fixture.events.length, beforeOcr + 2)
  assert.ok(!(await js("lastTiming.includes('模型')")))
  await js("input.value='点击搜索框'")
  const bench = async (name, cached) => {
    const times = await js(`(async()=>{
      const times=[]
      for(let i=0;i<21;i++){
        const start=performance.now()
        await submit()
        if(!$('.decision span').textContent.startsWith('本机 OCR'))throw Error('no local match')
        if(i>0&&live.status.textContent.includes('缓存命中')!==${cached})throw Error('unexpected OCR cache state')
        if(i>0)times.push(performance.now()-start)
        $('.decision button:not(.soft)').click()
      }
      return times.sort((a,b)=>a-b)
    })()`)
    console.log(
      'Local OCR, submit to suggestion, 20 samples',
      name,
      'ms p50',
      times[9].toFixed(2),
      'p95',
      times[18].toFixed(2),
    )
  }
  // The moving rectangle changes pixels outside the last approved label.
  // Measure only non-identical frames so exact-cache hits can't inflate speed.
  const measured = await js(`(async()=>{
    const times=[]
    let hits=0
    for(let i=0;i<45&&times.length<20;i++){
      await new Promise(resolve=>$('video').requestVideoFrameCallback(resolve))
      const start=performance.now()
      await submit()
      const duration=performance.now()-start
      if(!$('.decision span').textContent.startsWith('本机 OCR')) throw Error('prediction lost target')
      if(!live.status.textContent.includes('缓存命中')){
        times.push(duration)
        if($('.prediction-box'))hits++
      }
      $('.decision button:not(.soft)').click()
      if($('.prediction-box'))throw Error('prediction outline not cleared')
    }
    return {times:times.sort((a,b)=>a-b),hits}
  })()`)
  const predicted = measured.times
  assert.equal(predicted.length, 20)
  assert.ok(measured.hits > 0)
  console.log('Region predictions for 20 changed frames', measured.hits)
  console.log(
    'Local OCR, submit to suggestion, 20 changed frames with prediction enabled ms p50',
    predicted[9].toFixed(2),
    'p95',
    predicted[18].toFixed(2),
  )
  await sleep(140)
  await js('submit()')
  assert.ok(
    await js("$('.prediction-box')!==null && $('.decision span').textContent.includes('预测')"),
  )
  await capture('prediction')
  await click('.decision button:not(.soft)')
  const scene = async (code) => {
    await fixture.source.webContents.executeJavaScript(code)
    await sleep(200)
    await js('submit()')
  }
  await scene(
    "document.querySelector('div').style.left='410px';document.querySelector('div').style.top='330px'",
  )
  assert.ok(
    await js(
      "$('.decision span').textContent.startsWith('本机 OCR') && parseFloat($('.aim').style.left)>51 && parseFloat($('.aim').style.top)>70",
    ),
  )
  await click('.decision button:not(.soft)')
  await scene(`(()=>{
    const field=document.querySelector('div')
    const other=field.cloneNode(true)
    other.id='duplicate'
    other.style.left='48px';other.style.top='90px'
    document.body.append(other)
  })()`)
  assert.ok(await js("live.status.textContent.includes('同名') && $('.decision').hidden"))
  assert.equal(fixture.events.length, beforeOcr + 2)
  await scene(
    "document.querySelector('#duplicate').remove();document.querySelector('div').style.left='48px';document.querySelector('div').style.top='90px'",
  )
  assert.ok(
    await js("!$('.prediction-box') && $('.decision span').textContent.startsWith('本机 OCR')"),
  )
  await click('.decision button:not(.soft)')
  await click('[aria-label="智能区域预测"]')
  assert.ok(await js('!live.scope.read().predict'))
  await click('.vision-band input')
  await bench('full', false)
  await drag(370, 150, 50, 80)
  await bench('crop', false)
  await click('.vision-band input')
  await bench('crop cached', true)
  assert.equal(fixture.events.length, beforeOcr + 2)
  assert.deepEqual(fixture.network, noRemote)
  await click('.scope-toggle')
  await click('.scope-toggle')
  await js("input.value='点击不存在的按钮';submit()")
  assert.ok(await js("$('.decision .soft').textContent==='发送一帧和指令'"))
  assert.equal(fixture.frames.length, 0)
  await click('.decision button:not(.soft)')
  await js("input.value='点击搜索框'")
  await click('[aria-label="本机 OCR"]')
  fixture.controls.answer = 'MANY'
  const count = fixture.events.length
  await js('submit()')
  await waitFor("!$('.decision').hidden")
  assert.equal(fixture.frames.length, 0)
  await click('.decision .soft')
  await waitFor("$('.decision .soft').textContent==='确认单击'")
  assert.equal(fixture.events.length, count)
  assert.equal(fixture.frames.length, 1)
  assert.equal(fixture.frames[0].goal, '点击搜索框')
  assert.equal(fixture.frames[0].effort, 'high')
  assert.ok(fixture.frames[0].width > 0 && fixture.frames[0].width <= 1280)
  console.log('Synthetic frame + local mock VLM:', await js('live.status.textContent'))
  await waitFor("$('.target-zoom')?.naturalWidth===264")
  await capture('decision')
  await click('.decision .soft')
  await waitFor("!live.sending && $('.decision span').textContent.includes('第 2 步')")
  assert.deepEqual(fixture.events.slice(-2), [
    ['move', 124, 112],
    ['mouseClick', 'left'],
  ])
  assert.equal(fixture.frames.length, 1)
  assert.ok(await js("lastTiming.includes('等待确认') && lastTiming.includes('模型')"))
  console.log('Visual approval through mock input', await js('lastTiming'))
  await click('.decision .soft')
  await waitFor("live.status.textContent.includes('已完成')")
  assert.deepEqual(fixture.frames[1].executed, ['/click 124 112'])
  // The synthetic animation sits below this stationary search field.
  const decide = () => js("$('.decision .soft').onclick({detail:1})")
  const cancelDecision = () => click('.decision button:not(.soft)')
  await js("input.value='点击右上角的菜单'; submit()")
  assert.deepEqual(await js('live.scope.read().region'), { x: 400, y: 0, width: 400, height: 225 })
  assert.equal(await js("$('.decision .soft').textContent"), '发送选区和指令')
  await click('.scope-toggle')
  assert.equal(await js('live.scope.read().region'), null)
  await cancelDecision()
  await js("input.value='点击搜索框';submit()")
  await drag(370, 150, 50, 80)
  const area = await js('live.scope.read().region')
  assert.ok(Math.abs(area.x - 50) <= 3 && Math.abs(area.y - 80) <= 3)
  assert.equal(fixture.frames.length, 2)
  await decide()
  await waitFor("$('.decision .soft').textContent==='确认单击'")
  const shot = fixture.frames[2]
  assert.deepEqual(shot.crop, [area.x, area.y, area.width, area.height])
  assert.ok(shot.width < fixture.frames[0].width && shot.height < fixture.frames[0].height)
  assert.ok(shot.bytes < fixture.frames[0].bytes)
  console.log(
    'Full vs crop (JPEG bytes)',
    fixture.frames[0].bytes,
    shot.bytes,
    shot.width,
    shot.height,
  )
  await capture('crop')
  await cancelDecision()
  await js('submit()')
  await decide()
  assert.ok(await js("live.status.textContent.includes('缓存命中')"))
  assert.equal(fixture.frames.length, 3)
  assert.equal(fixture.events.length, count + 2)
  await capture('cached')
  await click('.decision .soft')
  await waitFor('!live.sending')
  assert.deepEqual(fixture.events.slice(-2), [
    ['move', area.x + Math.floor(area.width * 0.155), area.y + Math.floor(area.height * 0.25)],
    ['mouseClick', 'left'],
  ])
  assert.ok(await js("lastTiming.includes('缓存')"))
  await cancelDecision()
  const timing = await js(`(async()=>{
    const times=[]
    const encode=OffscreenCanvas.prototype.convertToBlob
    let encodes=0
    OffscreenCanvas.prototype.convertToBlob=function(...args){encodes++;return encode.apply(this,args)}
    try{
    for(let i=0;i<20;i++){
      await submit()
      const start=performance.now()
      await $('.decision .soft').onclick({detail:1})
      times.push(performance.now()-start)
      if(!live.status.textContent.includes('缓存命中'))throw Error('expected cache hit')
      $('.decision button:not(.soft)').click()
    }
    }finally{OffscreenCanvas.prototype.convertToBlob=encode}
    if(encodes)throw Error('cache hit unexpectedly encoded a JPEG')
    return times.sort((a,b)=>a-b)
  })()`)
  console.log('Warm cropped decision, 20 local cache hits, ms p50', timing[9], 'p95', timing[18])
  assert.equal(fixture.frames.length, 3)
  await click('.vision-band input')
  await js('submit()')
  await decide()
  assert.equal(fixture.frames.length, 4)
  await cancelDecision()
  await click('.vision-band input')
  await js('submit()')
  await decide()
  assert.equal(fixture.frames.length, 5)
  await fixture.source.webContents.executeJavaScript("document.querySelector('div').remove()")
  await sleep(250)
  await click('.decision .soft')
  await waitFor("live.status.textContent.includes('变化')")
  assert.equal(fixture.events.length, count + 4)
  await js('submit()')
  await decide()
  assert.equal(fixture.frames.length, 6)
  await cancelDecision()
  await click('.scope-toggle')
  await js("$('.vision-band select').value='fast';$('.vision-band select').onchange();submit()")
  await decide()
  assert.ok(fixture.frames.at(-1).width <= 720)
  await cancelDecision()
  assert.ok(!JSON.stringify(await js('data.sessions')).includes('点击搜索框'))
  const base = fixture.events.length,
    seen = fixture.frames.length
  const prepareTask = () => js("input.value='查看蓝色图标然后核对结果';submit()")
  const grant = async (level) =>
    js("$('.task-permission').value='" + level + "';$('.task-permission').onchange()")
  await prepareTask()
  assert.equal(await js("$('.task-permission').value"), '1')
  await grant(0)
  await decide()
  assert.ok(await js("$('.decision .soft').hidden&&live.status.textContent.includes('仅建议')"))
  assert.equal(fixture.events.length, base)
  await cancelDecision()
  await prepareTask()
  await grant(2)
  await decide()
  assert.equal(await js("$('.decision .soft').textContent"), '确认单击')
  assert.equal(fixture.events.length, base)
  await cancelDecision()
  await prepareTask()
  await grant(3)
  await capture('permissions')
  await decide()
  await waitFor("live.status.textContent.includes('目标已完成')")
  assert.equal(fixture.frames.length, seen + 4)
  assert.equal(fixture.events.length, base + 2)
  assert.deepEqual(fixture.events.at(-1), ['mouseClick', 'left'])
  assert.equal(fixture.frames.at(-1).executed.length, 1)
  console.log('Automatic task, local fixture:', await js('lastTiming'))
  await prepareTask()
  assert.equal(await js("$('.task-permission').value"), '1')
  await grant(3)
  await decide()
  await cancelDecision()
  await sleep(320)
  assert.equal(fixture.frames.length, seen + 5)
  await js(
    "window.fixtureTrack=document.querySelector('video').srcObject.getVideoTracks()[0];desktopSubmit('输入「Hello」')",
  )
  await waitFor("!live && window.fixtureTrack.readyState==='ended'")
  assert.deepEqual(fixture.events.at(-1), ['typeText', 'Hello'])
  assert.ok(!JSON.stringify(await js('data.sessions')).includes('Hello'))
  assert.ok(await js("(async()=>!!(await wing.call('desktop:input','/click 100 200')).error)()"))
  assert.ok(!JSON.stringify(await js("wing.call('state')")).includes('点击搜索框'))
  await js("update('setting',{key:'record',value:false})")
  await js('providerView()')
  await click('.provider-options .danger')
  await click('.provider-options .danger')
  await waitFor("page==='provider'&&!data.provider.vision.url")
  fixture.controls.answer = 'OK 9000001 7 48 90 336 44 2 0'
  const before = fixture.frames.length
  await js("desktopView('点击搜索框')")
  await click(enable)
  await waitFor('live.enabled')
  await js('submit()')
  await waitFor("!live.streaming && !$('.control-map').hidden")
  await click('.decision .soft')
  await waitFor('!live.sending')
  assert.deepEqual(fixture.events.at(-1), ['mouseClick', 'left'])
  assert.equal(fixture.frames.length, before)
  await js('display()')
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
