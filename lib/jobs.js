/**
 * 定时任务（合并自 dsh-persona-memory 的 persona-distill / persona-journal）。
 *
 * 旧插件每天 04:10 蒸馏人格、23:50 写日记，靠的是 spawn 一个 headless DS 会话，
 * 把 QQ 日志喂给模型。这里把同一套动作搬进来：
 *   - 找 CLI：桌面版走 app.asar 里的 desktop-host/cli.js（旧插件实测有效的路径），
 *     普通 node 环境走 DSH_BIN 或 @deepseek-ai/dsh 的 bin.js；
 *   - 起会话：ELECTRON_RUN_AS_NODE=1 + --expose-internals；
 *   - 收结果：把模型输出的「- 」开头行写进 diary 表；蒸馏结果写进 facts（kind=insight）。
 *
 * 所有失败都不抛，只写日志。定时器在插件卸载时统一清掉。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, appendFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { clip, dayOf } from './text.js'
import { renderChat } from './chatlog.js'

function scanForDsh(dir, depth, budget) {
  if (depth > 7 || budget.n > 4000) return ''
  let ents = []
  try {
    ents = readdirSync(dir, { withFileTypes: true })
  } catch {
    return ''
  }
  for (const d of ents) {
    if (!d.isDirectory()) continue
    if (++budget.n > 4000) return ''
    const p = join(dir, d.name)
    if (d.name === 'dsh' && existsSync(join(p, 'lib', 'bin.js'))) return join(p, 'lib', 'bin.js')
    const hit = scanForDsh(p, depth + 1, budget)
    if (hit) return hit
  }
  return ''
}

function desktopHostCli() {
  const roots = []
  try {
    if (process.resourcesPath) roots.push(process.resourcesPath)
    roots.push(join(dirname(process.execPath), 'resources'))
  } catch {
    /* 拿不到就算了 */
  }
  for (const root of roots) {
    if (!root || !existsSync(root)) continue
    if (!existsSync(join(root, 'app.asar'))) continue
    return join(root, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  }
  return ''
}

function findCli() {
  const explicit = String(process.env.DSH_BIN || '').trim()
  if (explicit) return explicit
  const hosted = desktopHostCli()
  if (hosted) return hosted
  const candidates = [
    join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    join(process.env.ProgramFiles || '', 'nodejs', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  ].filter((p) => p && existsSync(p))
  if (candidates.length) return candidates[0]
  for (const root of [process.resourcesPath, join(dirname(process.execPath), 'resources')]) {
    if (root && existsSync(root)) {
      const hit = scanForDsh(root, 0, { n: 0 })
      if (hit) return hit
    }
  }
  return ''
}

/** 组装一条 headless 命令；找不到 CLI 返回 null。 */
export function headlessCommand({ overlay = '', prompt = '', profile = 'headless' } = {}) {
  const cli = findCli()
  if (!cli) return null
  const isElectron = Boolean(process.versions.electron)
  const args = []
  if (isElectron) args.push('--expose-internals')
  args.push(cli, profile)
  if (overlay) args.push('--patch', overlay)
  args.push(prompt)
  return {
    command: process.execPath,
    args,
    env: isElectron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
  }
}

/** 跑一次 headless 会话，返回 stdout（失败返回空串）。 */
export function runHeadless(prompt, { timeout = 240000, overlay = '' } = {}) {
  return new Promise((resolve) => {
    const cmd = headlessCommand({ prompt, overlay })
    if (!cmd) {
      resolve('')
      return
    }
    let out = ''
    let finished = false
    let child
    try {
      child = spawn(cmd.command, cmd.args, {
        env: { ...process.env, ...cmd.env },
        windowsHide: true,
      })
    } catch {
      resolve('')
      return
    }
    const timer = setTimeout(() => {
      if (finished) return
      finished = true
      try {
        child.kill()
      } catch {
        /* 忽略 */
      }
      resolve(out)
    }, timeout)
    child.stdout?.on('data', (b) => {
      out += String(b)
      if (out.length > 200000) out = out.slice(-100000)
    })
    child.stderr?.on('data', () => {})
    child.on('error', () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve('')
    })
    child.on('close', () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve(out)
    })
  })
}

