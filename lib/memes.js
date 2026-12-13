/**
 * 梗词典（合并自 dsh-memewiki）。
 *
 * 数据是 6792 条中文网络梗，原包自带 16.4MB 的 memes.db。这里把库复制到
 * <dataDir>/memes.db 自己用，不动原包；查询走 LIKE，够用且不用建索引。
 * 反馈（好用/不好用/补充）写回同库的 memes_feedback 表。
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const FEEDBACK_SCHEMA = `
CREATE TABLE IF NOT EXISTS memes_feedback (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts    INTEGER NOT NULL,
  title TEXT NOT NULL,
  verdict TEXT NOT NULL,
  note  TEXT NOT NULL DEFAULT ''
);
`

export class MemeBook {
  constructor(dir, sourceDb = '') {
    this.dir = dir
    this.file = join(dir, 'memes.db')
    this.ok = false
    this.db = null
    try {
      mkdirSync(dir, { recursive: true })
      if (!existsSync(this.file) && sourceDb && existsSync(sourceDb)) {
        copyFileSync(sourceDb, this.file)
      }
      if (!existsSync(this.file)) return
      this.db = new DatabaseSync(this.file)
      this.db.exec(FEEDBACK_SCHEMA)
      this.ok = true
      this.stmt = {
        byTitle: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE title LIKE ? OR aliases LIKE ? ORDER BY length(title) LIMIT ?`,
        ),
        byBody: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE summary LIKE ? OR usage LIKE ? OR tags LIKE ? LIMIT ?`,
        ),
        addFb: this.db.prepare(
          `INSERT INTO memes_feedback (ts, title, verdict, note) VALUES (?, ?, ?, ?)`,
        ),
        recentFb: this.db.prepare(
          `SELECT ts, title, verdict, note FROM memes_feedback ORDER BY id DESC LIMIT ?`,
        ),
        exact: this.db.prepare(`SELECT title, summary, usage, tags FROM memes WHERE title = ?`),
        full: this.db.prepare(
          `SELECT title, slug, summary, usage, tags, origin, other, aliases FROM memes WHERE title = ?`,
        ),
        updateRow: this.db.prepare(
          `UPDATE memes SET summary = ?, usage = ?, tags = ?, origin = ?, other = ?, aliases = ? WHERE title = ?`,
        ),
        aliasHit: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE aliases IS NOT NULL
             AND instr(',' || lower(aliases) || ',', ',' || lower(?) || ',') > 0 LIMIT 1`,
        ),
        prefix: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE lower(title) LIKE lower(?) || '%'
             ORDER BY length(title) ASC LIMIT 1`,
        ),
        inQuery: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE length(title) >= 2
             AND instr(?, title) > 0 ORDER BY length(title) DESC LIMIT 1`,
        ),
        inTitle: this.db.prepare(
          `SELECT title, summary, usage, tags FROM memes WHERE instr(title, ?) > 0
             ORDER BY length(title) ASC LIMIT 1`,
        ),
      }
    } catch {
      this.ok = false
    }
  }

  count() {
    try {
      return this.db.prepare('SELECT COUNT(*) AS n FROM memes').get().n
    } catch {
      return 0
    }
  }

  /** 两段式：先按标题/别名精确命中，不够再按正文模糊补。 */
  search(query, limit = 6) {
    const q = String(query || '').trim()
    if (!q || !this.ok) return []
    const like = `%${q}%`
    const out = []
    const seen = new Set()
    for (const row of this.stmt.byTitle.all(like, like, limit)) {
      if (seen.has(row.title)) continue
      seen.add(row.title)
      out.push(row)
    }
    if (out.length < limit) {
      for (const row of this.stmt.byBody.all(like, like, like, limit)) {
        if (seen.has(row.title)) continue
        seen.add(row.title)
        out.push(row)
        if (out.length >= limit) break
      }
    }
    return out
  }

  /**
   * 预查用：命中优先级和 memewiki 原插件一致——完全同名 > 别名 > 标题前缀 > 查询里含标题 > 标题里含查询。
   * 比 search() 严格，避免「码头」「典」这种两字乱中。
   */
  lookup(q) {
    const t = String(q || '').trim()
    if (!t || !this.ok) return null
    try {
      const hit =
        this.stmt.exact.get(t) ||
        this.stmt.aliasHit.get(t) ||
        (t.length >= 3 || /^[0-9a-z]+$/i.test(t) ? this.stmt.prefix.get(t) : null) ||
        this.stmt.inQuery.get(t) ||
        (t.length >= 3 || /^[0-9a-z]+$/i.test(t) ? this.stmt.inTitle.get(t) : null)
      return hit || null
    } catch {
      return null
    }
  }

  /** 按标题取整行（带 slug，提交纠错要用）；只认完全同名 */
  row(title) {
    try {
      return this.ok ? this.stmt.full.get(String(title)) || null : null
    } catch {
      return null
    }
  }

  /** 本地改词条：面板编辑后立刻生效，不用等社区审核；下次从站点同步可能被覆盖 */
  updateRow(title, patch = {}) {
    if (!this.ok) return { ok: false, error: '词库不可写' }
    const t = String(title || '').trim()
    const row = this.stmt.full.get(t)
    if (!row) return { ok: false, error: '词库里没有这一条' }
    const next = {}
    for (const k of ['summary', 'usage', 'tags', 'origin', 'other', 'aliases']) {
      next[k] = patch[k] === undefined ? row[k] ?? '' : String(patch[k] ?? '')
    }
    try {
      this.stmt.updateRow.run(next.summary, next.usage, next.tags, next.origin, next.other, next.aliases, t)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error?.message || '写不进去' }
    }
  }

  feedback(title, verdict, note = '') {
    if (!this.ok) return false
    try {
      this.stmt.addFb.run(Date.now(), String(title), String(verdict), String(note))
      return true
    } catch {
      return false
    }
  }

  /** 最近的人工反馈，面板底部列出来，方便回看自己标过什么。 */
  recentFeedback(limit = 10) {
    if (!this.ok) return []
    try {
      return this.stmt.recentFb.all(Math.max(1, Math.min(50, Number(limit) || 10)))
    } catch {
      return []
    }
  }

  close() {
    try {
      this.db?.close()
    } catch {
      /* 忽略 */
    }
  }
}
