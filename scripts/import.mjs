/**
 * 命令行壳：把外部 md 记忆汇入 memory.db。
 * 真正的解析/去重逻辑在 lib/ingest.js，插件运行时的自动同步走同一份实现。
 *
 * 用法：
 *   node scripts/import.mjs            # 只统计，不写库
 *   node scripts/import.mjs --apply    # 真写
 */
import { join } from 'node:path'
import { homedir } from 'node:os'
import { MemoryStore } from '../lib/db.js'
import { ingestExternal } from '../lib/ingest.js'

const APPLY = process.argv.includes('--apply')
const DSH = process.env.DSH_HOME || join(homedir(), '.dsh')
const store = new MemoryStore(join(DSH, 'memory-core'))

const before = store.stats()
const report = ingestExternal(store, { write: APPLY })
const after = store.stats()

console.log(
  JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', ...report, before, after }, null, 2),
)
store.close()