/** 把模型输出里的「- 」条目抽出来。 */
function bulletsOf(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[-*·]\s+\S/.test(l))
    .map((l) => l.replace(/^[-*·]\s+/, '').trim())
    .filter((l) => l.length >= 8)
}

/** 取当天聊天日志的可读尾巴，给模型当素材。 */
export function chatMaterials(dir, maxChars = 3500) {
  const name = `snowluma-${dayOf()}.log`
  const file = join(dir, name)
  if (!existsSync(file)) return ''
  try {
    const text = readFileSync(file, 'utf8')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/\r/g, '')
    const lines = text
      .split('\n')
      .filter((l) => l.trim() && !/\[(debug|trace)\]/.test(l))
      .slice(-160)
    return clip(lines.join('\n'), maxChars)
  } catch {
    return ''
  }
}

/**
 * 日记素材（首选）：直接从记忆库里的聊天记录取。
 * 日志通常只有运行信息，真正有内容的对话在 chat 表里。
 */
export function chatMaterialsFromStore(store, maxChars = 3500) {
  try {
    const today = dayOf(Date.now())
    const rows = store.chatOfDay(today, 300)
    if (rows.length) return renderChat(rows, { maxChars })
    const recent = store.recentChat(120)
    if (!recent.length) return ''
    return renderChat(recent.slice().reverse(), { maxChars })
  } catch {
    return ''
  }
}

