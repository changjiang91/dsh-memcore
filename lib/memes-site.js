/**
 * 梗维基社区协作（合并 dsh-memewiki 的「提交纠正」）。
 *
 * 词条本身来自 cnmeme.wiki 的公开接口；要往上提交修改，得先拿一个 90 天的凭证：
 * 用联系方式和昵称换 token，存在 <dataDir>/memes-site.json 里，不往代码里写死。
 * 站点在本机很慢（单次 20–30 秒），所以超时给到 45 秒，失败只返回话，不抛异常。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const API = 'https://cnmeme.wiki/api/v1'
const ROOT = API + '/integrations'
const UA = { 'user-agent': 'dsh-memcore/0.1' }

const decode = (s) =>
  String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")

function inlineMd(t) {
  return decode(
    String(t || '')
      .replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**')
      .replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**')
      .replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*')
      .replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  ).trim()
}

/** 站点的 content_html 转 Markdown：标题、段落、列表、引用、加粗、链接够用就行 */
export function htmlToMd(html) {
  let s = String(html || '')
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n, t) => `\n${'#'.repeat(Number(n))} ${inlineMd(t)}\n\n`)
  s = s.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, t) => `\n> ${inlineMd(t).replace(/\n/g, '\n> ')}\n\n`)
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, t) => `- ${inlineMd(t)}\n`)
  s = s.replace(/<\/?(ul|ol)[^>]*>/gi, '\n')
  s = s.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_m, t) => `${inlineMd(t)}\n\n`)
  s = s.replace(/<[^>]+>/g, '')
  return decode(s).replace(/\n{3,}/g, '\n\n').trim()
}

/** 在指定小节末尾追加一段；没有这个小节就新建 */
export function appendSection(md, section, addition) {
  const name = String(section || '用法').trim() || '用法'
  const body = String(addition || '').trim()
  const lines = String(md || '').split('\n')
  const start = lines.findIndex((l) => new RegExp(`^#{1,6}\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`).test(l.trim()))
  if (start < 0) return `${md.trim()}\n\n## ${name}\n\n${body}`.trim()
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,6}\s+/.test(lines[i])) {
      end = i
      break
    }
  }
  const head = lines.slice(0, end).join('\n').replace(/\s+$/, '')
  const tail = lines.slice(end).join('\n')
  return `${head}\n\n${body}${tail ? `\n\n${tail}` : ''}`.trim()
}

export class MemeSite {
  constructor(dir) {
    this.dir = dir
    this.file = join(dir, 'memes-site.json')
    this.state = { instanceId: '', token: '', expiresAt: '', records: [] }
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        if (raw && typeof raw === 'object') this.state = { ...this.state, ...raw }
      }
    } catch {
      /* 坏文件就当没连过 */
    }
    if (!this.state.instanceId) {
      this.state.instanceId = 'dsh-' + Math.random().toString(36).slice(2, 10)
      this.save()
    }
  }

  save() {
    try {
      writeFileSync(this.file, JSON.stringify(this.state, null, 2), 'utf8')
    } catch {
      /* 忽略 */
    }
  }

  status() {
    const alive = this.state.token && (!this.state.expiresAt || new Date(this.state.expiresAt).getTime() > Date.now())
    return { connected: Boolean(alive), expiresAt: this.state.expiresAt, records: this.state.records.slice(0, 10) }
  }

  async req(path, init = {}) {
    try {
      const r = await fetch(ROOT + path, {
        ...init,
        headers: { ...UA, ...(init.headers || {}) },
        signal: AbortSignal.timeout(45000),
      })
      let data = null
      try {
        data = await r.json()
      } catch {
        /* 非 JSON */
      }
      return { status: r.status, data }
    } catch (error) {
      return { status: 0, data: null, error: error?.message || '网络不通' }
    }
  }

  async connect(contact, nickname) {
    const c = String(contact || '').trim()
    if (!c) return { ok: false, error: '要先有联系方式才能领凭证（只用于认领，不公开）' }
    const r = await this.req('/clients', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'dsh',
        client_id: this.state.instanceId,
        name: String(nickname || '大肥鱼').trim().slice(0, 100) || '大肥鱼',
        contact: c.slice(0, 200),
        plugin_name: 'dsh-memcore',
        plugin_version: '0.1.8',
        homepage: 'https://github.com/changjiang91/dsh-memcore',
      }),
    })
    if (r.status !== 201 || !r.data?.token) {
      return { ok: false, error: `领凭证失败：${r.error || r.data?.detail || `HTTP ${r.status}`}` }
    }
    this.state.token = r.data.token
    this.state.clientId = r.data.client_id || this.state.instanceId
    this.state.expiresAt = r.data.expires_at || ''
    this.save()
    return { ok: true, expiresAt: this.state.expiresAt }
  }

  async entry(slug) {
    try {
      const r = await fetch(`${API}/public/memes/${encodeURIComponent(slug)}`, {
        headers: UA,
        signal: AbortSignal.timeout(45000),
      })
      if (!r.ok) return null
      const d = await r.json()
      return d?.item || d || null
    } catch {
      return null
    }
  }

  /** 提交一条纠正：只给「要加的这段」，原文现场拉、拼好再提交 */
  async submit({ slug, title, reason, addition, contentMd, section }) {
    if (!this.status().connected) return { ok: false, error: '还没连梗维基（先用联系方式领凭证）' }
    if (!reason) return { ok: false, error: '缺理由' }
    if (!addition && !contentMd) return { ok: false, error: '缺要补的内容' }

    let body = String(contentMd || '').trim()
    if (!body) {
      const item = await this.entry(slug)
      if (!item?.content_html) return { ok: false, error: '拉不到站点原文，没法在原文上追加（可以稍后再试）' }
      body = appendSection(htmlToMd(item.content_html), section || '用法', addition)
    }

    const r = await this.req('/entry-requests', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.state.token}`,
        'idempotency-key': `dsh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      },
      body: JSON.stringify({ kind: 'edit', entry_slug: slug, changes: { content_md: body.slice(0, 20000) }, reason: String(reason).slice(0, 2000) }),
    })
    if (r.status === 401) {
      this.state.token = ''
      this.save()
      return { ok: false, error: '凭证过期了，重新领一个' }
    }
    if (r.status !== 202 || !r.data) {
      return { ok: false, error: `提交失败：${r.error || r.data?.detail || `HTTP ${r.status}`}` }
    }
    const rec = { at: new Date().toISOString(), title: title || slug, requestId: r.data.request_id, status: r.data.status }
    this.state.records = [rec, ...this.state.records].slice(0, 50)
    this.save()
    return { ok: true, requestId: rec.requestId, status: rec.status }
  }
}
