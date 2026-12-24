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

/** 这些碎片做关键词会到处误命中，直接不参与匹配 */
const DROP_GRAMS = new Set([
  '的了', '了吗', '的啊', '是不', '不是', '这个', '那个', '什么', '怎么', '没有', '就是',
  '可以', '我们', '你们', '他们', '自己', '一个', '现在', '时候', '因为', '所以', '但是',
  '如果', '这样', '那样', '知道', '觉得', '还是', '真的', '有点', '已经', '可能', '然后',
  '一下', '一直', '看到', '听到', '起来', '出来', '东西', '事情', '问题', '感觉', '这样',
])

/**
 * 把一段话切成 2~4 字的中文片段，给梗库做模糊匹配用。
 * 优先 3~4 字（区分度高），词太少时再补 2 字。
 */
export function gramsOf(text, max = 56) {
  const s = String(text || '').slice(0, 2000)
  const chunks = s.replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  const g4 = []
  const g3 = []
  const short = []
  const seen = new Set()
  const push = (bucket, g) => {
    if (DROP_GRAMS.has(g) || seen.has(g)) return
    seen.add(g)
    bucket.push(g)
  }
  for (const ch of chunks) {
    if (/^[A-Za-z0-9]+$/.test(ch)) {
      if (ch.length >= 3 && ch.length <= 12) push(g4, ch.toLowerCase())
      continue
    }
    const arr = [...ch]
    for (let i = 0; i + 4 <= arr.length; i++) push(g4, arr.slice(i, i + 4).join(''))
    for (let i = 0; i + 3 <= arr.length; i++) push(g3, arr.slice(i, i + 3).join(''))
    // 2 字碎片只在短句里补（长句里 2 字到处误命中，比如「今天」「在这」）
    if (ch.length <= 6) {
      for (let i = 0; i + 2 <= arr.length; i++) push(short, arr.slice(i, i + 2).join(''))
    }
  }
  // 长文本会切出几百个片段，取前 N 个会把尾巴上真正的话题词挤掉，
  // 而且片段越多 SQL 越慢，所以按步长均匀抽，并且优先用 4 字片段（区分度最高）
  const pickEven = (arr, n) => {
    if (arr.length <= n) return arr
    const step = arr.length / n
    const out = []
    for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)])
    return out
  }
  const out = [...pickEven(g4, Math.ceil(max * 0.4)), ...pickEven(g3, Math.floor(max * 0.6))]
  if (!out.length && short.length) for (const g of pickEven(short, 16)) out.push(g)
  return out.slice(0, max)
}

/**
 * 两个梗名算不算「同一条」：一个包含另一个，或前 4 个字一样，就算重复。
 * 词库里有不少多一个字/少一个字的近似条目。
 */
