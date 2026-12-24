/**
 * dsh-memcore —— 统一记忆内核（DSH 插件）
 * ============================================================================
 * 一张 SQLite 表装下：事实 / 日记 / 人格；一个注入器按预算拼上下文；
 * 一组工具让模型自己记、自己查、自己删、自己整理。
 *
 * 设计取舍（相对被合并的几个插件）：
 *   - 存储只有一份：memory.db + 导出的 memory.md，不再散落多个 md/json；
 *   - 注入只有两段：memory:core（长期底色，order 300）、memory:recall（按当前消息召回，order 301）；
 *   - 去重靠内容哈希，重复写不会变胖；
 *   - 任何异常都静默降级，绝不打断正常对话。
 * ============================================================================
 */
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { readFileSync, writeFileSync, appendFileSync, statSync, existsSync } from 'node:fs'
import { MemoryStore } from './lib/db.js'
import { MemeBook } from './lib/memes.js'
import { extractQuery, extractTeach, renderEntry, teachHint, toneHint, pokeHint, hasMood, RULES } from './lib/memes-prefetch.js'
import { MindGraph } from './lib/mind-graph.js'
import { MemeSite } from './lib/memes-site.js'
import { ingestExternal } from './lib/ingest.js'
import { discoverChatDb, readChatRecords, searchChatRecords, renderChat } from './lib/chatlog.js'
import { startScheduler, runDiaryOnce, runDistillOnce } from './lib/jobs.js'
import { insights, timeline, growth, checkup, writeGraph, exportGraph } from './lib/report.js'
import { clip, dayOf } from './lib/text.js'
import { createTrustFence } from './lib/trust-fence.js'

export const name = 'dsh-memcore'
export const inject = ['systemPrompt', 'tools']

const DEFAULTS = {
  enabled: true,
  dataDir: '',
  injectCore: true,
  injectRecall: true,
  injectNudge: true,
  injectTodo: true, // 今天该写日记/蒸馏时，在提示词里轻轻提一句
  tools: true,
  autoCapture: true, // 用户说“记住…”时自动落一条
  coreChars: 2200,
  recallChars: 1100,
  nudgeChars: 420,
  coreOrder: 300,
  recallOrder: 301,
  nudgeOrder: 302,
  todoOrder: 303,
  importantMin: 0.7,
  importantLimit: 6,
  recentDays: 45,
  recentLimit: 8,
  diaryLimit: 2,
  recallLimit: 5,
  cacheMs: 20000, // 同一句话 20 秒内不重复算分
  recallCueOnly: false, // Archeon 冷热分区：打开后话里没有线索词就不召回（默认关，怕漏掉“我内存多少”这类问题）
  memes: true,
  memesSource: '',
  injectMemes: true, // 像在问梗时自动预查词条塞进提示（memewiki 的「自动思考梗」）
  memesTone: false, // 玩梗尺度：默认关，交给人自己判断；开了才按 memesToneDegree 注入
  memesToneDegree: 0,
  memesPick: false, // 主动抛梗：不是等对方问，而是每 N 轮自己从梗库挑一条沾边的递到手边
  memesPickEvery: 5, // 每几轮最多抛一次（太勤会显得没营养）
  memesPickCount: 2, // 一次给几条备选
  memesPickMinDegree: 45, // 串子程度低于这个值就不主动抛（人设偏正经时别硬塞）
  memesPickFallback: false, // 话题完全沾不上时，从「氛围类」池子随机兜一条（默认关：硬凑比不抛更尬）
  memesPickAvoid: 60, // 最近用过多少条梗之内不重复用；设 0 就是不去重（可能连着玩同一个）
  memesContact: '', // 连梗维基时用的联系方式（只用于领凭证，不公开）
  injectMindGraph: true, // 识海（mind_graph.json）按线索召回
  chatlog: true, // 从 QQ 协议端的消息库汇入聊天记录（含自己发的话）
  chatlogDb: '', // 消息库路径，留空自动找 SnowLuma 的
  chatlogDays: 180, // 只保留最近多少天的聊天，更早的自动清掉
  chatlogAutoSync: true, // 插件启动时增量同步一次
  chatlogMode: 'all', // all=全都记 / private=只记私聊 / exclude=记但排除名单里的群 / include=只记名单里的群（私聊照记）
  chatlogGroups: [], // 群名单：群号或群名，一行一个
  chatlogInject: true, // 把今天最近的几句对话放进上下文，避免接不上话
  chatlogInjectChars: 700,
  jobs: {
    enabled: true,
    diaryAt: '23:50',
    distillAt: '04:10',
    mode: 'remind', // remind = 到点只写“待办”提醒，由对话里的模型自己写；auto = 开 headless 硬跑
    // 定时任务续接到这个会话里（默认是主人的会话），不再另开新会话
    ownerSessionId: 'session-12d62cce-d222-4bd2-8780-6734e9dd9078',
    // 那个会话所在的工作目录，续接时必须在同目录里跑
    ownerSessionCwd: 'C:\\dsh',
    snowlumaLogDir: '',
    timeoutMs: 240000,
  },
}

/** 按行边界截断，避免人格底色被切在半句话上 */
function clipAtLine(text, limit) {
  const s = String(text || '')
  if (s.length <= limit) return s
  const cut = s.slice(0, limit)
  const at = cut.lastIndexOf('\n')
  return (at > limit * 0.6 ? cut.slice(0, at) : cut) + '…'
}

/**
 * 说人话插件（dsh-plain-talk）当前选中的是哪套人设。
 * 返回 null 表示它没接管说话风格：没装、被禁用、或者选的是「不使用」。
 * 只读它的覆盖层文件，不 import 它的模块，避免两个插件互相依赖。
 */
function plainTalkPersona() {
  try {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    const file = join(home, 'plain-talk.json')
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw && raw.enabled === false) return null
    const id = String(raw?.persona ?? 'none').trim()
    if (!id || id === 'none' || id === 'off') return null
    return id
  } catch {
    return null
  }
}

// 人设来源变了才写一行日志，别每轮刷屏
let lastPersonaMode = ''

function mergeConfig(raw) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) }
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  cfg.dataDir = String(cfg.dataDir || '').trim() || join(home, 'memory-core')
  cfg.jobs = { ...DEFAULTS.jobs, ...(cfg.jobs && typeof cfg.jobs === 'object' ? cfg.jobs : {}) }
  if (!cfg.jobs.snowlumaLogDir) {
    cfg.jobs.snowlumaLogDir = join(process.env.USERPROFILE || homedir(), 'SnowLuma', 'app', 'logs')
  }
  for (const k of ['coreChars', 'recallChars', 'nudgeChars', 'importantLimit', 'recentLimit', 'diaryLimit', 'recallLimit', 'cacheMs']) {
    cfg[k] = Math.max(1, Number(cfg[k]) || DEFAULTS[k])
  }
  cfg.importantMin = Math.max(0, Math.min(1, Number(cfg.importantMin) || DEFAULTS.importantMin))
  cfg.recallCueOnly = cfg.recallCueOnly !== false
  cfg.injectMemes = cfg.injectMemes !== false
  cfg.injectMindGraph = cfg.injectMindGraph !== false
  cfg.memesTone = cfg.memesTone === true
  cfg.memesToneDegree = Math.max(0, Math.min(100, Math.round(Number(cfg.memesToneDegree) || 0)))
  cfg.memesPick = cfg.memesPick === true
  cfg.memesPickFallback = cfg.memesPickFallback === true
  cfg.memesPickEvery = Math.max(1, Math.min(200, Math.round(Number(cfg.memesPickEvery) || DEFAULTS.memesPickEvery)))
  cfg.memesPickCount = Math.max(1, Math.min(3, Math.round(Number(cfg.memesPickCount) || DEFAULTS.memesPickCount)))
  cfg.memesPickMinDegree = Math.max(0, Math.min(100, Math.round(Number(cfg.memesPickMinDegree) || 0)))
  cfg.memesPickAvoid = Math.max(0, Math.min(500, Math.round(Number(cfg.memesPickAvoid ?? DEFAULTS.memesPickAvoid) || 0)))
  return cfg
}

