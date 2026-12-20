/**
 * 聊天记录读取器
 * ============================================================================
 * 从 SnowLuma（QQ 协议端）的消息库里把对话读出来，供记忆内核使用。
 *
 * 为什么要有这个模块：
 *   以前记忆只从 md 笔记和 SnowLuma 的文本日志里取料，而日志里通常只有
 *   “SnowLuma starting”这类运行信息，一条对话都没有。结果就是——模型发出的
 *   每句话虽然都躺在消息库里，记忆内核却从来没读过，于是“说完就忘”。
 *
 * 数据来源（只读，绝不写回）：
 *   <SnowLuma>/app/data/<QQ号>/messages.db   SQLite，表 messages
 *
 * 表结构要点：
 *   - data 是 OneBot 事件 JSON 文本
 *   - timestamp 是「秒」，不是毫秒
 *   - 群聊：data.self_id 是机器人自己，data.user_id 是发言人
 *   - 私聊：private_direction = 0 收到 / 1 发出
 *
 * 全程容错：任何一条解析失败就跳过，不抛异常，不打断调用方。
 * ============================================================================
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

/** 单条消息正文的上限，太长会拖累提示词，也没必要。 */
const MAX_TEXT = 400

/**
 * 找 SnowLuma 的消息库。
 * 传了明确路径就用明确的；否则在 data 目录下按子目录扫，取最近改动的那个。
 */
export function discoverChatDb(explicit = '') {
  const given = String(explicit || '').trim()
  if (given && existsSync(given)) return given

  const roots = [
    join(process.env.USERPROFILE || homedir(), 'SnowLuma', 'app', 'data'),
    join(homedir(), 'SnowLuma', 'app', 'data'),
  ]
  let best = ''
  let bestAt = 0
  for (const root of roots) {
    if (!existsSync(root)) continue
    let names = []
    try {
      names = readdirSync(root)
    } catch {
      continue
    }
    for (const name of names) {
      const file = join(root, name, 'messages.db')
      try {
        if (!existsSync(file)) continue
        const at = statSync(file).mtimeMs
        if (at > bestAt) {
          bestAt = at
          best = file
        }
      } catch {
        /* 单个目录读不到就跳过 */
      }
    }
    if (best) return best
  }
  return ''
}

/** 只读打开。失败返回 null，调用方自己决定降级。 */
function open(file) {
  if (!file || !existsSync(file)) return null
  try {
    return new DatabaseSync(file, { readOnly: true })
  } catch {
    return null
  }
}

