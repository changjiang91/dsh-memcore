/**
 * 外部记忆汇入：把还在 md 文件里的记忆收进 memory.db，做成增量同步。
 *
 * 数据源（存在才读，全在本机，不联网）：
 *   <DSH_HOME>/memories/**\/*.md        soul-md / 旧 plugin-memory 的记忆页
 *   ~/.memory/**\/*.md                 .memory 页面库（user / projects / log）
 *   <DSH_HOME>/whale-diary*.md         鲸的两本日记
 *
 * 去重靠 facts / diary 表上的 hash 唯一约束，重复调用不会长出第二份。
 * 供两处使用：插件启动时跑一次、面板/接口手动触发；scripts/import.mjs 只是它的命令行壳。
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { homedir } from 'node:os'
import { readSoulCards } from './persona-card.js'

const HOME = homedir()
const DSH = process.env.DSH_HOME || join(HOME, '.dsh')

/** 列表项才算一条事实；太短的、纯链接的跳过。 */
function parseNotes(text) {
  const items = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('- ')) continue
    const body = t.slice(2).trim()
    if (body.length < 8) continue
    if (body.startsWith('http')) continue
    items.push(body)
  }
  return items
}

/** 日记按 `## YYYY-MM-DD` 分节，正文去掉标题行。 */
function parseDiary(text) {
  const out = []
  for (const part of text.split(/\n(?=##\s)/)) {
    const m = part.match(/^##\s*\[?(\d{4}-\d{2}-\d{2})\]?/)
    if (!m) continue
    const body = part.replace(/^##[^\n]*\n/, '').trim()
    if (body.length < 10) continue
    out.push({ day: m[1], text: body.slice(0, 1500) })
  }
  return out
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.md')) out.push(p)
  }
  return out
}

/**
 * 汇入一次。write=false 时只统计不写库（给 --dry-run 用）。
 * 不覆盖已有的人格里子：只在库里没有该 key 时才补，避免把蒸馏好的自述冲掉。
 */
export function ingestExternal(store, { write = true } = {}) {
  const report = { files: 0, facts: 0, factsDup: 0, diary: 0, diaryDup: 0, persona: 0, personaCards: 0, errors: [] }

  const sources = [
    { dir: join(DSH, 'memories'), tag: 'sync:soul-md', kind: 'fact' },
    { dir: join(HOME, '.memory'), tag: 'sync:dot-memory', kind: 'fact' },
  ]

  for (const src of sources) {
    for (const file of walk(src.dir)) {
      report.files += 1
      let text
      try {
        text = readFileSync(file, 'utf8')
      } catch (error) {
        report.errors.push(`${basename(file)}: ${error?.message ?? error}`)
        continue
      }
      const rel = file.replace(src.dir, '').replace(/\\/g, '/')
      for (const item of parseNotes(text)) {
        if (!write) {
          report.facts += 1
          continue
        }
        const res = store.addFact({
          text: item,
          kind: src.kind,
          tags: `${src.tag},${basename(file, '.md')}`,
          subject: rel.split('/').filter(Boolean)[0] || '',
          source: `sync:${rel}`,
          importance: 0.55,
        })
        if (res.ok) report.facts += 1
        else if (res.dup) report.factsDup += 1
      }
    }
  }

  for (const { file, key } of [
    { file: join(HOME, '.memory', 'SOUL.md'), key: 'self' },
    { file: join(HOME, '.memory', 'user', 'profile.md'), key: 'owner' },
  ]) {
    if (!existsSync(file)) continue
    let text = ''
    try {
      text = readFileSync(file, 'utf8').trim()
    } catch (error) {
      report.errors.push(`${basename(file)}: ${error?.message ?? error}`)
      continue
    }
    if (!text) continue
    if (store.getPersona(key)) continue
    if (write) {
      store.setPersona(key, text.slice(0, 1500))
      report.persona += 1
    }
  }

  for (const name of ['whale-diary.md', 'whale-diary-private.md']) {
    const file = join(DSH, name)
    if (!existsSync(file)) continue
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch (error) {
      report.errors.push(`${name}: ${error?.message ?? error}`)
      continue
    }
    for (const d of parseDiary(text)) {
      if (!write) {
        report.diary += 1
        continue
      }
      const res = store.addDiary({ text: d.text, day: d.day, tags: `sync:${basename(name, '.md')}` })
      if (res.ok) report.diary += 1
      else if (res.dup) report.diaryDup += 1
    }
  }

  // soul-md 的人设卡（写在 patch 里，不是独立文件）：只入库供查看/导出，不改值就不重写
  for (const card of readSoulCards()) {
    const key = `soul:${card.name}`
    if (store.getPersona(key) === card.text) continue
    if (!write) {
      report.personaCards += 1
      continue
    }
    store.setPersona(key, card.text)
    report.personaCards += 1
  }

  return report
}

export { parseNotes, parseDiary, walk }
