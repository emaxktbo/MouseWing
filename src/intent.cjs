// Complete phrases only. Repeated input is limited to navigation keys.
// A list here is a fixed set of chords, never a user-supplied macro.
const keyboard = new Map()
function bind(phrases, common, mac = common) {
  for (const phrase of phrases.split('|')) keyboard.set(phrase, [common, mac])
}
bind('全选|全部选中|选中全部|select all', 'mod+a')
bind('复制|复制选中内容|复制所选内容|copy|copy selection', 'mod+c')
bind('剪切|剪切选中内容|cut', 'mod+x')
bind('粘贴|粘贴剪贴板内容|paste', 'mod+v')
bind('保存|保存文件|保存当前文件|save|save file', 'mod+s')
bind('撤销|撤销上一步|undo', 'mod+z')
bind('重做|恢复上一步|redo', 'ctrl+y', 'cmd+shift+z')
bind('查找|页内查找|打开查找框|在页面中查找|find|find in page', 'mod+f')
bind('全选并复制|全选后复制|全选然后复制|全选再复制|select all and copy', ['mod+a', 'mod+c'])
bind('新建标签页|打开新标签页|新建标签|new tab|open a new tab', 'mod+t')
bind('刷新|刷新页面|重新加载页面|refresh|reload|reload page', 'mod+r')
bind(
  '切换到下一个标签页|切到下一个标签页|下一个标签页|下个标签页|next tab|switch to next tab',
  'ctrl+tab',
)
bind(
  '切换到上一个标签页|切到上一个标签页|上一个标签页|上个标签页|previous tab|switch to previous tab',
  'ctrl+shift+tab',
)
bind('选中地址栏|聚焦地址栏|定位到地址栏|focus address bar|select address bar', 'mod+l')
bind('复制当前网址|复制当前页面链接|copy current url', ['mod+l', 'mod+c'])
bind('恢复关闭的标签页|重新打开关闭的标签页|reopen closed tab', 'mod+shift+t')
bind('浏览器后退|网页后退|browser back', 'alt+left', 'cmd+left')
bind('浏览器前进|网页前进|browser forward', 'alt+right', 'cmd+right')
bind(
  '滚到顶部|滚动到顶部|回到顶部|返回顶部|跳到页首|移到文档开头|scroll to top|go to top',
  'ctrl+home',
  'cmd+up',
)
bind(
  '滚到底部|滚动到底部|跳到页尾|移到文档末尾|scroll to bottom|go to bottom',
  'ctrl+end',
  'cmd+down',
)
bind('向上翻页|向上翻一页|上翻一页|page up', 'pageup')
bind('向下翻页|向下翻一页|下翻一页|page down', 'pagedown')
bind('移到行首|光标移到行首|跳到行首|go to start of line', 'home', 'cmd+left')
bind('移到行尾|光标移到行尾|跳到行尾|go to end of line', 'end', 'cmd+right')
bind('选到行首|选中到行首|select to start of line', 'shift+home', 'cmd+shift+left')
bind('选到行尾|选中到行尾|select to end of line', 'shift+end', 'cmd+shift+right')
bind(
  '选中当前行|选择当前行|选中整行|select current line',
  ['home', 'shift+end'],
  ['cmd+left', 'cmd+shift+right'],
)
bind('移到上一个单词|上一个单词|previous word', 'ctrl+left', 'alt+left')
bind('移到下一个单词|下一个单词|next word', 'ctrl+right', 'alt+right')
bind('选中下一个单词|select next word', 'ctrl+shift+right', 'alt+shift+right')
bind('选中上一个单词|select previous word', 'ctrl+shift+left', 'alt+shift+left')
bind('下一个输入框|切换到下一个输入框|下一个控件|next field', 'tab')
bind('上一个输入框|切换到上一个输入框|上一个控件|previous field', 'shift+tab')
bind('切换应用|切换窗口|switch apps', 'alt+tab', 'cmd+tab')

function countOf(value) {
  if (/^\d+$/.test(value)) return Number(value)
  return '零一二三四五六七八九十'.indexOf(value.replace('两', '二'))
}
function shortcut(text, platform) {
  const mac = platform === 'darwin'
  const asKey = (k) => '/key ' + k.replace(/^mod\+/, mac ? 'cmd+' : 'ctrl+')
  const found = keyboard.get(text)?.[mac ? 1 : 0]
  if (found) return Array.isArray(found) ? found.map(asKey) : asKey(found)
  const tab = text.match(
    /^(?:切换到|切到|跳到|选择|选中)?第\s*([1-8一二两三四五六七八])\s*个?标签页$|^(?:switch to )?tab ([1-8])$/,
  )
  if (tab) return asKey('mod+' + countOf(tab[1] || tab[2]))
  const repeat = text.match(
    /^(?:连续)?按(?:下)?\s*(\d{1,3}|[一二两三四五六七八九十])次\s*(tab|制表键|[上下左右](?:方向)?键?|上翻页|下翻页)$|^press (tab|left|right|up|down|pageup|pagedown) (\d{1,3}) times?$/,
  )
  if (repeat) {
    const n = countOf(repeat[1] || repeat[4])
    if (n < 1 || n > 10) throw Error('一次最多按 10 次导航键')
    const name = (repeat[2] || repeat[3]).replace(/(?:方向)?键$/, '')
    return Array(n).fill(asKey(keyNames.get(name) || name))
  }
  return null
}

