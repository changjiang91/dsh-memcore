/**
 * 存储层：一个 SQLite 文件装下全部记忆（事实 / 日记 / 人格）。
 * 依赖 Node 24 自带的 node:sqlite，不引入任何第三方包。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { normalize, hashOf, tokenize, dayOf, clip } from './text.js'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS facts (
  id         TEXT PRIMARY KEY,
  ts         INTEGER NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'fact',
  text       TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '',
  subject    TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'tool',
  importance REAL NOT NULL DEFAULT 0.5,
  hash       TEXT NOT NULL UNIQUE,
  used_at    INTEGER NOT NULL DEFAULT 0,
  used_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_facts_ts   ON facts(ts DESC);
CREATE INDEX IF NOT EXISTS idx_facts_kind ON facts(kind);

CREATE TABLE IF NOT EXISTS diary (
  id    TEXT PRIMARY KEY,
  ts    INTEGER NOT NULL,
  day   TEXT NOT NULL,
  text  TEXT NOT NULL,
  tags  TEXT NOT NULL DEFAULT '',
  hash  TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_diary_ts ON diary(ts DESC);

CREATE TABLE IF NOT EXISTS persona (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  ts    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- 聊天记录：从 QQ 协议端的消息库汇入，用来解决「说完就忘」
CREATE TABLE IF NOT EXISTS chat (
  id      TEXT PRIMARY KEY,
  ts      INTEGER NOT NULL,
  day     TEXT NOT NULL,
  kind    TEXT NOT NULL DEFAULT 'group',
  conv    TEXT NOT NULL DEFAULT '',
  conv_id TEXT NOT NULL DEFAULT '',
  who     TEXT NOT NULL DEFAULT '',
  self    INTEGER NOT NULL DEFAULT 0,
  text    TEXT NOT NULL,
  hash    TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_chat_ts   ON chat(ts DESC);
CREATE INDEX IF NOT EXISTS idx_chat_self ON chat(self);
CREATE INDEX IF NOT EXISTS idx_chat_day  ON chat(day);
`

export class MemoryStore {
  constructor(dir) {
    mkdirSync(dir, { recursive: true })
    this.dir = dir
    this.file = join(dir, 'memory.db')
    this.db = new DatabaseSync(this.file)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA synchronous = NORMAL;')
    this.db.exec(SCHEMA)
    this.stmt = {
      addFact: this.db.prepare(
        `INSERT OR IGNORE INTO facts (id, ts, kind, text, tags, subject, source, importance, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      touch: this.db.prepare(`UPDATE facts SET used_at = ?, used_count = used_count + 1 WHERE id = ?`),
      byId: this.db.prepare(`SELECT * FROM facts WHERE id = ?`),
      byHash: this.db.prepare(`SELECT * FROM facts WHERE hash = ?`),
      recent: this.db.prepare(`SELECT * FROM facts ORDER BY ts DESC LIMIT ?`),
      important: this.db.prepare(
        `SELECT * FROM facts WHERE importance >= ? ORDER BY importance DESC, ts DESC LIMIT ?`,
      ),
      allFacts: this.db.prepare(`SELECT * FROM facts ORDER BY ts DESC LIMIT ?`),
      del: this.db.prepare(`DELETE FROM facts WHERE id = ?`),
      countFacts: this.db.prepare(`SELECT COUNT(*) AS n FROM facts`),
      byTag: this.db.prepare(`SELECT * FROM facts WHERE tags LIKE ? ORDER BY ts DESC LIMIT ?`),
      addDiary: this.db.prepare(
        `INSERT OR IGNORE INTO diary (id, ts, day, text, tags, hash) VALUES (?, ?, ?, ?, ?, ?)`,
      ),
      recentDiary: this.db.prepare(`SELECT * FROM diary ORDER BY ts DESC LIMIT ?`),
      countDiary: this.db.prepare(`SELECT COUNT(*) AS n FROM diary`),
      setPersona: this.db.prepare(
        `INSERT INTO persona (key, value, ts) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, ts = excluded.ts`,
      ),
      getPersona: this.db.prepare(`SELECT * FROM persona WHERE key = ?`),
      deletePersona: this.db.prepare(`DELETE FROM persona WHERE key = ?`),
      allPersona: this.db.prepare(`SELECT * FROM persona ORDER BY ts DESC LIMIT ?`),
      setMeta: this.db.prepare(
        `INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      ),
      getMeta: this.db.prepare(`SELECT v FROM meta WHERE k = ?`),
      addChat: this.db.prepare(
        `INSERT OR IGNORE INTO chat (id, ts, day, kind, conv, conv_id, who, self, text, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      recentChat: this.db.prepare(`SELECT * FROM chat ORDER BY ts DESC LIMIT ?`),
      recentChatSince: this.db.prepare(`SELECT * FROM chat WHERE ts >= ? ORDER BY ts DESC LIMIT ?`),
      chatBySelf: this.db.prepare(`SELECT * FROM chat WHERE self = ? ORDER BY ts DESC LIMIT ?`),
      chatByDay: this.db.prepare(`SELECT * FROM chat WHERE day = ? ORDER BY ts ASC LIMIT ?`),
      chatLike: this.db.prepare(
        `SELECT * FROM chat WHERE text LIKE ? OR conv LIKE ? OR who LIKE ? ORDER BY ts DESC LIMIT ?`,
      ),
      countChat: this.db.prepare(`SELECT COUNT(*) AS n FROM chat`),
      countChatSelf: this.db.prepare(`SELECT COUNT(*) AS n FROM chat WHERE self = 1`),
      lastChatTs: this.db.prepare(`SELECT MAX(ts) AS t FROM chat`),
      trimChat: this.db.prepare(`DELETE FROM chat WHERE ts < ?`),
    }
  }

  close() {
    try {
      this.db.close()
    } catch {
      /* 已经关了 */
    }
  }

  /** 写一条事实。重复内容返回 dup=true，不覆盖旧记录。 */
  addFact({ text, kind = 'fact', tags = '', subject = '', source = 'tool', importance = 0.5, ts }) {
    const body = normalize(text)
    if (!body) return { ok: false, reason: '空内容' }
    const hash = hashOf(`${kind}|${body}`)
    const exists = this.stmt.byHash.get(hash)
    if (exists) return { ok: false, dup: true, id: exists.id }

    const id = randomUUID()
    const at = Number(ts) || Date.now()
    const imp = Math.max(0, Math.min(1, Number(importance) || 0.5))
    this.stmt.addFact.run(id, at, String(kind), body, String(tags), String(subject), String(source), imp, hash)
    return { ok: true, id, ts: at }
  }

  /** 按 id / 文本 / 标签删。返回删掉的条数。 */
  forget({ id, text, tag } = {}) {
    if (id) {
      const row = this.stmt.byId.get(String(id))
      if (!row) return 0
      this.stmt.del.run(row.id)
      return 1
    }
    if (text) {
      const hash = hashOf(String(text))
      let hit = null
      for (const row of this.stmt.allFacts.all(5000)) {
        if (row.hash === hash || row.text.includes(normalize(String(text)))) {
          hit = row
          break
        }
      }
      if (!hit) return 0
      this.stmt.del.run(hit.id)
      return 1
    }
    if (tag) {
      let n = 0
      for (const row of this.stmt.byTag.all(`%${tag}%`, 5000)) {
        this.stmt.del.run(row.id)
        n += 1
      }
      return n
    }
    return 0
  }

  /** 高重要事实，按重要度 + 时间排。 */
  important(limit = 8, min = 0.7) {
    return this.stmt.important.all(min, limit)
  }

  /** 最近的事实。 */
  recent(limit = 12, days = 0) {
    if (!days) return this.stmt.recent.all(limit)
    const since = Date.now() - days * 86400000
    return this.stmt.allFacts.all(5000).filter((r) => r.ts >= since).slice(0, limit)
  }

  /**
   * 关键词召回：先按时间取候选，再在 JS 里打分。
   * 分数 = 命中词权重 + 重要度 + 新鲜度。
   */
  recall(query, limit = 6) {
    const tokens = tokenize(query)
    if (!tokens.length) return []
    const candidates = this.stmt.allFacts.all(4000)
    const now = Date.now()
    const scored = []
    for (const row of candidates) {
      const hay = `${row.text} ${row.tags} ${row.subject}`.toLowerCase()
      let hit = 0
      for (const t of tokens) {
        if (hay.includes(t)) hit += t.length >= 3 ? 1.6 : 1
      }
      if (!hit) continue
      const ageDays = Math.max(0, (now - row.ts) / 86400000)
      const fresh = 1 / (1 + ageDays / 45)
      const score = hit * 1.2 + Number(row.importance) * 1.5 + fresh * 0.8
      scored.push({ row, score })
    }
    scored.sort((a, b) => b.score - a.score)
    const picked = scored.slice(0, limit)
    for (const { row } of picked) {
      try {
        this.stmt.touch.run(now, row.id)
      } catch {
        /* 统计失败不影响召回 */
      }
    }
    return picked.map((p) => p.row)
  }

  /** 写日记。同一天同一段内容去重；重复时返回 dup=true，不报成功。 */
  addDiary({ text, day = dayOf(), tags = '', ts = Date.now() }) {
    const body = normalize(text)
    if (!body) return { ok: false, reason: '空内容' }
    const hash = hashOf(`diary|${day}|${body}`)
    const id = randomUUID()
    const info = this.stmt.addDiary.run(id, ts, day, body, tags, hash)
    if (!info.changes) return { ok: false, dup: true, hash }
    return { ok: true, id }
  }

  recentDiary(limit = 2) {
    return this.stmt.recentDiary.all(limit)
  }

  /** 人格条目：key 例如 self（我是谁）、owner（主人是谁）、style（说话风格）。 */
  setPersona(key, value) {
    if (!key) return false
    this.stmt.setPersona.run(String(key), String(value ?? ''), Date.now())
    return true
  }

  getPersona(key) {
    return this.stmt.getPersona.get(String(key))?.value ?? ''
  }

  allPersona(limit = 8) {
    return this.stmt.allPersona.all(limit)
  }

  /** 删除一条人格：面板里点“删”走这里；返回是否真的删掉了。 */
  deletePersona(key) {
    if (!key) return false
    const res = this.stmt.deletePersona.run(String(key))
    return Number(res?.changes || 0) > 0
  }

  metaGet(key, fallback = '') {
    return this.stmt.getMeta.get(String(key))?.v ?? fallback
  }

  metaSet(key, value) {
    this.stmt.setMeta.run(String(key), String(value ?? ''))
  }

  // ------------------------------------------------------------------ 聊天记录

  /**
   * 批量写入聊天记录。返回 { added, dup }。
   * 靠 hash（类型+会话+时间+发言人+内容）去重，同一句重复汇入不会变胖。
   */
  addChatMany(items = []) {
    const list = Array.isArray(items) ? items : []
    let added = 0
    let dup = 0
    if (!list.length) return { added, dup }
    try {
      this.db.exec('BEGIN')
    } catch {
      /* 已经在事务里就继续 */
    }
    try {
      for (const it of list) {
        const body = normalize(it?.text)
        if (!body) continue
        const ts = Number(it.ts) || Date.now()
        const kind = String(it.kind || 'group')
        const convId = String(it.convId ?? it.conv_id ?? '')
        const who = String(it.who || '')
        const selfFlag = Number(it.self) ? 1 : 0
        const hash = hashOf(`chat|${kind}|${convId}|${ts}|${who}|${body}`)
        const info = this.stmt.addChat.run(
          randomUUID(),
          ts,
          dayOf(ts),
          kind,
          String(it.conv || ''),
          convId,
          who,
          selfFlag,
          body,
          hash,
        )
        if (Number(info?.changes || 0) > 0) added += 1
        else dup += 1
      }
      this.db.exec('COMMIT')
    } catch {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        /* 回滚失败也认了，别抛 */
      }
    }
    return { added, dup }
  }

  /** 最近聊天。days=0 表示不限时间；selfOnly 只取自己说的。返回按时间倒序。 */
  recentChat(limit = 40, { days = 0, selfOnly = false } = {}) {
    const size = Math.max(1, Math.min(500, Number(limit) || 40))
    if (selfOnly) return this.stmt.chatBySelf.all(1, size)
    if (days > 0) {
      const since = Date.now() - Number(days) * 86400000
      return this.stmt.recentChatSince.all(since, size)
    }
    return this.stmt.recentChat.all(size)
  }

  /** 某一天的聊天，按时间正序（读起来自然）。 */
  chatOfDay(day, limit = 200) {
    return this.stmt.chatByDay.all(String(day), Math.max(1, Math.min(500, Number(limit) || 200)))
  }

  /** 关键词查聊天：正文 / 会话名 / 发言人三处都匹配。 */
  searchChat(keyword, limit = 20) {
    const kw = String(keyword || '').trim()
    if (!kw) return []
    const like = `%${kw}%`
    return this.stmt.chatLike.all(like, like, like, Math.max(1, Math.min(200, Number(limit) || 20)))
  }

  /** 聊天库里最新一条的时间（毫秒），做增量游标用。 */
  lastChatTs() {
    return Number(this.stmt.lastChatTs.get()?.t) || 0
  }

  /** 只保留最近 days 天的聊天，更早的删掉。返回删掉的条数。 */
  trimChat(days = 0) {
    const d = Number(days) || 0
    if (d <= 0) return 0
    const before = Number(this.stmt.countChat.get()?.n) || 0
    try {
      this.stmt.trimChat.run(Date.now() - d * 86400000)
    } catch {
      return 0
    }
    const after = Number(this.stmt.countChat.get()?.n) || 0
    return Math.max(0, before - after)
  }

  /** 聊天统计：总条数、自己说的条数。 */
  chatStats() {
    return {
      total: Number(this.stmt.countChat.get()?.n) || 0,
      self: Number(this.stmt.countChatSelf.get()?.n) || 0,
    }
  }

  stats() {
    return {
      facts: this.stmt.countFacts.get().n,
      diary: this.stmt.countDiary.get().n,
      persona: this.stmt.allPersona.all(100).length,
      file: this.file,
    }
  }

  /** 导出一份人看的 markdown，方便直接翻。 */
  exportMarkdown(limit = 200) {
    const lines = ['# 记忆总览', '', `导出时间：${new Date().toLocaleString('zh-CN')}`, '']
    for (const p of this.stmt.allPersona.all(20)) {
      lines.push(`## 人格 · ${p.key}`, '', p.value, '')
    }
    lines.push('## 重要事实', '')
    for (const f of this.stmt.important.all(0.5, limit)) {
      lines.push(`- [${dayOf(f.ts)}] (${f.kind},${f.importance.toFixed(2)}) ${clip(f.text, 400)}`)
    }
    lines.push('', '## 最近事件', '')
    for (const f of this.stmt.recent.all(limit)) {
      lines.push(`- [${dayOf(f.ts)}] ${clip(f.text, 400)}`)
    }
    lines.push('', '## 最近日记', '')
    for (const d of this.stmt.recentDiary.all(30)) {
      lines.push(`### ${d.day}`, '', d.text, '')
    }
    const out = join(this.dir, 'memory.md')
    writeFileSync(out, lines.join('\n'), 'utf8')
    return out
  }
}
