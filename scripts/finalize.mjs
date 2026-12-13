/**
 * 一次性收尾修补：
 *  1) 把规则类来源（rules.md / SOUL.md）的事实 kind 改为 rule
 *  2) 日记 ts 按 day 修正（迁移时 ts 全是导入时刻，时间线会挤在一起）
 *  3) 删掉冒烟测试写进去的那条
 */
import { join } from 'node:path'
import { homedir } from 'node:os'
import { MemoryStore } from '../lib/db.js'

const HOME = homedir()
const DSH = process.env.DSH_HOME || join(HOME, '.dsh')
const store = new MemoryStore(join(DSH, 'memory-core'))

const ruleSources = store.db
  .prepare("SELECT id, source FROM facts WHERE lower(source) LIKE '%rules%' OR lower(source) LIKE '%soul%'")
  .all()
const upd = store.db.prepare('UPDATE facts SET kind = ? WHERE id = ?')
for (const r of ruleSources) upd.run('rule', r.id)

const diary = store.db.prepare('SELECT id, day FROM diary').all()
const updTs = store.db.prepare('UPDATE diary SET ts = ? WHERE id = ?')
for (const d of diary) {
  const ts = Date.parse(`${d.day}T12:00:00+08:00`)
  if (Number.isFinite(ts)) updTs.run(ts, d.id)
}

const removed = store.db.prepare("DELETE FROM facts WHERE text LIKE '%全功能冒烟%'").run()

console.log(
  JSON.stringify(
    {
      kindsFixed: ruleSources.length,
      diaryTsFixed: diary.length,
      removed: Number(removed.changes || 0),
      stats: store.stats(),
      kinds: store.db.prepare('SELECT kind, COUNT(*) n FROM facts GROUP BY kind').all(),
    },
    null,
    2,
  ),
)
store.close()