function sameTitle(a, b) {
  const x = String(a || '')
  const y = String(b || '')
  if (!x || !y) return false
  if (x === y || x.includes(y) || y.includes(x)) return true
  const n = Math.min(4, x.length, y.length)
  return n >= 3 && x.slice(0, n) === y.slice(0, n)
}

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

  /**
   * 主动抛梗用：给一段话，从梗库里挑能接得上的条目。
   * 和 lookup() 不一样——lookup 是「对方在问这个词」，这里是「对方没问，我自己找梗」，
   * 所以走 n-gram 模糊匹配 + 打分，再从高分里随机取，避免老用同一条。
   */
  // 2026-12-24：门槛从 3.2 提到 4.5 —— 实测 3.2 会把「你们不要再打了」这种跟语境
  // 八竿子打不着的梗也挑出来递给她，宁可她这轮不用，也别塞个不搭的
  pickByText(text, { limit = 2, exclude = null, fallback = false, minScore = 4.5 } = {}) {
    if (!this.ok) return []
    const ex = exclude instanceof Set ? exclude : new Set(exclude || [])
    const grams = gramsOf(text)
    const scored = new Map()
    try {
      if (grams.length) {
        const clause = grams
          .map(() => '(title LIKE ? OR aliases LIKE ? OR tags LIKE ? OR usage LIKE ?)')
          .join(' OR ')
        const args = []
        for (const g of grams) {
          const like = `%${g}%`
          args.push(like, like, like, like)
        }
        const sql = `SELECT title, summary, usage, tags, aliases FROM memes
          WHERE length(title) BETWEEN 2 AND 14 AND (${clause}) LIMIT 300`
        // 片段数固定，同一条 SQL 复用，省掉每次重新编译
        this._pickCache = this._pickCache || new Map()
        let picked = this._pickCache.get(grams.length)
        if (!picked) {
          picked = this.db.prepare(sql)
          this._pickCache.set(grams.length, picked)
        }
        for (const row of picked.all(...args)) {
          if (ex.has(row.title)) continue
          const t = String(row.title || '')
          const al = String(row.aliases || '')
          const tg = String(row.tags || '')
          const body = String(row.usage || '') + String(row.summary || '')
          let score = 0 // 标题/别名/标签命中：算「正经沾边」
          let weak = 0 // 只在释义正文里出现过：只算弱信号，单独不够格
          let hitLen = 0
          for (const g of grams) {
            // 2 字碎片区分度太低（「的什么」「用的」能匹配到一大堆），权重打折，
            // 只有在短句里、又凑不到 3 字片段时才可能靠它们过线
            let w = g.length <= 2 ? 0.35 : 1
            // 以虚词开头/结尾的片段（「的什么」「用的什」「什么显卡」）同样是噪音，再打一刀
            if (/^[的了着过把被给和与就也都还又]/.test(g) || /^(什么|怎么|这个|那个)/.test(g)) w *= 0.45
            // 只是尾巴上带个语气词的不算噪音（「抽象了」「笑死吧」里还有实词）
            else if (/[的了吧吗呢啊]$/.test(g)) w *= 0.85
            if (t.includes(g)) { score += (3 + g.length * 0.6) * w; hitLen = Math.max(hitLen, g.length) }
            else if (al.includes(g)) { score += (2.4 + g.length * 0.3) * w; hitLen = Math.max(hitLen, g.length) }
            else if (tg.includes(g)) { score += 1.6 * w; hitLen = Math.max(hitLen, g.length) }
            else if (g.length >= 3 && body.includes(g)) weak += 0.5
          }
          // 正文命中最多补 1.0，永远不能单靠它过线——避免「搞笑」「显卡」这种词把不相干的梗带出来
          score += Math.min(weak, 1.0)
          if (score <= 0) continue
          if (String(row.usage || '').length > 10) score += 1
          if (t.length > 8) score -= 1.2 // 太长的一般是专有事件，不好自然接
          if (t.length <= 4) score += 0.5
          const prev = scored.get(t)
          if (!prev || prev.score < score) {
            scored.set(t, { title: t, tags: row.tags, usage: row.usage, summary: row.summary, score, hitLen })
          }
        }
      }
      let ranked = [...scored.values()]
        .filter((r) => r.score >= minScore)
        .sort((a, b) => b.score - a.score || b.hitLen - a.hitLen)
      if (!ranked.length && fallback) ranked = this.moodPool(ex, limit * 3)
      if (!ranked.length) return []
      // 高分池里随机取：留一点多样性，别每次都甩同一个
      const pool = []
      for (const r of ranked.slice(0, Math.max(limit * 4, 8))) {
        // 词库里有一批「演的什么玩意/演的什么玩意儿」这种近似重复条，只留最靠前那条
        const dup = pool.some((u) => sameTitle(u.title, r.title))
        if (!dup) pool.push(r)
        if (pool.length >= Math.max(limit * 3, 6)) break
      }
      const out = []
      while (out.length < limit && pool.length) {
        const i = Math.floor(Math.random() * pool.length)
        out.push(pool.splice(i, 1)[0])
      }
      return out.map(({ title, tags, usage, summary }) => ({ title, tags, usage, summary }))
    } catch {
      return []
    }
  }

  /** 兜底池：社交语境里什么话题都能搭一句的「氛围类」梗，短句优先 */
  moodPool(exclude = new Set(), limit = 6) {
    if (!this.ok) return []
    try {
      const rows = this.db
        .prepare(
          `SELECT title, tags, usage, summary FROM memes
             WHERE length(title) BETWEEN 2 AND 7
               AND (tags LIKE '%调侃%' OR tags LIKE '%自嘲%' OR tags LIKE '%吐槽%'
                    OR tags LIKE '%反差%' OR tags LIKE '%网络用语%' OR tags LIKE '%情绪表达%')
             ORDER BY RANDOM() LIMIT ?`,
        )
        .all(Math.max(limit * 3, 20))
      return rows
        .filter((r) => !exclude.has(r.title))
        .slice(0, limit)
        .map((r) => ({ ...r, score: 1, hitLen: 2 }))
    } catch {
      return []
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
