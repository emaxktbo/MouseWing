const test = require('node:test')
const assert = require('node:assert/strict')
const { intent } = require('../src/intent.cjs')
const { parseLocal, perform } = require('../src/control.cjs')
const { fieldIntent, controlFinder } = require('../src/access.cjs')
const screen = { width: 800, height: 450, x: 0, y: 0 }
const platforms = ['darwin', 'win32', 'linux']
test('platform-specific local shortcuts and exact bilingual navigation', () => {
  for (const platform of platforms) {
    const mac = platform === 'darwin'
    const chord = (s) => intent(s, screen, platform)
    const mod = mac ? 'cmd' : 'ctrl'
    assert.equal(chord('请帮我切换到第三个标签页'), '/key ' + mod + '+3')
    assert.equal(chord('switch to tab 4'), '/key ' + mod + '+4')
    assert.equal(chord('请切到下一个标签页！'), '/key ctrl+tab')
    assert.equal(chord('上一个标签页'), '/key ctrl+shift+tab')
    assert.equal(chord('选中地址栏'), '/key ' + mod + '+l')
    assert.equal(chord('回到顶部'), mac ? '/key cmd+up' : '/key ctrl+home')
    assert.equal(chord('滚动到底部'), mac ? '/key cmd+down' : '/key ctrl+end')
    assert.equal(chord('光标移到行尾'), mac ? '/key cmd+right' : '/key end')
    assert.equal(chord('选中下一个单词'), mac ? '/key alt+shift+right' : '/key ctrl+shift+right')
    assert.equal(chord('重做'), mac ? '/key cmd+shift+z' : '/key ctrl+y')
    assert.equal(chord('按左方向键'), '/key left')
    assert.equal(chord('上一个输入框'), '/key shift+tab')
    assert.deepEqual(chord('全选并复制'), ['/key ' + mod + '+a', '/key ' + mod + '+c'])
    assert.deepEqual(chord('复制当前网址'), ['/key ' + mod + '+l', '/key ' + mod + '+c'])
    assert.deepEqual(
      chord('选中当前行'),
      mac ? ['/key cmd+left', '/key cmd+shift+right'] : ['/key home', '/key shift+end'],
    )
    assert.deepEqual(chord('连续按三次Tab'), Array(3).fill('/key tab'))
    assert.deepEqual(chord('按两次下方向键'), Array(2).fill('/key down'))
    assert.deepEqual(chord('press tab 3 times'), Array(3).fill('/key tab'))
    for (const text of [
      '切换应用',
      '选中当前行',
      '复制当前网址',
      '按十次制表键',
      'press left 2 times',
      '下一个控件',
      '选到行尾',
      '浏览器后退',
      '重新打开关闭的标签页',
    ])
      assert.ok(parseLocal(chord(text), platform))
  }
})
test('do not split arbitrary action chains or repeat destructive keys', () => {
  for (const text of [
    '不要切换窗口',
    '怎么全选并复制',
    '全选并复制再粘贴',
    '复制当前网址并发送',
    '切换到第九个标签页',
    'go to top and click',
    '按三次回车',
    '按两次删除键',
    '鼠标向右移动一点',
    '点击选区中心的图标',
    '点击 20%,40% 然后删除',
  ])
    assert.equal(intent(text, screen), null, text)
  for (const text of ['按0次Tab', '按11次Tab', 'press down 20 times'])
    assert.throws(() => intent(text, screen), /导航键/)
  assert.throws(() => parseLocal(['/key tab', '/type hi']))
})
test('percent endpoints, manual crop and relative cursor are display-relative and bounded', () => {
  const point = (s, p = { x: 400, y: 225 }, r = null) =>
    intent(s, screen, 'linux', null, () => p, r)
  assert.equal(point('请把鼠标向右移动 50 像素'), '/move 450 225')
  assert.equal(point('move the mouse up 10 pixels'), '/move 400 215')
  assert.equal(point('鼠标往左移20px'), '/move 380 225')
  assert.equal(point('单击 25%，50%'), '/click 200 225')
  assert.equal(point('move to 100% 100%'), '/move 799 449')
  assert.equal(
    point('右击选区中心', null, { x: 100, y: 42, width: 121, height: 71 }),
    '/right 160 77',
  )
  for (const text of ['点击选区中心', '点击 101%,20%', '鼠标向左移401像素', '鼠标往下移225像素'])
    assert.throws(() => point(text))
  assert.throws(() => point('鼠标向右移动 2 像素', { x: -2, y: 9 }))
})
test('key sequences release modifiers, preserve order and check stop before every chord', async () => {
  const events = []
  const driver = {
    keyDown: (k) => events.push('+' + k),
    keyPress: (k) => events.push(k),
    keyUp: (k) => events.push('-' + k),
  }
  const command = parseLocal(intent('全选并复制', screen, 'linux'), 'linux')
  await perform(driver, command)
  assert.deepEqual(events, ['+control', 'a', '-control', '+control', 'c', '-control'])
  events.length = 0
  await assert.rejects(
    perform(driver, command, null, () => events.length < 3),
    /已停止/,
  )
  assert.deepEqual(events, ['+control', 'a', '-control'])
})
test('named field matching keeps quoted input separate, rejects sensitive fields and ambiguous chains', () => {
  for (const text of [
    '请在搜索框里输入「Hello」',
    '点击搜索框，然后输入“Hello”',
    'click the search box and type "Hello"',
    'type "Hello" into the search box',
    '在「标题」输入框中输入「Hello」',
  ]) {
    assert.equal(intent(text, screen), null)
    const { query, literal } = fieldIntent(text)
    assert.equal(literal, 'Hello')
    assert.equal(query.role, 2)
    assert.equal(query.kind, 'click')
    assert.ok(!JSON.stringify(query).includes('Hello'))
  }
  for (const text of [
    '在密码输入框输入「a」',
    '点击保存按钮并输入「test」',
    '在验证码输入框输入「1」',
    '在标题输入框输入「' + 'x'.repeat(65) + '」',
  ])
    assert.throws(() => fieldIntent(text))
  for (const text of [
    '点击搜索框并输入「Hello」再回车',
    '请不要在搜索框输入「x」',
    '点击搜索框并输入hello',
  ])
    assert.equal(fieldIntent(text), null)
})
test('focus is verified after click, with a single use, deadline and cancellation', async () => {
  const { query, literal } = fieldIntent('在搜索框输入「Hello」')
  const line = 'OK 9000001 7 48 90 336 44 2 0'
  const verified = 'FOCUSED ' + line
  let focus = verified,
    time = 0
  const finder = controlFinder(
    async (q) => {
      assert.ok(!JSON.stringify(q).includes(literal))
      return q.focused ? focus : line
    },
    (p) => p,
    () => time,
  )
  async function prepare() {
    const proposal = await finder.find(query, screen, literal)
    assert.ok(proposal.fill)
    assert.ok(!JSON.stringify(proposal).includes(literal))
    return (await finder.take(proposal.id)).focusedText
  }
  const signal = new AbortController().signal
  const get = await prepare()
  assert.equal(await get(signal), literal)
  assert.equal(await get(signal), null)
  for (focus of [
    'MISS',
    'SKIP',
    'MANY',
    line,
    verified.replace('7 48', '8 48'),
    verified.replace('48', '49'),
  ])
    assert.equal(await (await prepare())(signal), null)
  focus = verified
  assert.equal(await (await prepare())(AbortSignal.abort()), null)
  const stale = await prepare()
  time = 12001
  assert.equal(await stale(signal), null)
})
