const folders = new Map([
  ['下载', 'downloads'],
  ['downloads', 'downloads'],
  ['桌面', 'desktop'],
  ['desktop', 'desktop'],
  ['文档', 'documents'],
  ['documents', 'documents'],
  ['主目录', 'home'],
  ['home', 'home'],
])

function local(input, now = new Date()) {
  const text = input.trim().toLowerCase()
  if (['帮助', '/help', 'help', '?'].includes(text)) {
    return {
      text: '试试「打开下载」「时间」「日期」「125 * 8」。/do 全选 或 /do 点击搜索框 打开屏幕与控制，/ask 向已配置的模型提问。',
    }
  }
  if (['时间', '现在几点', 'time'].includes(text))
    return { text: now.toLocaleTimeString('zh-CN', { hour12: false }) }
  if (['日期', '今天几号', 'date'].includes(text))
    return { text: now.toLocaleDateString('zh-CN', { dateStyle: 'full' }) }
  const open = text.match(/^(?:open\s+|打开\s*)(.+)$/u)
  if (open && folders.has(open[1]))
    return { folder: folders.get(open[1]), text: '已打开 ' + open[1] }
  const calc = text.match(/^=?\s*(-?\d+(?:\.\d+)?)\s*([+\-*/×÷])\s*(-?\d+(?:\.\d+)?)$/u)
  if (!calc) return null
  const [, a, op, b] = calc
  const x = Number(a),
    y = Number(b)
  const result = { '+': x + y, '-': x - y, '*': x * y, '×': x * y, '/': x / y, '÷': x / y }[op]
  if (![x, y, result].every(Number.isFinite)) throw Error('请检查数字范围和除数')
  return { text: String(Number(result.toPrecision(14))) }
}
module.exports = { local }