function pointerOffset(text, bounds, cursor) {
  const match = text.match(
    /^(?:将)?鼠标(?:向|往)(左|右|上|下)(?:移(?:动)?)?\s*(\d{1,5})\s*(?:像素|px)$|^move (?:the )?mouse (left|right|up|down) (\d{1,5}) (?:pixels?|px)$/,
  )
  if (!match) return null
  const dir = match[1] || match[3],
    amount = Number(match[2] || match[4])
  const p = cursor?.()
  if (!p || !amount || p.x < 0 || p.y < 0 || p.x >= bounds.width || p.y >= bounds.height)
    throw Error('请确认鼠标在所选屏幕内，并指定正数像素')
  const x = p.x + (/右|right/.test(dir) ? amount : /左|left/.test(dir) ? -amount : 0)
  const y = p.y + (/下|down/.test(dir) ? amount : /上|up/.test(dir) ? -amount : 0)
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) throw Error('目标超出所选屏幕')
  return '/move ' + x + ' ' + y
}
const keyNames = new Map(
  Object.entries({
    制表: 'tab',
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
function intent(
  raw,
  bounds,
  platform = process.platform,
  overlay = null,
  cursor = null,
  region = null,
) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 600 || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('请输入 1 到 600 个字符的单行指令')
  if (raw.startsWith('/')) return raw
  const phrase = raw.trim().replace(/^(?:please\s+|请\s*|帮我\s*|把\s*)+/i, '')
  const literal = phrase.match(
    /^(?:输入(?:文字|文本)?|type)\s*(?:「([^」]+)」|“([^”]+)”|"([^"]+)"|『([^』]+)』)$/i,
  )
  if (literal) return '/type ' + (literal[1] ?? literal[2] ?? literal[3] ?? literal[4])
  const plain = phrase.match(/^(?:输入|type)\s+([^\s「『“"].*)$/i)
  if (/^type\s+.+\s+into\s+/i.test(phrase)) return null
  if (plain) return '/type ' + plain[1]
  const text = phrase
    .toLowerCase()
    .replace(/[。！!]$/, '')
    .replace(/\s+/g, ' ')
  const local = shortcut(text, platform) || pointerOffset(text, bounds, cursor)
  if (local) return local
  const key = text.match(/^(?:按下?|press )\s*([a-z0-9+ ]+|[\u4e00-\u9fa5]+)$/)
  if (key) {
    const name = text === '按下键' ? '下' : key[1].replace(/\s*\+\s*/g, '+')
    const alias = keyNames.get(name) || keyNames.get(name.replace(/(?:方向)?键$/, ''))
    if (alias) return '/key ' + alias
    if (/^[a-z0-9+]+$/.test(name)) return '/key ' + name
  }
  const scroll = text.match(
    /^(?:(?:向|往)?(上|下)(?:滚动?|滑动?)|scroll (up|down))\s*(\d{1,3}|[一二两三四五六七八九十])?\s*(?:格|行|lines?)?$/,
  )
  if (scroll) {
    const count = scroll[3]?.replace('两', '二') || '3'
    const n = countOf(count)
    if (n < 1 || n > 20) throw Error('每次滚动 1 到 20 格')
    // Avoid scrolling the MouseWing panel when it covers the centre.
    if (typeof overlay === 'function') overlay = overlay()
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
    /^(?:将)?(?:鼠标|光标)?\s*(移动到|移到|移动至|单击|点击|点一下|右键点击|右击|右键|move(?: mouse)? to |right click |click )\s*(?:坐标|位置)?\s*(.+)$/,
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
  if (/^(?:选区(?:中心|中间|中央)|(?:the )?cent(?:er|re) of (?:the )?selection)$/.test(dest)) {
    if (!region) throw Error('请先在预览中拖动框选')
    return (
      '/' +
      kind +
      ' ' +
      (region.x + Math.floor(region.width / 2)) +
      ' ' +
      (region.y + Math.floor(region.height / 2))
    )
  }
  const percent = dest.match(/^(?:屏幕)?(\d{1,3})[%％](?:\s*[,，、]\s*| +)(\d{1,3})[%％]$/)
  if (percent) {
    const axis = (part, size) => {
      if (+part > 100) throw Error('百分比应在 0 到 100 之间')
      return Math.min(size - 1, Math.floor((size * Number(part)) / 100))
    }
    return '/' + kind + ' ' + axis(percent[1], bounds.width) + ' ' + axis(percent[2], bounds.height)
  }
  const xy = dest.match(/^[（(]?\s*(\d{1,5})(?:\s*[,，、]\s*| +)(\d{1,5})\s*[）)]?$/)
  return xy ? '/' + kind + ' ' + xy[1] + ' ' + xy[2] : null
}
module.exports = { intent, typingLiteral }
