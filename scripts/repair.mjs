/**
 * 迁移后的修补：
 *  1) 按来源文件重排 importance（规则/人格类调高，日常流水调低）
 *  2) 把 persona 原文清洗成可读段落（去掉 front matter、HTML 注释、多余空行）
 *
 * 用法：node scripts/repair.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { MemoryStore } from '../lib/db.js'

const HOME = homedir()
const DSH = process.env.DSH_HOME || join(HOME, '.dsh')
const store = new MemoryStore(join(DSH, 'memory-core'))

function importanceOf(source = '') {
  const s = source.toLowerCase()
  if (s.includes('rules') || s.includes('soul') || s.includes('profile') || s.includes('memory.md')) return 0.9
  if (s.includes('projects/') || s.includes('projects\\')) return 0.65
  if (s.includes('daily') || s.includes('log') || s.includes('history')) return 0.5
  return 0.6
}

/** 清洗 markdown：去 front matter、HTML 注释、代码块围栏，压缩空行 */
function cleanMd(text) {
  let t = String(text || '').replace(/\r\n/g, '\n')
  t = t.replace(/^---\n[\s\S]*?\n---\n?/, '')
  t = t.replace(/<!--[\s\S]*?-->/g, '')
  t = t.replace(/^```[\s\S]*?^```$/gm, '')
  t = t
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}

// —— 1. importance 重排 ——
const rows = store.db.prepare('SELECT id, source FROM facts').all()
const upd = store.db.prepare('UPDATE facts SET importance = ? WHERE id = ?')
let changed = 0
for (const r of rows) {
  const imp = importanceOf(r.source)
  upd.run(imp, r.id)
  changed += 1
}
store.db.prepare('UPDATE facts SET importance = 1.0 WHERE kind = ?').run('rule')

// —— 2. persona 清洗 ——
const personaFiles = [
  { file: join(HOME, '.memory', 'SOUL.md'), key: 'self' },
  { file: join(HOME, '.memory', 'user', 'profile.md'), key: 'owner' },
]
for (const p of personaFiles) {
  if (!existsSync(p.file)) continue
  const cleaned = cleanMd(readFileSync(p.file, 'utf8')).slice(0, 1200)
  if (cleaned) store.setPersona(p.key, cleaned)
}

const stats = store.stats()
const dist = store.db
  .prepare('SELECT importance, COUNT(*) n FROM facts GROUP BY importance ORDER BY importance DESC')
  .all()
console.log(JSON.stringify({ changed, stats, personaPreview: store.allPersona(4), dist }, null, 2))
store.close()
