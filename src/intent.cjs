// Only complete, unambiguous requests take the local path. The actuator still
// parses the resulting command and enforces its own platform and bounds checks.
const shortcuts = new Map([
  ['全选', 'a'],
  ['select all', 'a'],
  ['复制', 'c'],
  ['copy', 'c'],
  ['剪切', 'x'],
  ['cut', 'x'],
  ['粘贴', 'v'],
  ['paste', 'v'],
  ['保存', 's'],
  ['save', 's'],
  ['撤销', 'z'],
  ['undo', 'z'],
  ['查找', 'f'],
  ['find', 'f'],
  ['新建标签页', 't'],
  ['new tab', 't'],
  ['刷新', 'r'],
  ['refresh', 'r'],
])
const keyNames = new Map(
  Object.entries({
    回车: 'enter',
    换行: 'enter',
    空格: 'space',
    退格: 'backspace',
    删除: 'delete',
    退出键: 'esc',
    上: 'up',
    下: 'down',
    左: 'left',
    右: 'right',
    上翻页: 'pageup',
    下翻页: 'pagedown',
  }),
)
function typingLiteral(text) {
  const match = text.match(
    /(?:输入(?:文字|文本)?|\btype)\s*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/i,
  )
  return match && (match[1] ?? match[2] ?? match[3] ?? match[4])
}
function intent(raw, bounds, platform = process.platform, overlay = null) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 600 || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('请输入 1 到 600 个字符的单行指令')
  if (raw.startsWith('/')) return raw
  const phrase = raw.trim().replace(/^(?:please\s+|请\s*|帮我\s*|把\s*)+/i, '')
  const literal = phrase.match(
    /^(?:输入(?:文字|文本)?|type)\s*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/i,
  )
  if (literal) return '/type ' + (literal[1] ?? literal[2] ?? literal[3] ?? literal[4])
  const plain = phrase.match(/^(?:输入|type)\s+([^「『“"].*)$/i)
  if (plain) return '/type ' + plain[1]
  const text = phrase
    .toLowerCase()
    .replace(/[。！!]$/, '')
    .replace(/\s+/g, ' ')
  if (shortcuts.has(text))
    return '/key ' + (platform === 'darwin' ? 'cmd' : 'ctrl') + '+' + shortcuts.get(text)
  const key = text.match(/^(?:按下?|press )\s*([a-z0-9+ ]+|[\u4e00-\u9fa5]+)$/)
  if (key) {
    const name = key[1].replace(/\s*\+\s*/g, '+')
    if (keyNames.has(name)) return '/key ' + keyNames.get(name)
    if (/^[a-z0-9+]+$/.test(name)) return '/key ' + name
  }
  const scroll = text.match(
    /^(?:(?:向|往)?(上|下)(?:滚动?|滑动?)|scroll (up|down))\s*(\d{1,3}|[一二两三四五六七八九十])?\s*(?:格|行|lines?)?$/,
  )
  if (scroll) {
    const count = scroll[3]?.replace('两', '二') || '3'
    const n = Number(count) || '零一二三四五六七八九十'.indexOf(count)
    if (n < 1 || n > 20) throw Error('每次滚动 1 到 20 格')
    // Avoid scrolling the MouseWing panel when it covers the centre.
    const x = Math.floor(bounds.width / 2)
    let y = Math.floor(bounds.height / 2)
    if (
      overlay &&
      x >= overlay.x &&
      x < overlay.x + overlay.width &&
      y >= overlay.y &&
      y < overlay.y + overlay.height
    ) {
      const bottom = overlay.y + overlay.height
      y = Math.floor(
        bounds.height - bottom > overlay.y ? (bottom + bounds.height) / 2 : overlay.y / 2,
      )
    }
    return '/scroll ' + (scroll[1] === '上' || scroll[2] === 'up' ? -n : n) + ' ' + x + ' ' + y
  }
  const pointer = text.match(
    /^(?:将)?(?:鼠标|光标)?\s*(移动到|移到|移动至|单击|点击|右键点击|右击|右键|move(?: mouse)? to |right click |click )\s*(?:坐标|位置)?\s*(.+)$/,
  )
  if (!pointer) return null
  const kind = /^(移|move)/.test(pointer[1])
    ? 'move'
    : /^(右|right)/.test(pointer[1])
      ? 'right'
      : 'click'
  const dest = pointer[2]
  if (/^(?:(?:屏幕)?(?:中心|中间|中央|正中间)|(?:the )?(?:screen )?cent(?:er|re))$/.test(dest))
    return '/' + kind + ' ' + Math.floor(bounds.width / 2) + ' ' + Math.floor(bounds.height / 2)
  const xy = dest.match(/^[（(]?\s*(\d{1,5})(?:\s*[,，、]\s*| +)(\d{1,5})\s*[）)]?$/)
  return xy ? '/' + kind + ' ' + xy[1] + ' ' + xy[2] : null
}
module.exports = { intent, typingLiteral }
