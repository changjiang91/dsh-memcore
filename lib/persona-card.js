/**
 * 读取 soul-md 的人设卡：卡片不在独立文件里，而是写在 profile 的 cordis.patch.yml
 * （soul-md 条目的 `cards: <名字>: |- <多行文本>`）。这里做一个只认这种字面块的极简解析，
 * 不引 YAML 依赖，也不碰别的条目。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const PATCH = join(process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh'), 'profiles', 'desktop', 'cordis.patch.yml')

const indentOf = (line) => line.match(/^\s*/)[0].length

/** 把一个缩进块按最小非空缩进去掉前缀，去掉首尾空行。 */
function dedent(lines) {
  const nonEmpty = lines.filter((l) => l.trim())
  if (!nonEmpty.length) return ''
  const min = Math.min(...nonEmpty.map(indentOf))
  const out = lines.map((l) => (l.trim() ? l.slice(Math.min(min, indentOf(l))).trimEnd() : ''))
  while (out.length && !out[0]) out.shift()
  while (out.length && !out[out.length - 1]) out.pop()
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

/** 返回 [{ name, text }]；文件不存在或没有能解析的卡就返回 []。 */
export function readSoulCards(file = PATCH) {
  if (!existsSync(file)) return []
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => /^-\s*id:\s*soul-md\b/.test(l))
  if (start < 0) return []
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^-\s*id:/.test(lines[i])) {
      end = i
      break
    }
  }
  const block = lines.slice(start, end)
  const cardsAt = block.findIndex((l) => /^\s*cards:\s*$/.test(l))
  if (cardsAt < 0) return []
  const cardsIndent = indentOf(block[cardsAt])

  const cards = []
  for (let i = cardsAt + 1; i < block.length; i++) {
    const line = block[i]
    if (!line.trim()) continue
    if (indentOf(line) <= cardsIndent) break
    const m = line.match(/\s*([^:]+?):\s*\|(?:[-+]?)\s*/)
    if (!m) continue
    const name = m[1].trim()
    const keyIndent = indentOf(line)
    const body = []
    for (let j = i + 1; j < block.length; j++) {
      const l = block[j]
      if (l.trim() && indentOf(l) <= keyIndent) break
      body.push(l)
    }
    const content = dedent(body)
    if (name && content) cards.push({ name, text: content })
    i += body.length
  }
  return cards
}
