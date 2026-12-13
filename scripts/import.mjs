/**
 * 一次性迁移：把散落在各处的旧记忆导进 dsh-memory-core 的 memory.db。
 *
 * 数据源（存在才读）：
 *   C:\Users\<user>\.dsh\memories\**\*.md      dsh-plugin-memory 的旧库
 *   C:\Users\<user>\.memory\**\*.md            .memory 页面库（index/user/projects/log）
 *   C:\Users\<user>\.dsh\whale-diary*.md       日记本
 *
 * 用法：
 *   node scripts/import.mjs            # 只统计，不写库
 *   node scripts/import.mjs --apply    # 真写
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { homedir } from 'node:os'
import { MemoryStore } from '../lib/db.js'

const APPLY = process.argv.includes('--apply')
const HOME = homedir()
const DSH = process.env.DSH_HOME || join(HOME, '.dsh')
const TARGET = join(DSH, 'memory-core')

const SOURCES = [
  { dir: join(DSH, 'memories'), tag: 'import:plugin-memory', kind: 'fact' },
  { dir: join(HOME, '.memory'), tag: 'import:dot-memory', kind: 'fact' },
]

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (name.endsWith('.md')) out.push(p)
  }
  return out
}

/** 从 md 里抓可迁移的条目：列表项 + 带日期的段落标题。 */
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

/** 日记：按 ## 日期 分节。 */
function parseDiary(text) {
  const out = []
  const parts = text.split(/\n(?=##\s)/)
  for (const part of parts) {
    const m = part.match(/^##\s*\[?(\d{4}-\d{2}-\d{2})\]?/)
    if (!m) continue
    const body = part
      .replace(/^##[^\n]*\n/, '')
      .trim()
    if (body.length < 10) continue
    out.push({ day: m[1], text: body.slice(0, 1500) })
  }
  return out
}

const store = new MemoryStore(TARGET)
const before = store.stats()
const report = { facts: 0, dup: 0, diary: 0, diaryDup: 0, persona: 0, files: 0 }

for (const src of SOURCES) {
  for (const file of walk(src.dir)) {
    report.files += 1
    const text = readFileSync(file, 'utf8')
    const rel = file.replace(src.dir, '').replace(/\\/g, '/')
    for (const item of parseNotes(text)) {
      if (!APPLY) {
        report.facts += 1
        continue
      }
      const res = store.addFact({
        text: item,
        kind: src.kind,
        tags: `${src.tag},${basename(file, '.md')}`,
        subject: rel.split('/').filter(Boolean)[0] || '',
        source: `import:${rel}`,
        importance: 0.55,
      })
      if (res.ok) report.facts += 1
      else if (res.dup) report.dup += 1
    }
  }
}

// 人格：SOUL.md / USER.md 直接当人格底色
const personality = [
  { file: join(HOME, '.memory', 'SOUL.md'), key: 'self' },
  { file: join(HOME, '.memory', 'user', 'profile.md'), key: 'owner' },
]
for (const p of personality) {
  if (!existsSync(p.file)) continue
  const text = readFileSync(p.file, 'utf8').trim()
  if (!text) continue
  if (APPLY) {
    store.setPersona(p.key, text.slice(0, 1500))
    report.persona += 1
  }
}

// 日记
for (const name of ['whale-diary.md', 'whale-diary-private.md']) {
  const file = join(DSH, name)
  if (!existsSync(file)) continue
  for (const d of parseDiary(readFileSync(file, 'utf8'))) {
    if (!APPLY) {
      report.diary += 1
      continue
    }
    const res = store.addDiary({ text: d.text, day: d.day, tags: `import:${basename(file, '.md')}` })
    if (res.ok) report.diary += 1
    else report.diaryDup += 1
  }
}

const after = store.stats()
console.log(
  JSON.stringify(
    {
      mode: APPLY ? 'apply' : 'dry-run',
      files: report.files,
      factsAdded: report.facts,
      factsDup: report.dup,
      diaryAdded: report.diary,
      diaryDup: report.diaryDup,
      persona: report.persona,
      before,
      after,
    },
    null,
    2,
  ),
)
store.close()
