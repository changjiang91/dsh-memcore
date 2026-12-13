/**
 * 文本规范化、哈希、关键词切分。
 * 全部纯函数，任何插件里都能安全调用。
 */
import { createHash } from 'node:crypto'

/** 去掉多余空白、统一全角空格，方便去重。 */
export function normalize(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u3000]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 内容哈希：同一条事实重复写入时靠它去重。 */
export function hashOf(text) {
  return createHash('sha1').update(normalize(text)).digest('hex')
}

const STOP = new Set([
  '什么', '这个', '那个', '我们', '你们', '他们', '自己', '现在', '可以', '还是',
  '就是', '因为', '所以', '但是', '如果', '然后', '已经', '一个', '没有', '不是',
  '怎么', '为什么', '这样', '那样', '时候', '今天', '明天', '昨天', '知道',
])

/**
 * 切词：中文取 2~3 字片段，英文/数字取长度 >= 2 的单词。
 * 不做真正分词，够召回用即可。
 */
export function tokenize(query) {
  const text = normalize(query).toLowerCase()
  const tokens = new Set()
  for (const word of text.match(/[a-z0-9][a-z0-9_\-.]{1,}/g) ?? []) {
    if (word.length >= 2 && !STOP.has(word)) tokens.add(word)
  }
  for (const run of text.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const bigram = run.slice(i, i + 2)
      if (!STOP.has(bigram)) tokens.add(bigram)
    }
    for (let i = 0; i + 3 <= run.length; i += 1) {
      const tri = run.slice(i, i + 3)
      if (!STOP.has(tri)) tokens.add(tri)
    }
  }
  return [...tokens].slice(0, 80)
}

/** 按字符数截断，超出补省略号。 */
export function clip(text, max) {
  const s = String(text ?? '')
  if (!Number.isFinite(max) || max <= 0) return ''
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 本地日期 YYYY-MM-DD。 */
export function dayOf(ts = Date.now()) {
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