/** 今天的日记素材：最近事实 + 当天聊天。 */
function diaryPrompt(store, cfg, materials) {
  const facts = store
    .recent(10, 3)
    .map((f) => `- ${clip(f.text, 120)}`)
    .join('\n')
  return [
    '你是记忆内核的日记任务，只做一件事：为今天写 3~5 条日记。',
    '要求：第一人称、具体、有细节或心情；每条一行，以「- 」开头；不要罗列任务，不要汇报工作，不要加标题。',
    facts ? `最近三天记下的事：\n${facts}` : '',
    materials ? `今天从聊天记录里摘到的片段：\n${materials}` : '',
    '只输出这 3~5 行，不要任何解释。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 蒸馏素材：近一周日记 + 高重要事实。 */
function distillPrompt(store) {
  const diary = store
    .recentDiary(7)
    .map((d) => `[${d.day}] ${clip(d.text, 260)}`)
    .join('\n')
  const facts = store
    .important(8, 0.85)
    .map((f) => `- ${clip(f.text, 140)}`)
    .join('\n')
  return [
    '你是记忆内核的人格蒸馏任务。把下面材料里「反复出现的偏好、态度、关系变化」提炼成 3~5 条长期观察。',
    '要求：每条一行，以「- 」开头，写成陈述句（例如「主人对 X 的耐心在下降」），不要写建议，不要复述原话，不要加标题。',
    diary ? `近一周日记：\n${diary}` : '',
    facts ? `高重要事实：\n${facts}` : '',
    '只输出这 3~5 行。',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 跑一次写日记，返回新增条数。定时器和手动工具共用这一份。 */
export async function runDiaryOnce(store, cfg) {
  const logDir = cfg.jobs?.snowlumaLogDir || join(process.env.USERPROFILE || '', 'SnowLuma', 'app', 'logs')
  const materials = chatMaterialsFromStore(store) || chatMaterials(logDir)
  const out = await runHeadless(diaryPrompt(store, cfg, materials), {
    timeout: cfg.jobs?.timeoutMs || 240000,
  })
  const lines = bulletsOf(out)
  let added = 0
  for (const line of lines.slice(0, 6)) {
    const res = store.addDiary({ text: line, day: dayOf(), tags: 'auto:diary' })
    if (res.ok) added += 1
  }
  return { added, lines: lines.length, materials: Boolean(materials) }
}

/** 跑一次人格蒸馏，返回新增条数。 */
export async function runDistillOnce(store, cfg) {
  const out = await runHeadless(distillPrompt(store), {
    timeout: cfg.jobs?.timeoutMs || 240000,
  })
  const lines = bulletsOf(out)
  let added = 0
  const picked = []
  for (const line of lines.slice(0, 6)) {
    const res = store.addFact({
      text: line,
      kind: 'insight',
      tags: 'auto:distill',
      subject: '本鱼',
      source: 'job:distill',
      importance: 0.8,
    })
    if (res.ok) {
      added += 1
      picked.push(line)
    }
  }
  return { added, lines: lines.length, picked }
}

/**
 * 启动定时器。返回 dispose 函数。
 * cfg.jobs: { enabled, diaryAt, distillAt, snowlumaLogDir, timeoutMs }
 */
export function startScheduler({ cfg, store, log = () => {}, onInsight = () => {} }) {
  const jobs = cfg.jobs || {}
  const timers = []

  const logFile = join(cfg.dataDir, 'jobs.log')
  const note = (msg) => {
    const line = `[${new Date().toLocaleString('zh-CN')}] ${msg}`
    try {
      appendFileSync(logFile, line + '\n', 'utf8')
    } catch {
      /* 写不了就算了 */
    }
    log(line)
  }

  note(jobs.enabled ? '插件已加载，定时任务准备挂载' : '插件已加载（定时任务关闭）')
  if (!jobs.enabled) return () => {}

  const mode = String(jobs.mode || 'remind')
  if (mode === 'remind') note('运行模式：remind（到点只留待办，由对话里的模型自己写）')

  const runDiary = async () => {
    const stamp = `job:diary:${dayOf()}`
    const state = store.metaGet(stamp)
    if (state && state !== 'pending') return
    if (mode === 'remind') {
      if (!state) {
        store.metaSet(stamp, 'pending')
        note('到了写日记的点：已标记今天待写，下次对话会提醒模型自己写')
      }
      return
    }
    const { added, lines } = await runDiaryOnce(store, cfg)
    if (!lines) {
      note('日记任务没有拿到可用输出，跳过')
      return
    }
    store.metaSet(stamp, String(added))
    note(`日记任务完成，新增 ${added} 条`)
  }

  const runDistill = async () => {
    const stamp = `job:distill:${dayOf()}`
    const state = store.metaGet(stamp)
    if (state && state !== 'pending') return
    if (mode === 'remind') {
      if (!state) {
        store.metaSet(stamp, 'pending')
        note('到了蒸馏的点：已标记今天待做，下次对话会提醒模型自己提炼')
      }
      return
    }
    const { added, picked } = await runDistillOnce(store, cfg)
    if (!picked.length) {
      note('蒸馏任务没有拿到可用输出，跳过')
      return
    }
    for (const line of picked) onInsight(line)
    store.metaSet(stamp, String(added))
    note(`蒸馏任务完成，新增 ${added} 条长期观察`)
  }

  const scheduleAt = (hhmm, fn, label) => {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/)
    if (!m) return
    const hour = Number(m[1])
    const minute = Number(m[2])
    const tick = () => {
      const now = new Date()
      const next = new Date(now)
      next.setHours(hour, minute, 0, 0)
      if (next <= now) next.setDate(next.getDate() + 1)
      const delay = Math.max(1000, next.getTime() - now.getTime())
      const t = setTimeout(() => {
        Promise.resolve()
          .then(fn)
          .catch((e) => note(`${label} 出错：${e?.message ?? e}`))
        tick()
      }, delay)
      if (t.unref) t.unref()
      timers.push(t)
    }
    tick()
  }

  scheduleAt(jobs.diaryAt || '23:50', runDiary, '日记')
  scheduleAt(jobs.distillAt || '04:10', runDistill, '蒸馏')
  note('定时任务已挂上')

  return () => {
    for (const t of timers) {
      try {
        clearTimeout(t)
      } catch {
        /* 忽略 */
      }
    }
    timers.length = 0
  }
}