/** 把 OneBot 的消息体压成一行可读文本。 */
function flattenMessage(raw) {
  if (raw == null) return ''
  if (typeof raw === 'string') {
    // 去掉 CQ 码，保留可读的占位符
    return raw
      .replace(/\[CQ:image,[^\]]*\]/g, '[图片]')
      .replace(/\[CQ:face,[^\]]*\]/g, '[表情]')
      .replace(/\[CQ:at,[^\]]*\]/g, '')
      .replace(/\[CQ:[^\]]*\]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  }
  if (Array.isArray(raw)) {
    return raw
      .map((seg) => {
        if (!seg || typeof seg !== 'object') return ''
        const t = String(seg.type || '')
        if (t === 'text') return String(seg.data?.text ?? '')
        if (t === 'image') return '[图片]'
        if (t === 'face') return '[表情]'
        if (t === 'at') return ''
        if (t === 'record') return '[语音]'
        if (t === 'video') return '[视频]'
        if (t === 'file') return '[文件]'
        return ''
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
  }
  return ''
}

/** 一条库记录 → 统一的对话条目；解析不出来返回 null。 */
function parseRow(row) {
  let d
  try {
    d = JSON.parse(String(row?.data ?? ''))
  } catch {
    return null
  }
  if (!d || typeof d !== 'object') return null

  const kind = Number(row.is_group) === 1 ? 'group' : 'private'
  const selfId = String(d.self_id ?? '')
  const senderId = String(d.user_id ?? d.sender?.user_id ?? '')

  // 谁发的：群聊看 user_id 是不是机器人自己；私聊看方向字段
  let self
  if (kind === 'group') {
    self = Boolean(selfId) && senderId === selfId
  } else {
    self = Number(row.private_direction) === 1
  }

  const text = flattenMessage(d.raw_message ?? d.message)
  if (!text) return null

  const groupName = String(d.group_name || '').trim()
  const senderName =
    String(d.sender?.card || '').trim() || String(d.sender?.nickname || '').trim() || senderId || '?'
  const peerName = String(d.sender?.nickname || '').trim() || senderId || '?'

  const seconds = Number(row.timestamp) || 0
  const ts = seconds > 1e12 ? seconds : seconds * 1000

  return {
    ts,
    kind,
    conv: kind === 'group' ? groupName || `群${String(d.group_id ?? '')}` : self ? peerName : senderName,
    convId: String(kind === 'group' ? (d.group_id ?? '') : senderId),
    who: self ? '我' : senderName,
    self: self ? 1 : 0,
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    selfId,
  }
}

/**
 * 读消息。
 * since：毫秒时间戳，只取这之后的；0 表示不限。
 * before：毫秒时间戳，只取这之前的（倒着分页用）；0 表示不限。
 * limit：最多多少条（按时间倒序取，再翻回正序返回）。
 */
export function readChatRecords(file, { since = 0, limit = 500, before = 0 } = {}) {
  const db = open(file)
  if (!db) return []
  const rows = []
  try {
    const sinceSec = Number(since) > 0 ? Number(since) / 1000 : 0
    const beforeSec = Number(before) > 0 ? Number(before) / 1000 : 0
    const size = Math.max(1, Math.min(5000, Number(limit) || 500))
    const where = []
    const args = []
    if (sinceSec) {
      where.push('timestamp >= ?')
      args.push(sinceSec)
    }
    if (beforeSec) {
      where.push('timestamp < ?')
      args.push(beforeSec)
    }
    let sql = 'SELECT is_group, private_direction, timestamp, data FROM messages'
    if (where.length) sql += ` WHERE ${where.join(' AND ')}`
    sql += ' ORDER BY timestamp DESC LIMIT ?'
    args.push(size)
    const got = db.prepare(sql).all(...args)
    for (const r of got) {
      const item = parseRow(r)
      if (item) rows.push(item)
    }
  } catch {
    return []
  } finally {
    try {
      db.close()
    } catch {
      /* 已经关了 */
    }
  }
  return rows.reverse()
}

/** 按关键词找聊天，给「之前说过什么」这类问题用。 */
export function searchChatRecords(file, keyword, limit = 20) {
  const kw = String(keyword || '').trim()
  if (!kw) return []
  const db = open(file)
  if (!db) return []
  const out = []
  try {
    const stmt = db.prepare(
      `SELECT is_group, private_direction, timestamp, data FROM messages
       WHERE data LIKE ? ORDER BY timestamp DESC LIMIT ?`,
    )
    for (const r of stmt.all(`%${kw}%`, Math.max(1, Math.min(200, Number(limit) || 20)))) {
      const item = parseRow(r)
      if (item) out.push(item)
    }
  } catch {
    return []
  } finally {
    try {
      db.close()
    } catch {
      /* 已经关了 */
    }
  }
  return out.reverse()
}

/** 库里最新的时间（毫秒），用来做增量游标。 */
export function latestChatTs(file) {
  const db = open(file)
  if (!db) return 0
  try {
    const row = db.prepare('SELECT MAX(timestamp) AS t FROM messages').get()
    const sec = Number(row?.t) || 0
    return sec > 1e12 ? sec : sec * 1000
  } catch {
    return 0
  } finally {
    try {
      db.close()
    } catch {
      /* 已经关了 */
    }
  }
}

/** 机器人自己的 QQ 号（从最新一条消息的 self_id 里取），用于区分“谁说的”。 */
export function detectSelfId(file) {
  const db = open(file)
  if (!db) return ''
  try {
    const row = db.prepare("SELECT data FROM messages WHERE data LIKE '%self_id%' ORDER BY timestamp DESC LIMIT 1").get()
    if (!row) return ''
    const d = JSON.parse(String(row.data ?? ''))
    return String(d?.self_id ?? '')
  } catch {
    return ''
  } finally {
    try {
      db.close()
    } catch {
      /* 已经关了 */
    }
  }
}

/** 把若干条聊天拼成给模型看的文本。 */
export function renderChat(rows, { withSelf = true, maxChars = 3500 } = {}) {
  const lines = []
  let used = 0
  for (const r of rows) {
    if (!withSelf && r.self) continue
    const at = new Date(r.ts)
    const hh = String(at.getHours()).padStart(2, '0')
    const mm = String(at.getMinutes()).padStart(2, '0')
    const where = r.kind === 'group' ? `群「${r.conv}」` : '私聊'
    const line = `[${hh}:${mm}] ${where} ${r.who}：${r.text}`
    if (used + line.length > maxChars) break
    lines.push(line)
    used += line.length + 1
  }
  return lines.join('\n')
}