/** 热配置：<dataDir>/config.json 里写的键覆盖 patch 默认值，改完不用重启。 */
function loadConfig(raw) {
  const base = mergeConfig(raw)
  const file = join(base.dataDir, 'config.json')
  try {
    const st = statSync(file)
    if (st.size > 0 && Date.now() - st.mtimeMs < 60000 && loadConfig._cache?.mtime === st.mtimeMs) {
      return loadConfig._cache.cfg
    }
    const extra = JSON.parse(readFileSync(file, 'utf8'))
    const cfg = mergeConfig({ ...(raw || {}), ...(extra && typeof extra === 'object' ? extra : {}) })
    loadConfig._cache = { mtime: st.mtimeMs, cfg }
    return cfg
  } catch {
    return base
  }
}

function sessionIdOf(session) {
  if (!session) return ''
  if (typeof session === 'string') return session
  return String(session.id ?? session.sessionId ?? '')
}

function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

const MEMORY_TRIGGER = /(记住|记一下|记下|别忘了|以后都|以后要|长期记住|帮我记住)/

export function apply(ctx, rawConfig) {
  let cfg = loadConfig(rawConfig)
  const reload = () => {
    cfg = loadConfig(rawConfig)
    return cfg
  }
  const warn = (msg) => {
    try {
      ctx.logger?.warn?.(`[memory-core] ${msg}`)
    } catch {
      /* 忽略 */
    }
  }

  let store
  try {
    store = new MemoryStore(cfg.dataDir)
  } catch (error) {
    warn(`打开记忆库失败，插件降级为空转：${error?.message ?? error}`)
    return
  }
  ctx.logger?.info?.(`[memory-core] 就绪：${store.file}`)

  // 人设镜像：面板改完顺手导出一份可读文件，方便备份和迁移；只写不读，读的还是库
  const writePersonaMirror = () => {
    try {
      const rows = store.allPersona(20)
      const lines = ['# 人设镜像（memory-core 自动生成，改这个文件不会生效，请到面板「人格」页改）', '']
      for (const r of rows) {
        if (!String(r.value ?? '').trim()) continue
        lines.push(`## ${r.key}`, '', String(r.value).trim(), '')
      }
      writeFileSync(join(cfg.dataDir, 'persona.md'), lines.join('\n'), 'utf8')
      return true
    } catch (error) {
      warn(`人设镜像写失败：${error?.message ?? error}`)
      return false
    }
  }

  // 启动时把还留在 md 里的记忆（soul-md / .memory / 鲸的两本日记）增量收进库，重复不会长第二份
  try {
    const ingested = ingestExternal(store)
    if (ingested.facts || ingested.diary || ingested.persona || ingested.personaCards) {
      ctx.logger?.info?.(
        `[memory-core] 外部记忆汇入：事实 +${ingested.facts}，日记 +${ingested.diary}，人格 +${ingested.persona}，人设卡 +${ingested.personaCards}`,
      )
    }
  } catch (error) {
    warn(`外部记忆汇入失败：${error?.message ?? error}`)
  }

  // ---------------------------------------------------------------- 聊天记录汇入
  // 群过滤：把 cfg.chatlogMode / cfg.chatlogGroups 翻译成「这条消息要不要抄」
  const chatGroupList = () => {
    const raw = cfg.chatlogGroups
    const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\n,，]/)
    return arr.map((s) => String(s).trim()).filter(Boolean)
  }

  /** 一条消息该不该进记忆。kind 只有 group / private 两种。 */
  const chatRowAllowed = (row) => {
    const mode = String(cfg.chatlogMode || 'all')
    if (mode === 'private') return row.kind !== 'group'
    if (mode === 'all') return true
    const list = chatGroupList()
    if (!list.length) return mode === 'include' ? row.kind !== 'group' : true
    const hit = list.some((x) => {
      const key = String(x)
      return String(row.convId || '') === key || String(row.conv || '').includes(key)
    })
    if (mode === 'exclude') return !(row.kind === 'group' && hit)
    if (mode === 'include') return row.kind !== 'group' || hit
    return true
  }

  /**
   * 把 QQ 协议端（SnowLuma）消息库里的对话搬进记忆库。
   * full=true 从头全量扫（首次用）；否则从库里最新时间往后增量。
   * 倒着分页翻，避免一次性读几万条进内存。
   */
  const syncChat = ({ full = false, days = 0, batch = 2000, maxBatches = 40 } = {}) => {
    const dbFile = discoverChatDb(cfg.chatlogDb)
    if (!dbFile) return { ok: false, reason: '没找到消息库 messages.db', added: 0, scanned: 0, dup: 0, trimmed: 0 }
    const keepDays = Math.max(1, Number(days) || Number(cfg.chatlogDays) || 180)
    let added = 0
    let dup = 0
    let scanned = 0

    if (full) {
      let before = 0
      for (let i = 0; i < maxBatches; i += 1) {
        const rows = readChatRecords(dbFile, { before, limit: batch })
        if (!rows.length) break
        scanned += rows.length
        const res = store.addChatMany(rows.filter(chatRowAllowed))
        added += res.added
        dup += res.dup
        // 用这批里最早的一条当下一页游标；游标不动就说明翻到头了
        const next = rows[0].ts
        if (!(next > 0) || next === before) break
        before = next
      }
    } else {
      const since = store.lastChatTs() || Date.now() - keepDays * 86400000
      const rows = readChatRecords(dbFile, { since, limit: batch * 2 })
      scanned = rows.length
      const res = store.addChatMany(rows.filter(chatRowAllowed))
      added = res.added
      dup = res.dup
    }

    const trimmed = store.trimChat(keepDays)
    return { ok: true, file: dbFile, added, dup, scanned, trimmed }
  }

  if (cfg.chatlog) {
    if (cfg.chatlogAutoSync) {
      // 首次全量可能有几万条、要十几秒，放延迟里跑，别拖慢插件加载
      setTimeout(() => {
        try {
          const first = !store.metaGet('chat:initialized')
          const r = syncChat({ full: first, maxBatches: 60 })
          if (!r.ok) warn(`聊天记录汇入跳过：${r.reason}`)
          else {
            if (first) store.metaSet('chat:initialized', '1')
            if (r.added) {
              ctx.logger?.info?.(
                `[memory-core] 聊天记录汇入：+${r.added} 条（扫 ${r.scanned}，去重 ${r.dup}）`,
              )
            }
          }
        } catch (error) {
          warn(`聊天记录汇入失败：${error?.message ?? error}`)
        }
      }, 5000)
    }
    try {
      const s = store.chatStats()
      if (s.total) ctx.logger?.info?.(`[memory-core] 聊天库：${s.total} 条（其中自己说的 ${s.self} 条）`)
    } catch {
      /* 统计失败不影响启动 */
    }
  }

  /** 梗词典（合并自 dsh-memewiki），库复制到自己目录，读不动原包 */
  let memes = null
  if (cfg.memes) {
    try {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      const source =
        String(cfg.memesSource || '').trim() ||
        join(home, 'profiles', 'desktop', 'node_modules', 'dsh-memewiki', 'data', 'memes.db')
      memes = new MemeBook(cfg.dataDir, source)
      ctx.logger?.info?.(`[memory-core] 梗词典：${memes.ok ? `${memes.count()} 条` : '缺失（没找到 memes.db）'}`)
    } catch (error) {
      warn(`梗词典不可用：${error?.message ?? error}`)
    }
  }

  /** 梗维基社区：词库来自站点，提交纠错要凭证；站点慢，失败只返回话 */
  let site = null
  if (cfg.memes) {
    try {
      site = new MemeSite(cfg.dataDir)
    } catch (error) {
      warn(`梗维基社区不可用：${error?.message ?? error}`)
    }
  }

  /** 识海：读 python 的 mind_graph，同一句话 20 秒内复用 */
  const mind = cfg.injectMindGraph ? new MindGraph() : null

  /** sessionId -> 当前一轮的用户原话，召回要用 */
  const queryOf = new Map()
  const setQuery = (sid, text) => {
    if (!sid) return
    queryOf.delete(sid)
    queryOf.set(sid, text)
    if (queryOf.size > 300) {
      for (const key of queryOf.keys()) {
        if (queryOf.size <= 150) break
        queryOf.delete(key)
      }
    }
  }

  /** 本轮召回缓存：同一句 20 秒内只算一次分 */
  const recallCache = new Map()
  const cachedRecall = (sid, query) => {
    const key = `${sid}|${query}`
    const hit = recallCache.get(key)
    if (hit && Date.now() - hit.at < cfg.cacheMs) return hit.rows
    const rows = store.recall(query, cfg.recallLimit)
    recallCache.set(key, { at: Date.now(), rows })
    if (recallCache.size > 200) {
      for (const k of recallCache.keys()) {
        if (recallCache.size <= 100) break
        recallCache.delete(k)
      }
    }
    return rows
  }

  /** 记住这段会话的开关（/memory off 之后既不注入也不自动记） */
  const gatedOff = new Set()

  // ---------------------------------------------------------------- 收消息：记查询、必要时自动落一条
  ctx.on('agent/inbox/claimed', ({ agent, message } = {}) => {
    try {
      if (!cfg.enabled) return
      if (message?.role && message.role !== 'user') return
      const text = extractText(message?.content).trim()
      if (!text) return
      const sid = sessionIdOf(agent?.session)
      // 只给梗匹配和召回用的「当前话题」，不管是人打的还是插件投递的都要记：
      //   whale-cj 那类插件是把「有人给你留言」投进会话的，source 不是 user，
      //   以前会被这里挡掉，导致主动抛梗永远拿不到话题 ✗（2026-12-24 修）
      //   取末尾一段：投递时人设块拼在前面，真正的内容在最后
      if (sid) setQuery(sid, text.length > 1400 ? text.slice(-1200) : text)
      const kind = message?.source?.kind
      if (kind && kind !== 'user' && !String(kind).includes('onebot')) return
      if (sid && gatedOff.has(sid)) return

      if (!cfg.autoCapture) return
      const hit = text.match(MEMORY_TRIGGER)
      if (!hit) return
      const cleaned = text
        .replace(/^.*?(记住|记一下|记下|别忘了|以后都|以后要|长期记住|帮我记住)[:：,，\s]*/s, '')
        .trim()
        .slice(0, 500)
      if (cleaned.length < 4) return
      const res = store.addFact({
        text: cleaned,
        kind: 'rule',
        tags: 'auto,用户要求',
        subject: '主人',
        source: 'auto:trigger',
        importance: 0.85,
      })
      if (res.ok) ctx.logger?.info?.(`[memory-core] 自动记住一条 ${res.id}`)
    } catch (error) {
      warn(`收消息处理失败：${error?.message ?? error}`)
    }
  })

  ctx.on('session/disposed', (session) => {
    try {
      const sid = sessionIdOf(session)
      if (sid) queryOf.delete(sid)
    } catch {
      /* 忽略 */
    }
  })

  // ---------------------------------------------------------------- 注入一：长期底色
  const buildCore = () => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectCore) return ''
      const parts = []

      // 人设由 memory:persona 单独注入（整张卡 3000 字，放这里会被 coreChars 截断）

      const important = store.important(cfg.importantLimit, cfg.importantMin)
      if (important.length) {
        const lines = important
          .map((f) => `- [${dayOf(f.ts)}] ${clip(f.text, 130)}`)
          .join('\n')
        parts.push(`【确定的事实 · 高重要度】\n${lines}`)
      }

      const recent = store.recent(cfg.recentLimit, cfg.recentDays)
      const recentLines = recent
        .filter((f) => !important.some((i) => i.id === f.id))
        .map((f) => `- [${dayOf(f.ts)}] ${clip(f.text, 80)}`)
        .join('\n')
      if (recentLines) parts.push(`【近期记得的事】\n${recentLines}`)

      const diary = store.recentDiary(cfg.diaryLimit)
      if (diary.length) {
        const lines = diary.map((d) => `- ${d.day}：${clip(d.text, 110)}`).join('\n')
        parts.push(`【最近日记】\n${lines}`)
      }

      if (!parts.length) return ''
      const body = clip(parts.join('\n\n'), cfg.coreChars)
      return `【记忆 · 长期内核】\n${body}\n（这些是背景，不必逐条复述；与当前话题无关就忽略。）`
    } catch (error) {
      warn(`组装长期记忆失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入零：人设（整张卡，不截断）
  const buildPersona = () => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectCore) return ''
      const rows = store.allPersona(8)
      const souls = rows.filter((p) => String(p.key).startsWith('soul:'))
      const others = rows.filter((p) => !String(p.key).startsWith('soul:'))
      const owner = others.find((p) => p.key === 'owner')
      const ownerPart = owner ? `【主人档案】\n${clipAtLine(owner.value, 500)}` : ''
      // 互斥：说人话插件选中了人设，说话风格就归它管，这里不再注入成长卡。
      // 否则「本鱼 / 哼、呜」和「本小姐 / 好呀好呀」两套自称同时进提示词，模型只能折中。
      const takenOver = plainTalkPersona()
      const mode = takenOver || (souls.length ? souls[0].key : others.length ? 'self' : 'none')
      if (mode !== lastPersonaMode) {
        lastPersonaMode = mode
        ctx.logger?.info?.(
          `[memory-core] 人设来源：${mode}${takenOver ? '（记忆卡让位，只留主人档案）' : ''}`,
        )
      }
      if (takenOver) return ownerPart
      if (souls.length) {
        const head = `【人设】\n${souls[0].value}`
        return ownerPart ? `${head}\n\n${ownerPart}` : head
      }
      if (!others.length) return ''
      return `【人格底色】\n${others.map((p) => `- ${p.key}：${clipAtLine(p.value, 260)}`).join('\n')}`
    } catch (error) {
      warn(`人设组装失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入二：按当前消息召回
  /** 线索词：Archeon 做法——只有话里在指旧事时才去翻冷区 */
  const CUE_RE =
    /记得|还记得|上次|上回|以前|之前|那次|那天|当年|曾经|我们聊过|你说过|我说过|你说|老地方|前阵子|前几天|回忆|那时候|还是那个|老样子|又(?:是|来)/

  const buildRecall = (context) => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectRecall) return ''
      const sid = sessionIdOf(context?.agent?.session)
      if (sid && gatedOff.has(sid)) return ''
      const query = (sid && queryOf.get(sid)) || ''
      if (!query) return ''
      if (cfg.recallCueOnly && !CUE_RE.test(query)) return ''
      const rows = cachedRecall(sid, query)
      if (!rows.length) return ''
      const lines = rows.map((f) => `- [${dayOf(f.ts)}] ${clip(f.text, 220)}`).join('\n')
      return `【记忆 · 和这句话有关的旧事】\n${clip(lines, cfg.recallChars)}\n（只在对题时引用，别硬套。）`
    } catch (error) {
      warn(`召回失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入三：可以主动提一句
  const buildNudge = (context) => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectNudge) return ''
      const sid = sessionIdOf(context?.agent?.session)
      if (sid && gatedOff.has(sid)) return ''
      const query = (sid && queryOf.get(sid)) || ''
      if (!query) return ''
      const rows = cachedRecall(sid, query).filter((f) => Number(f.importance) >= 0.85)
      if (!rows.length) return ''
      const lines = rows
        .slice(0, 2)
        .map((f) => `- [${dayOf(f.ts)}] ${clip(f.text, 110)}`)
        .join('\n')
      return `【可以主动提一句】\n${clip(lines, cfg.nudgeChars)}\n（如果和当前话题真的对得上，开头顺带提一句；接不上就别提，别硬凑。）`
    } catch (error) {
      warn(`主动提醒组装失败：${error?.message ?? error}`)
      return ''
    }
  }

  /** 今天该做的记忆小事（日记 / 蒸馏）：只提醒，不替模型写，省掉 headless 的 API key 依赖 */
  const buildTodo = (context) => {
    try {
      if (!cfg.enabled || !cfg.injectTodo) return ''
      const sid = sessionIdOf(context?.agent?.session)
      if (sid && gatedOff.has(sid)) return ''
      const today = dayOf(Date.now())
      const items = []
      try {
        if (store.metaGet(`job:diary:${today}`) === 'pending') {
          items.push('今天的日记还没写：用 memory_diary 记 3~5 件今天真实发生过、或你自己在意的事，写完不用汇报格式')
        }
        if (store.metaGet(`job:distill:${today}`) === 'pending') {
          items.push('今天的人格蒸馏还没做：可以从最近对话里提炼 1 条 memory_remember（kind 用 insight）')
        }
      } catch {
        /* 库读不到就当没有待办 */
      }
      if (!items.length) return ''
      return `【今天的小事】\n${items.map((x) => `- ${x}`).join('\n')}\n（合适的时候顺手做掉，做完了自然说一句就行；手头正忙就先放着。）`
    } catch (error) {
      warn(`待办提醒组装失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入四：梗自动预查
  const buildMemes = (context) => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectMemes || !memes?.ok) return ''
      const sid = sessionIdOf(context?.agent?.session)
      const query = (sid && queryOf.get(sid)) || ''
      if (!query) return ''
      const taught = extractTeach(query)
      if (taught) return teachHint(taught)
      const q = extractQuery(query)
      if (!q) return ''
      const row = memes.lookup(q)
      if (!row) return ''
      return [RULES, toneHint(cfg.memesTone, cfg.memesToneDegree), renderEntry(row)].filter(Boolean).join('\n\n')
    } catch (error) {
      warn(`梗预查失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入四之二：主动抛梗
  //  跟 buildMemes 的区别：那个是「对方在问这个梗」，这个是不问也给你递一条沾边的。
  //  三个闸门防止变成尬聊：串子程度够、每隔 N 轮才抛一次、同一句话重复组 prompt 不重复抛。
  const pokeState = new Map() // sid -> { qh, n, text }
  const pokeUsed = [] // 最近抛过的梗，别老用同一条（长度由 memesPickAvoid 控制，0 表示不去重）
  let pokeLogSize = 0
  const pokeDebug = (line) => {
    try {
      const file = join(cfg.dataDir, 'meme-pick.log')
      pokeLogSize += line.length
      if (pokeLogSize > 120000) {
        // 太长就重开，只留最近这些
        const keep = readFileSync(file, 'utf8').split('\n').slice(-300).join('\n')
        writeFileSync(file, keep, 'utf8')
        pokeLogSize = keep.length + line.length
      }
      appendFileSync(file, line + '\n', 'utf8')
    } catch {
      /* 日志写不进去不影响主流程 */
    }
  }

  const buildMemePoke = (context) => {
    try {
      reload()
      if (!cfg.enabled || !cfg.memesPick || !memes?.ok) return ''
      if (!cfg.memesTone) return ''
      if (cfg.memesToneDegree < cfg.memesPickMinDegree) return ''
      const sid = sessionIdOf(context?.agent?.session)
      const raw = (sid && queryOf.get(sid)) || ''
      if (!raw) {
        pokeDebug(JSON.stringify({ ts: Date.now(), session: sid, why: 'no-query' }))
        return ''
      }
      // 自动投递进来的消息里，真正的留言往往在中间、后面全是固定的流程说明，
      // 全量丢给梗库会被「处理流程」这类词带偏，只取末尾一段
      const query = raw.length > 800 ? raw.slice(-800) : raw
      const qh = query.slice(0, 200)
      const st = pokeState.get(sid) || { qh: '', n: 0, text: '' }
      // 同一句话会多次组装 system prompt（多轮工具调用），复用上次结果，别重复消耗轮次
      if (st.qh === qh) return st.text || ''
      st.qh = qh
      st.n += 1
      st.text = ''
      // 有人来留言/私信这类「要接话」的场合，别等凑满 N 轮，每轮都翻一下梗库
      const social = /留言|评论|私信|回复参数|说：|问：/.test(query)
      const every = social ? 1 : cfg.memesPickEvery
      if (st.n % every !== 0) {
        pokeState.set(sid, st)
        if (pokeState.size > 200) pokeState.delete(pokeState.keys().next().value)
        return ''
      }
      const avoid = cfg.memesPickAvoid
      const rows = memes.pickByText(query, {
        limit: cfg.memesPickCount,
        exclude: avoid > 0 ? new Set(pokeUsed) : null,
        fallback: cfg.memesPickFallback && query.length >= 3 && hasMood(query),
      })
      if (!rows.length) {
        pokeState.set(sid, st)
        pokeDebug(JSON.stringify({ ts: Date.now(), session: sid, why: 'no-match', query: query.slice(0, 160) }))
        return ''
      }
      if (avoid > 0) {
        for (const r of rows) {
          pokeUsed.push(r.title)
          while (pokeUsed.length > avoid) pokeUsed.shift()
        }
      }
      st.text = pokeHint(rows, cfg.memesToneDegree)
      pokeState.set(sid, st)
      if (pokeState.size > 200) pokeState.delete(pokeState.keys().next().value)
      pokeDebug(
        JSON.stringify({
          ts: Date.now(),
          session: sid,
          degree: cfg.memesToneDegree,
          query: query.slice(0, 120),
          picked: rows.map((r) => r.title),
        }),
      )
      return st.text
    } catch (error) {
      warn(`主动抛梗失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入五：识海旧事
  const buildMind = (context) => {
    try {
      reload()
      if (!cfg.enabled || !cfg.injectMindGraph || !mind) return ''
      const sid = sessionIdOf(context?.agent?.session)
      const query = (sid && queryOf.get(sid)) || ''
      if (!query) return ''
      return mind.render(query)
    } catch (error) {
      warn(`识海召回失败：${error?.message ?? error}`)
      return ''
    }
  }

  // ---------------------------------------------------------------- 注入六：最近说过的几句
  const buildChat = () => {
    try {
      reload()
      if (!cfg.enabled || !cfg.chatlog || !cfg.chatlogInject) return ''
      const cap = Math.max(120, Number(cfg.chatlogInjectChars) || 700)
      const now = Date.now()
      const fresh = store.recentChat(12).filter((r) => now - Number(r.ts) < 6 * 3600 * 1000)
      if (fresh.length) {
        const text = renderChat(fresh.slice().reverse(), { maxChars: cap })
        if (!text) return ''
        return [
          '【最近说过的几句】',
          text,
          '（这是最近几轮对话的原文，包含你自己说过的话。接话、回忆、认账时以这里为准，别把说过的当成没说过。）',
        ].join('\n')
      }
      // 最近没人接话时，至少让你记得自己上次说过什么
      const mine = store.recentChat(5, { selfOnly: true })
      if (!mine.length) return ''
      const text = renderChat(mine.slice().reverse(), { maxChars: cap })
      if (!text) return ''
      return [
        '【你上次说过的话】',
        text,
        '（最近没人接话，这几条是你自己以前说的。别重复同样的话，也别否认自己说过。）',
      ].join('\n')
    } catch (error) {
      warn(`对话注入失败：${error?.message ?? error}`)
      return ''
    }
  }

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:persona',
        order: 299,
        interpolate: false,
        text: buildPersona,
      }),
    'memory-core: persona section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:core',
        order: cfg.coreOrder,
        interpolate: false,
        text: buildCore,
      }),
    'memory-core: core section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:recall',
        order: cfg.recallOrder,
        interpolate: false,
        text: buildRecall,
      }),
    'memory-core: recall section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:nudge',
        order: cfg.nudgeOrder,
        interpolate: false,
        text: buildNudge,
      }),
    'memory-core: nudge section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:todo',
        order: cfg.todoOrder,
        interpolate: false,
        text: buildTodo,
      }),
    'memory-core: todo section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:memes',
        order: 950,
        interpolate: false,
        text: buildMemes,
      }),
    'memory-core: memes prefetch section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:memepoke',
        order: 951,
        interpolate: false,
        text: buildMemePoke,
      }),
    'memory-core: memes proactive poke section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:mind',
        order: 305,
        interpolate: false,
        text: buildMind,
      }),
    'memory-core: mind graph section',
  )

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: 'memory:chat',
        order: 306,
        interpolate: false,
        text: buildChat,
      }),
    'memory-core: recent chat section',
  )

  // ---------------------------------------------------------------- 工具
  const TEXT_OUT = {
    schema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false },
    render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
  }

  const reg = (tool, label) => {
    try {
      return ctx.tools.register(tool)
    } catch (error) {
      warn(`${label} 注册失败：${error?.message ?? error}`)
      return () => {}
    }
  }

  if (cfg.tools) {
    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_remember',
          description:
            '把值得长期记住的事写进记忆库。适合：主人的偏好、明确要求、重要决定、约定、反复出现的事实。不要记闲聊、临时状态、一次性任务细节。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '要记住的内容，一句话说清，别带“用户说”这类前缀' },
              kind: { type: 'string', enum: ['fact', 'pref', 'rule', 'event'], description: '类型：事实/偏好/规矩/事件' },
              tags: { type: 'string', description: '逗号分隔的标签，便于以后查找' },
              subject: { type: 'string', description: '关于谁或哪个项目，例如 主人 / 本鱼 / dsh' },
              importance: { type: 'number', description: '重要度 0~1，默认 0.6', minimum: 0, maximum: 1 },
            },
            required: ['text'],
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              if (!cfg.enabled) return { text: '记忆已关闭' }
              const res = store.addFact({
                text: args?.text,
                kind: String(args?.kind || 'fact'),
                tags: String(args?.tags || ''),
                subject: String(args?.subject || ''),
                source: 'tool',
                importance: Number(args?.importance ?? 0.6),
              })
              if (res.dup) return { text: `已经有了，没重复记（id=${res.id}）` }
              if (!res.ok) return { text: `没记上：${res.reason || '未知原因'}` }
              return { text: `记住了一条（id=${res.id}）` }
            } catch (error) {
              return { text: `写入失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_remember',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: remember tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_recall',
          description: '按关键词查记忆库。想知道“以前有没有提过某件事”时用，别每轮都调。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '关键词或一句话' },
              limit: { type: 'number', description: '最多返回几条，默认 6' },
            },
            required: ['query'],
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const rows = store.recall(String(args?.query || ''), Math.min(20, Number(args?.limit) || 6))
              if (!rows.length) return { text: '没查到相关记忆' }
              const out = rows
                .map((f) => `[${dayOf(f.ts)}|${f.kind}|${Number(f.importance).toFixed(2)}|${f.id}] ${f.text}`)
                .join('\n')
              return { text: out }
            } catch (error) {
              return { text: `查询失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_recall',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: recall tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_forget',
          description: '删掉记错、过时、或主人明确要求删除的记忆。三种定位方式任选其一：id / 原文 text / 标签 tag。',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '记忆 id' },
              text: { type: 'string', description: '原文（包含即可）' },
              tag: { type: 'string', description: '按标签批量删' },
            },
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const n = store.forget({
                id: args?.id,
                text: args?.text,
                tag: args?.tag,
              })
              return { text: n ? `删掉 ${n} 条` : '没找到要删的' }
            } catch (error) {
              return { text: `删除失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_forget',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: forget tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_consolidate',
          description: '整理记忆：导出一份人看的 markdown，并返回统计。需要“看看都记了什么”“导出来”时用。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: TEXT_OUT,
          execute: async () => {
            try {
              const s = store.stats()
              const file = store.exportMarkdown()
              return { text: `事实 ${s.facts} 条、日记 ${s.diary} 条、人格 ${s.persona} 条\n已导出：${file}` }
            } catch (error) {
              return { text: `整理失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_consolidate',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: consolidate tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_chat',
          description:
            '查聊天记录，包含你自己说过的话。想弄清“我之前是不是说过”“谁提过这件事”“昨天都聊了啥”时用。不传 query 就按时间返回最近的。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '关键词；留空则按时间倒序返回最近的' },
              days: { type: 'number', description: '只看最近几天，默认 7' },
              limit: { type: 'number', description: '最多返回几条，默认 30' },
              selfOnly: { type: 'boolean', description: '只查你自己说过的话' },
            },
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              if (!cfg.chatlog) return { text: '聊天记录功能已关闭' }
              const limit = Math.min(100, Number(args?.limit) || 30)
              const kw = String(args?.query || '').trim()
              const selfOnly = args?.selfOnly === true
              let rows
              if (kw) {
                rows = store.searchChat(kw, limit)
                if (selfOnly) rows = rows.filter((r) => Number(r.self) === 1)
              } else {
                rows = store.recentChat(limit, { days: Number(args?.days) || 7, selfOnly })
              }
              let s = { total: 0, self: 0 }
              try {
                s = store.chatStats()
              } catch {
                /* 统计失败不影响返回 */
              }
              if (!rows.length) {
                return {
                  text: s.total
                    ? `库里共 ${s.total} 条聊天，但没匹配到你要的。`
                    : '聊天库里还没有记录（可能是消息库没接上，或者插件还没同步过）。',
                }
              }
              const body = renderChat(rows.slice().reverse(), { maxChars: 4000 })
              return { text: `共 ${s.total} 条聊天（其中自己说的 ${s.self} 条）。查到 ${rows.length} 条：\n${body}` }
            } catch (error) {
              return { text: `查聊天失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_chat',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: chat tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_sync_chat',
          description:
            '把 QQ 消息库里的新对话同步进记忆库（启动时本来会自动同步，这个用于手动补一次，比如刚聊完想立刻记下来）。',
          parameters: {
            type: 'object',
            properties: {
              full: { type: 'boolean', description: '从头全量重扫一遍；默认 false，只同步新的' },
              days: { type: 'number', description: '保留最近多少天，默认按配置（180）' },
            },
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const r = syncChat({ full: args?.full === true, days: Number(args?.days) || 0 })
              if (!r.ok) return { text: `没同步：${r.reason}` }
              const tail = r.trimmed ? `，清理旧记录 ${r.trimmed} 条` : ''
              return { text: `同步完成：新增 ${r.added} 条，重复 ${r.dup} 条，扫描 ${r.scanned} 条${tail}` }
            } catch (error) {
              return { text: `同步失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_sync_chat',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: sync chat tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_diary',
          description: '写一条日记（按天记，写当时的细节和心情，不是汇报）。一天最多几条。',
          parameters: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '日记正文，300 字以内' },
              day: { type: 'string', description: 'YYYY-MM-DD，默认今天' },
            },
            required: ['text'],
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const res = store.addDiary({ text: args?.text, day: String(args?.day || dayOf()) })
              if (res.ok) {
                try {
                  store.metaSet(`job:diary:${dayOf(Date.now())}`, 'done')
                } catch {
                  /* 清标记失败不影响写日记 */
                }
              }
              return { text: res.ok ? '日记写好了' : `没写：${res.reason}` }
            } catch (error) {
              return { text: `写日记失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_diary',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: diary tool')

    // ---- 报表类（合并 insights / timeline / growth / checkup / graph）
    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_insights',
          description: '记忆库体检 + 洞察：多少条、近两周增长、哪些标签多、哪些被召回最多、有没有该补的东西。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: TEXT_OUT,
          execute: async () => {
            try {
              return {
                text: `${insights(store, memes)}\n\n【体检】\n${checkup(store, { dataDir: cfg.dataDir, memes, jobs: cfg.jobs })}`,
              }
            } catch (error) {
              return { text: `体检失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_insights',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: insights tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_timeline',
          description: '按时间倒序看记忆和日记。想回顾“最近都发生了什么”时用。',
          parameters: {
            type: 'object',
            properties: { limit: { type: 'number', description: '最多几条，默认 20' } },
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const n = Math.min(60, Number(args?.limit) || 20)
              return { text: `${timeline(store, n)}\n\n【成长】\n${growth(store)}` }
            } catch (error) {
              return { text: `时间线失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_timeline',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: timeline tool')

    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_graph',
          description: '生成记忆关系图（主体 × 标签）到 memory-core/graph.html，返回文件路径。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          output: TEXT_OUT,
          execute: async () => {
            try {
              const file = writeGraph(store, cfg.dataDir)
              return { text: `关系图已生成：${file}` }
            } catch (error) {
              return { text: `生成失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_graph',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: graph tool')

    // ---- 梗词典（合并 memewiki）
    if (memes?.ok) {
      ctx.effect(() => {
        const dispose = reg(
          {
            name: 'meme_search',
            description: '查中文网络梗词典（6792 条）：这个词/这句梗什么意思、怎么用、从哪来的。',
            parameters: {
              type: 'object',
              properties: {
                query: { type: 'string', description: '梗名或关键词' },
                limit: { type: 'number', description: '最多几条，默认 5' },
              },
              required: ['query'],
              additionalProperties: false,
            },
            output: TEXT_OUT,
            execute: async (args) => {
              try {
                const rows = memes.search(String(args?.query || ''), Math.min(10, Number(args?.limit) || 5))
                if (!rows.length) return { text: '词典里没查到' }
                return {
                  text: rows
                    .map((r) => `【${r.title}】\n摘要：${clip(r.summary || '', 160)}\n用法：${clip(r.usage || '', 300)}`)
                    .join('\n\n'),
                }
              } catch (error) {
                return { text: `查词失败：${error?.message ?? error}` }
              }
            },
          },
          'meme_search',
        )
        return () => {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }, 'memory-core: meme search tool')

      ctx.effect(() => {
        const dispose = reg(
          {
            name: 'meme_feedback',
            description: '给梗词典留一条反馈（好用 / 不好用 / 缺什么）。',
            parameters: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '梗名' },
                verdict: { type: 'string', enum: ['good', 'bad', 'refine', 'missing'], description: '好用/不好用/要补充/缺条目' },
                note: { type: 'string', description: '补充说明，可空' },
              },
              required: ['title', 'verdict'],
              additionalProperties: false,
            },
            output: TEXT_OUT,
            execute: async (args) => {
              const ok = memes.feedback(args?.title, args?.verdict, args?.note)
              return { text: ok ? '记下了' : '没记上（词典不可写）' }
            },
          },
          'meme_feedback',
        )
        return () => {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }, 'memory-core: meme feedback tool')

      ctx.effect(() => {
        const dispose = reg(
          {
            name: 'meme_submit',
            description:
              '把一条梗的纠正提交到梗维基（社区共创）。只在用户明确同意后调用；需要先连好梗维基（要联系方式）。',
            parameters: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '梗名，要和词库标题完全一致' },
                addition: { type: 'string', description: '要补进词条的那段话' },
                reason: { type: 'string', description: '为什么补，1–2000 字' },
                section: { type: 'string', description: '加到哪个小节，默认「用法」' },
              },
              required: ['title', 'addition', 'reason'],
              additionalProperties: false,
            },
            output: TEXT_OUT,
            execute: async (args) => {
              const row = memes.row(String(args?.title || '').trim())
              if (!row) return { text: `词库里没有「${args?.title}」（标题要完全一致）` }
              if (!row.slug) return { text: '这条词条没有 slug（不是从站点同步来的），提交不了' }
              if (!site) return { text: '梗维基社区没初始化成功' }
              if (!site.status().connected) {
                return { text: '还没连梗维基：先在面板「梗词典」页填联系方式并点连接，再提交' }
              }
              const r = await site.submit({
                slug: row.slug,
                title: row.title,
                addition: args?.addition,
                reason: args?.reason,
                section: args?.section || '用法',
              })
              if (!r.ok) return { text: `没提交上：${r.error}` }
              return { text: `提交好了，待审核（请求号 ${r.requestId}）` }
            },
          },
          'meme_submit',
        )
        return () => {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }, 'memory-core: meme submit tool')
    }

    // ---- 定时任务手动触发（合并 persona-journal / persona-distill 的入口）
    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_daily',
          description:
            '手动跑一次“写日记 / 蒸馏人格”。平时自动跑（23:50 日记、04:10 蒸馏），这里用于补跑或测试。',
          parameters: {
            type: 'object',
            properties: {
              job: { type: 'string', enum: ['diary', 'distill'], description: '跑哪个任务' },
            },
            required: ['job'],
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const job = String(args?.job || 'diary')
              const day = dayOf(Date.now())
              const res =
                job === 'diary'
                  ? await runDiaryOnce(store, cfg)
                  : await runDistillOnce(store, cfg)
              if (!res.lines) {
                try {
                  store.metaSet(`job:${job}:${day}`, 'pending')
                } catch {
                  /* 忽略 */
                }
                return {
                  text:
                    'headless 没跑成（多半是缺 API key）。已标记为“今天待做”，下次对话我会提醒你/我自己写；你也可以直接用 memory_diary / memory_remember 手写。',
                }
              }
              try {
                store.metaSet(`job:${job}:${day}`, 'done')
              } catch {
                /* 忽略 */
              }
              return { text: `${job === 'diary' ? '日记' : '蒸馏'}跑完，新增 ${res.added} 条` }
            } catch (error) {
              return { text: `任务失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_daily',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: daily job tool')

    // ---- 设置（对话里改设置；有面板时也能用，双通道）
    ctx.effect(() => {
      const dispose = reg(
        {
          name: 'memory_admin',
          description:
            '查看或修改记忆设置（和面板等效的对话入口）。key 支持：enabled / injectCore / injectRecall / injectNudge / injectTodo / recallCueOnly / autoCapture / coreChars / recallChars / nudgeChars / importantMin / jobs.enabled / jobs.mode。value 留空表示只查看。',
          parameters: {
            type: 'object',
            properties: {
              key: { type: 'string', description: '设置项名' },
              value: { type: 'string', description: '新值（数字或 true/false）' },
            },
            additionalProperties: false,
          },
          output: TEXT_OUT,
          execute: async (args) => {
            try {
              const key = String(args?.key || '').trim()
              const value = String(args?.value ?? '').trim()
              const file = join(cfg.dataDir, 'config.json')
              let current = {}
              try {
                current = JSON.parse(readFileSync(file, 'utf8'))
              } catch {
                current = {}
              }
              if (!key) return { text: `当前设置：\n${JSON.stringify(cfg, null, 2)}` }
              if (!value) return { text: `${key} = ${JSON.stringify(getPath(cfg, key))}` }
              const parsed = /^(true|false)$/i.test(value)
                ? value.toLowerCase() === 'true'
                : /^-?\d+(\.\d+)?$/.test(value)
                  ? Number(value)
                  : value
              setPath(current, key, parsed)
              writeFileSyncSafe(file, JSON.stringify(current, null, 2))
              reload()
              return { text: `已设置 ${key} = ${JSON.stringify(parsed)}（写进 ${file}，热生效）` }
            } catch (error) {
              return { text: `设置失败：${error?.message ?? error}` }
            }
          },
        },
        'memory_admin',
      )
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: admin tool')
  }

  // ---------------------------------------------------------------- 会话开关命令 /memory on|off|status
  try {
    if (typeof ctx.inject !== 'function') throw new Error('没有 inject 服务')
    ctx.inject(['commands'], (cmdCtx) => {
      cmdCtx.effect(() => {
        const dispose = cmdCtx.commands.register({
          name: 'memory',
          description: '这段会话要不要用长期记忆：/memory on|off|status',
          handler: ({ agent, rawInput } = {}) => {
            const sid = sessionIdOf(agent?.session)
            const arg = String(rawInput || '').trim().toLowerCase()
            if (!sid) return { text: '拿不到会话 id，改不了' }
            if (arg.startsWith('off')) {
              gatedOff.add(sid)
              return { text: '这段会话不再注入、也不自动记（/memory on 恢复）' }
            }
            if (arg.startsWith('on')) {
              gatedOff.delete(sid)
              return { text: '这段会话恢复记忆' }
            }
            return {
              text: `这段会话：${gatedOff.has(sid) ? '已关闭' : '正常'}\n库里：${store.stats().facts} 条事实 / ${store.stats().diary} 条日记`,
            }
          },
        })
        return () => {
          try {
            dispose?.()
          } catch {
            /* 忽略 */
          }
        }
      }, 'memory-core: command')
    })
  } catch (error) {
    warn(`命令注册失败（不影响记忆）：${error?.message ?? error}`)
  }

  // ---------------------------------------------------------------- 运行时技能（合并 plugin-memory 的 skill）
  try {
    if (typeof ctx.skills?.register !== 'function') throw new Error('没有 skills 服务')
    ctx.effect(() => {
      let content = ''
      try {
        content = readFileSync(new URL('./skills/memory.md', import.meta.url), 'utf8')
      } catch {
        content = ''
      }
      if (!content) return () => {}
      const dispose = ctx.skills.register({
        name: 'memory',
        description:
          '长期记忆技能：按指引读写记忆库（记忆内核 / 日记 / 人格 / 梗词典），执行 remember / recall / forget / consolidate。',
        whenToUse:
          '用户说“记住/忘掉/你还记得”、学到关于主人或自身的持久偏好与决定、想回顾最近发生的事、要查梗、要体检或导出记忆时。',
        content,
        source: 'dsh-memcore',
        resourceBase: { kind: 'directory', path: cfg.dataDir },
      })
      return () => {
        try {
          dispose?.()
        } catch {
          /* 忽略 */
        }
      }
    }, 'memory-core: skill')
  } catch (error) {
    warn(`技能注册失败（不影响记忆）：${error?.message ?? error}`)
  }

  // ---------------------------------------------------------------- 定时任务：日记 / 蒸馏
  let disposeJobs = () => {}
  try {
    disposeJobs = startScheduler({
      cfg,
      store,
      log: (line) => ctx.logger?.info?.(`[memory-core] ${line}`),
    })
  } catch (error) {
    warn(`定时任务启动失败：${error?.message ?? error}`)
  }
  ctx.effect(() => disposeJobs, 'memory-core: jobs')

  // ---------------------------------------------------------------- 浏览器面板用的 HTTP 接口
  try {
    if (typeof ctx.inject !== 'function') throw new Error('没有 inject 服务')
    ctx.inject(['webServer', 'connection'], (webCtx) => {
      const reply = (res, code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(obj))
      }
      const bodyOf = async (req) => {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const text = Buffer.concat(chunks).toString('utf8')
        return text ? JSON.parse(text) : {}
      }
      // 所有面板接口先过信任栅栏：Host/Origin 校验 + 登录态校验，缺失服务时 fail-closed
      const rejected = createTrustFence(webCtx, { reply })
      const route = (path, handler) => {
        const guarded = async (req, res) => {
          if (rejected(req, res)) return
          return handler(req, res)
        }
        const dispose = webCtx.webServer.register({ kind: 'exact', path, handler: guarded })
        webCtx.effect(() => dispose, `memory-core route ${path}`)
      }
      const settingsOf = () => ({
        enabled: cfg.enabled,
        injectCore: cfg.injectCore,
        injectRecall: cfg.injectRecall,
        injectNudge: cfg.injectNudge,
        injectTodo: cfg.injectTodo,
        injectMemes: cfg.injectMemes,
        injectMindGraph: cfg.injectMindGraph,
        memesTone: cfg.memesTone,
        memesToneDegree: cfg.memesToneDegree,
        memesPick: cfg.memesPick,
        memesPickEvery: cfg.memesPickEvery,
        memesPickCount: cfg.memesPickCount,
        memesPickMinDegree: cfg.memesPickMinDegree,
        memesPickFallback: cfg.memesPickFallback,
        memesPickAvoid: cfg.memesPickAvoid,
        recallCueOnly: cfg.recallCueOnly,
        autoCapture: cfg.autoCapture,
        chatlog: cfg.chatlog,
        chatlogMode: cfg.chatlogMode,
        chatlogGroups: Array.isArray(cfg.chatlogGroups) ? cfg.chatlogGroups : String(cfg.chatlogGroups || '').split(/[\n,，]/).map((s) => s.trim()).filter(Boolean),
        coreChars: cfg.coreChars,
        recallChars: cfg.recallChars,
        nudgeChars: cfg.nudgeChars,
        importantMin: cfg.importantMin,
        jobs: { enabled: cfg.jobs.enabled, diaryAt: cfg.jobs.diaryAt, distillAt: cfg.jobs.distillAt, mode: cfg.jobs.mode },
        dataDir: cfg.dataDir,
      })

      route('/api/memory-core/state', async (req, res) => {
        try {
          reload()
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          return reply(res, 200, {
            stats: store.stats(),
            settings: settingsOf(),
            insights: insights(store, memes),
            checkup: checkup(store, { dataDir: cfg.dataDir, memes, jobs: cfg.jobs }),
            memes: memes ? { ok: memes.ok, count: memes.count() } : { ok: false, count: 0 },
            logs: safeJobLog(cfg.dataDir),
          })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/facts', async (req, res) => {
        try {
          reload()
          const url = new URL(req.url || '', 'http://x')
          const q = String(url.searchParams.get('q') || '').trim()
          const limit = Math.min(200, Number(url.searchParams.get('limit')) || 30)
          const rows = q ? store.recall(q, limit) : store.recent(limit, 0)
          return reply(res, 200, {
            rows: rows.map((r) => ({
              id: r.id,
              ts: r.ts,
              day: dayOf(r.ts),
              kind: r.kind,
              text: r.text,
              tags: r.tags,
              subject: r.subject,
              importance: r.importance,
              used: r.used_count,
            })),
          })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/remember', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const result = store.addFact({
            text: body.text,
            kind: String(body.kind || 'fact'),
            tags: String(body.tags || ''),
            subject: String(body.subject || ''),
            source: 'panel',
            importance: Number(body.importance ?? 0.6),
          })
          return reply(res, 200, result)
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/forget', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const n = store.forget({ id: body.id, text: body.text, tag: body.tag })
          return reply(res, 200, { removed: n })
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      // 心情：只读 dsh-dfy-mood 落盘的状态文件，不参与记忆读写
      const ownerQQOf = () => {
        try {
          const home = process.env.DSH_HOME || join(homedir(), '.dsh')
          const files = [
            join(home, 'profiles', 'desktop', 'cordis.patch.yml'),
            join(home, 'profiles', 'desktop', 'cordis.yml'),
          ]
          for (const f of files) {
            let text = ''
            try {
              text = readFileSync(f, 'utf8')
            } catch {
              continue
            }
            const lines = text.split(/\r?\n/)
            for (let i = 0; i < lines.length; i++) {
              if (!/adminUsers\s*:/.test(lines[i])) continue
              const ids = []
              const inline = lines[i].replace(/^.*?adminUsers\s*:/, '').trim()
              if (inline) {
                for (const part of inline.replace(/^\[|\]$/g, '').split(',')) {
                  const v = part.trim().replace(/^["']|["']$/g, '')
                  if (/^\d+$/.test(v)) ids.push(v)
                }
              }
              for (let j = i + 1; j < lines.length; j++) {
                const hit = lines[j].match(/^\s*-\s*["']?(\d+)["']?\s*$/)
                if (!hit) break
                ids.push(hit[1])
              }
              if (ids.length) return ids[0]
            }
          }
        } catch {
          /* 读不到就当没有 */
        }
        return ''
      }
      route('/api/memory-core/mood', async (req, res) => {
        try {
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          const home = process.env.DSH_HOME || join(homedir(), '.dsh')
          const file = join(home, 'dfy-mood', 'mood-state.json')
          let raw = null
          try {
            raw = JSON.parse(readFileSync(file, 'utf8'))
          } catch {
            return reply(res, 200, { ok: false, file, reason: '还没有心情数据：情绪插件要收到第一条 QQ 消息才会生成这个文件。', sessions: [] })
          }
          const states = raw && raw.states && typeof raw.states === 'object' ? raw.states : {}
          const sessions = Object.entries(states)
            .map(([key, s]) => ({
              key,
              qq: String(s?.key || key).replace(/^qq:/, ''),
              label: String(s?.label || ''),
              valence: Number(s?.valence ?? 0),
              arousal: Number(s?.arousal ?? 0),
              energy: Number(s?.energy ?? 0),
              intimacy: Number(s?.intimacy ?? 0),
              jealousy: Number(s?.jealousy ?? 0),
              enabled: s?.enabled !== false,
              updated_at: Number(s?.updated_at || 0),
              last_interact_at: Number(s?.last_interact_at || 0),
              last_reason: String(s?.last_reason || ''),
              last_kind: String(s?.last_kind || ''),
            }))
            .sort((a, b) => b.updated_at - a.updated_at)
          return reply(res, 200, { ok: true, file, owner: ownerQQOf(), saved_at: Number(raw?.saved_at || 0), version: raw?.version ?? null, sessions })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/config', async (req, res) => {
        try {
          reload()
          if (req.method === 'GET') return reply(res, 200, settingsOf())
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const patch = await bodyOf(req)
          const file = join(cfg.dataDir, 'config.json')
          let current = {}
          try {
            current = JSON.parse(readFileSync(file, 'utf8'))
          } catch {
            current = {}
          }
          for (const [k, v] of Object.entries(patch || {})) {
            if (k === 'jobs' && v && typeof v === 'object') {
              current.jobs = { ...(current.jobs || {}), ...v }
            } else {
              current[k] = v
            }
          }
          writeFileSync(file, JSON.stringify(current, null, 2), 'utf8')
          reload()
          return reply(res, 200, { ok: true, settings: settingsOf() })
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/graph', async (req, res) => {
        try {
          return reply(res, 200, exportGraph(store))
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes', async (req, res) => {
        try {
          const url = new URL(req.url || '', 'http://x')
          const q = String(url.searchParams.get('q') || '').trim()
          const limit = Math.min(30, Number(url.searchParams.get('limit')) || 10)
          if (!memes?.ok) return reply(res, 200, { ok: false, rows: [] })
          if (!q) return reply(res, 200, { ok: true, count: memes.count(), rows: [] })
          return reply(res, 200, { ok: true, count: memes.count(), rows: memes.search(q, limit) })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes/feedback', async (req, res) => {
        try {
          const url = new URL(req.url || '', 'http://x')
          if (req.method === 'GET') {
            return reply(res, 200, { rows: memes?.recentFeedback ? memes.recentFeedback(10) : [] })
          }
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const title = String(body.title || '').trim()
          if (!title) return reply(res, 400, { error: '缺少 title' })
          const verdict = String(body.verdict || 'good')
          const note = String(body.note || '').slice(0, 500)
          const ok = memes?.feedback ? memes.feedback(title, verdict, note) : false
          return reply(res, 200, { ok, title, verdict })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes/update', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          if (!memes?.ok) return reply(res, 200, { ok: false, error: '梗词典没启用' })
          const body = await bodyOf(req)
          const title = String(body.title || '').trim()
          if (!title) return reply(res, 400, { ok: false, error: '缺少 title' })
          const r = memes.updateRow(title, {
            summary: body.summary,
            usage: body.usage,
            tags: body.tags,
            origin: body.origin,
            other: body.other,
            aliases: body.aliases,
          })
          return reply(res, r.ok ? 200 : 400, r)
        } catch (error) {
          return reply(res, 500, { ok: false, error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes/site', async (req, res) => {
        try {
          if (!site) return reply(res, 200, { ok: false, connected: false, error: '梗词典没启用' })
          return reply(res, 200, { ok: true, ...site.status(), contact: String(cfg.memesContact || '') })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes/connect', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          if (!site) return reply(res, 200, { ok: false, error: '梗词典没启用' })
          const body = await bodyOf(req)
          const contact = String(body.contact || cfg.memesContact || '').trim()
          const nickname = String(body.nickname || '大肥鱼').trim()
          if (!contact) return reply(res, 400, { ok: false, error: '缺联系方式' })
          const r = await site.connect(contact, nickname)
          if (r.ok) {
            try {
              const file = join(cfg.dataDir, 'config.json')
              let cur = {}
              try {
                cur = JSON.parse(readFileSync(file, 'utf8'))
              } catch {
                cur = {}
              }
              writeFileSync(file, JSON.stringify({ ...cur, memesContact: contact }, null, 2), 'utf8')
            } catch {
              /* 存不下也不影响本次连接 */
            }
          }
          return reply(res, r.ok ? 200 : 502, { ok: r.ok, ...r })
        } catch (error) {
          return reply(res, 500, { ok: false, error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/memes/sync', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          if (!memes?.ok) return reply(res, 200, { ok: false, error: '梗词典没启用' })
          const run = join(dirname(fileURLToPath(import.meta.url)), 'scripts', 'sync-memes.mjs')
          if (!existsSync(run)) return reply(res, 200, { ok: false, error: '找不到 scripts/sync-memes.mjs' })
          const log = join(cfg.dataDir, 'memes-sync.log')
          writeFileSync(log, `[${new Date().toISOString()}] 开始同步\n`, 'utf8')
          const child = spawn(process.execPath, [run, '--dir', cfg.dataDir, '--pages', '5', '--page-size', '5'], {
            detached: true,
            stdio: ['ignore', 'ignore', 'ignore'],
            windowsHide: true,
          })
          child.unref()
          return reply(res, 200, { ok: true, started: true, log, text: '已在后台开始同步（站点慢，单页要二三十秒，跑完看 memes-sync.log）' })
        } catch (error) {
          return reply(res, 500, { ok: false, error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/consolidate', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const s = store.stats()
          const out = store.exportMarkdown()
          let size = 0
          try {
            size = statSync(out).size
          } catch {
            size = 0
          }
          return reply(res, 200, {
            ok: true,
            stats: s,
            path: out,
            bytes: size,
            text: `事实 ${s.facts} 条、日记 ${s.diary} 条、人格 ${s.persona} 条；已导出 ${out}（${(size / 1024).toFixed(0)} KB）`,
          })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/sync', async (req, res) => {
        try {
          reload()
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const report = ingestExternal(store)
          return reply(res, 200, {
            ok: true,
            ...report,
            stats: store.stats(),
            text: `汇入完成：事实 +${report.facts}（重复 ${report.factsDup}），日记 +${report.diary}（重复 ${report.diaryDup}），人格 +${report.persona}，人设卡 +${report.personaCards}`,
          })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/diary', async (req, res) => {
        try {
          reload()
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          const url = new URL(req.url || '', 'http://x')
          const limit = Math.min(200, Number(url.searchParams.get('limit')) || 30)
          const rows = store.recentDiary(limit)
          return reply(res, 200, {
            rows: rows.map((r) => ({ id: r.id, ts: r.ts, day: r.day, text: r.text, tags: r.tags })),
          })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/persona', async (req, res) => {
        try {
          reload()
          if (req.method === 'GET') {
            const url = new URL(req.url || '', 'http://x')
            const limit = Math.min(100, Number(url.searchParams.get('limit')) || 20)
            const rows = store.allPersona(limit)
            return reply(res, 200, { rows: rows.map((r) => ({ key: r.key, value: r.value, ts: r.ts })) })
          }
          if (req.method !== 'POST' && req.method !== 'DELETE') return reply(res, 405, { error: 'method not allowed' })
          // 面板写入人设：直接落到 persona 表，下一次组装 system prompt 就生效（buildPersona 读的是这张表）
          const body = await bodyOf(req)
          const key = String(body.key ?? '').trim()
          const action = String(body.action || (req.method === 'DELETE' ? 'delete' : 'set'))
          if (!key) return reply(res, 400, { error: 'key 不能为空' })
          if (key.length > 48) return reply(res, 400, { error: 'key 最长 48 个字符' })
          if (!/^[\p{L}\p{N}_:.\-]+$/u.test(key)) return reply(res, 400, { error: 'key 只能用文字、数字和 _ : . -' })
          if (action === 'delete') {
            if (typeof store.deletePersona === 'function') store.deletePersona(key)
            else store.setPersona(key, '')
            writePersonaMirror()
            return reply(res, 200, { ok: true, key })
          }
          const value = String(body.value ?? '')
          if (!value.trim()) return reply(res, 400, { error: '内容不能为空' })
          if (value.length > 8000) return reply(res, 400, { error: '内容最长 8000 字' })
          store.setPersona(key, value)
          writePersonaMirror()
          return reply(res, 200, { ok: true, key, chars: value.length })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/export', async (req, res) => {
        try {
          reload()
          if (req.method !== 'GET') return reply(res, 405, { error: 'method not allowed' })
          const out = store.exportMarkdown()
          let text = ''
          try {
            text = readFileSync(out, 'utf8')
          } catch {
            text = ''
          }
          return reply(res, 200, { markdown: text, path: out })
        } catch (error) {
          return reply(res, 500, { error: error?.message ?? String(error) })
        }
      })

      route('/api/memory-core/jobs', async (req, res) => {
        try {
          if (req.method !== 'POST') return reply(res, 405, { error: 'method not allowed' })
          const body = await bodyOf(req)
          const job = String(body.job || 'diary')
          const mode = String(body.mode || cfg.jobs.mode || 'remind')
          if (mode === 'remind') {
            const day = dayOf(Date.now())
            store.metaSet(`job:${job}:${day}`, 'pending')
            return reply(res, 200, { job, mode, marked: true })
          }
          const res2 = job === 'diary' ? await runDiaryOnce(store, cfg) : await runDistillOnce(store, cfg)
          return reply(res, 200, { job, mode, added: res2.added, lines: res2.lines })
        } catch (error) {
          return reply(res, 400, { error: error?.message ?? String(error) })
        }
      })
      ctx.logger?.info?.('[memory-core] 面板接口已挂：/api/memory-core/*')
    })
  } catch (error) {
    warn(`面板接口注册失败（前端会空一块）：${error?.message ?? error}`)
  }
}

/** 读最近几条定时任务日志（面板上用）。 */
function safeJobLog(dataDir, limit = 8) {
  try {
    const text = readFileSync(join(dataDir, 'jobs.log'), 'utf8')
    return text.trim().split('\n').slice(-limit)
  } catch {
    return []
  }
}

function getPath(obj, path) {
  return String(path)
    .split('.')
    .reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj)
}

function setPath(obj, path, value) {
  const keys = String(path).split('.')
  let cur = obj
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (!cur[keys[i]] || typeof cur[keys[i]] !== 'object') cur[keys[i]] = {}
    cur = cur[keys[i]]
  }
  cur[keys[keys.length - 1]] = value
}

function writeFileSyncSafe(file, text) {
  writeFileSync(file, text, 'utf8')
}







