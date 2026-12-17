/**
 * 识海注入（合并 dsh-mind-graph）。
 *
 * 数据在 <DSH_HOME>\dsd\dsh-data\state\mind_graph.json，由 tools\memory.py 维护；
 * 这里按当前这句话去 render 一段最相关的旧事，塞进提示词。脚本不存在、超时、没数据都静默返回空串。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 本机私有路径不写进源码（发 npm 时全世界都能看到）。
 * 默认按通用位置推导；本机要指定，就写进 ~/.dsh/memory-core.local.json（该文件不随包发布）。
 */
const HOME = process.env.USERPROFILE || os.homedir()

function readLocalOverride() {
  const f = path.join(HOME, '.dsh', 'memory-core.local.json')
  if (!existsSync(f)) return {}
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return {}
  }
}

const LOCAL = readLocalOverride()

export const DEFAULTS = {
  enabled: true,
  python:
    LOCAL.python ||
    process.env.DSH_PYTHON ||
    path.join(HOME, '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe'),
  script: LOCAL.script || process.env.DSH_MIND_SCRIPT || path.join(HOME, '.dsh', 'dsh-data', 'tools', 'memory.py'),
  maxChars: 600,
  timeoutMs: 4000,
  cacheMs: 20000,
}

export const HEADER = '【识海 · 想起的旧事（仅供提醒，别当成刚发生的事实）】'

export class MindGraph {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts }
    this.cache = null
    this.ready = existsSync(this.opts.python) && existsSync(this.opts.script)
  }

  /** 按这句话召回；同一句在 cacheMs 内复用，避免每轮都起一次 python。 */
  render(query) {
    const q = String(query || '').trim().slice(0, 400)
    if (!this.ready || !q || !this.opts.enabled) return ''
    const now = Date.now()
    if (this.cache && this.cache.q === q && now - this.cache.at < this.opts.cacheMs) return this.cache.text
    let text = ''
    try {
      const raw = execFileSync(this.opts.python, [this.opts.script, 'render', q], {
        encoding: 'utf8',
        timeout: this.opts.timeoutMs,
        windowsHide: true,
        maxBuffer: 1 << 20,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      }).trim()
      if (raw.length > 3) {
        text = raw.length > this.opts.maxChars ? raw.slice(0, this.opts.maxChars) + '…' : raw
        text = `${HEADER}\n${text}\n（只在对题时当背景提一句，别当成刚发生的事。）`
      }
    } catch {
      text = ''
    }
    this.cache = { q, at: now, text }
    return text
  }

  stats() {
    return { ready: this.ready, python: this.opts.python, script: this.opts.script }
  }
}
