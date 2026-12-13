/**
 * 报表层：把旧插件的 insights / timeline / growth / checkup / graph 五个页面
 * 合成一组纯文本/HTML 输出（没有前端页面，就用文件代替看完即走）。
 */
import { writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { clip, dayOf } from './text.js'

const DAY = 86400000

function rows(store) {
  try {
    return store.db.prepare('SELECT * FROM facts ORDER BY ts DESC LIMIT 5000').all()
  } catch {
    return []
  }
}

function diaryRows(store, limit = 500) {
  try {
    return store.db.prepare('SELECT * FROM diary ORDER BY ts DESC LIMIT ?').all(limit)
  } catch {
    return []
  }
}

/** 体检 + 洞察：一条命令看清库里什么状况。 */
export function insights(store, memes = null) {
  const facts = rows(store)
  const diary = diaryRows(store)
  const now = Date.now()
  const kinds = {}
  const tags = {}
  const subjects = {}
  let recent7 = 0
  let prev7 = 0
  let untagged = 0
  let neverUsed = 0
  for (const f of facts) {
    kinds[f.kind] = (kinds[f.kind] || 0) + 1
    if (!f.tags) untagged += 1
    if (!f.used_count) neverUsed += 1
    for (const t of String(f.tags || '').split(/[,，]/).filter(Boolean)) {
      tags[t.trim()] = (tags[t.trim()] || 0) + 1
    }
    if (f.subject) subjects[f.subject] = (subjects[f.subject] || 0) + 1
    if (now - f.ts <= 7 * DAY) recent7 += 1
    else if (now - f.ts <= 14 * DAY) prev7 += 1
  }
  const topTags = Object.entries(tags)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `${k}(${v})`)
    .join('、')
  const topUsed = facts
    .filter((f) => f.used_count > 0)
    .sort((a, b) => b.used_count - a.used_count)
    .slice(0, 5)
    .map((f) => `${clip(f.text, 40)}（命中${f.used_count}次）`)
    .join('\n  ')
  const lines = [
    `事实 ${facts.length} 条 / 日记 ${diary.length} 条 / 人格 ${store.allPersona(20).length} 条`,
    `类型分布：${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join('，') || '空'}`,
    `近 7 天新增 ${recent7} 条，前 7 天 ${prev7} 条（${recent7 >= prev7 ? '持平或上升' : '在下降'}）`,
    `无标签 ${untagged} 条，从未被召回过 ${neverUsed} 条`,
    `常见标签：${topTags || '无'}`,
    topUsed ? `被召回最多的：\n  ${topUsed}` : '还没发生过召回',
    memes ? `梗词典 ${memes.count()} 条` : '',
  ]
  return lines.filter(Boolean).join('\n')
}

/** 时间线：事实和日记按时间并排。 */
export function timeline(store, limit = 20) {
  const merged = [
    ...rows(store).map((f) => ({ ts: f.ts, kind: f.kind, text: f.text })),
    ...diaryRows(store).map((d) => ({ ts: d.ts, kind: '日记', text: `[${d.day}] ${d.text}` })),
  ]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit)
  if (!merged.length) return '时间线是空的'
  return merged.map((m) => `${dayOf(m.ts)} (${m.kind}) ${clip(m.text, 90)}`).join('\n')
}

/** 成长对比：两周滚动。 */
export function growth(store) {
  const facts = rows(store)
  const diary = diaryRows(store)
  const now = Date.now()
  const bucket = (list, from, to) => list.filter((r) => now - r.ts > from * DAY && now - r.ts <= to * DAY).length
  const lines = [
    `事实：本周 +${bucket(facts, -1, 7)}，上周 +${bucket(facts, 7, 14)}，更早 ${bucket(facts, 14, 9999)}`,
    `日记：本周 +${bucket(diary, -1, 7)}，上周 +${bucket(diary, 7, 14)}，更早 ${bucket(diary, 14, 9999)}`,
    `最早一条：${facts.length ? dayOf(facts[facts.length - 1].ts) : '无'}`,
    `最近一条：${facts.length ? dayOf(facts[0].ts) : '无'}`,
  ]
  return lines.join('\n')
}

/** 体检：能直接指出"下一步该做什么"。 */
export function checkup(store, { dataDir, memes = null, jobs = {} } = {}) {
  const out = []
  const push = (level, text) => out.push(`${level === 'ok' ? '✅' : level === 'warn' ? '⚠️' : '❌'} ${text}`)

  try {
    const st = statSync(join(dataDir, 'memory.db'))
    const mb = st.size / 1024 / 1024
    push(mb < 200 ? 'ok' : 'warn', `库体积 ${mb.toFixed(2)} MB`)
  } catch {
    push('bad', '打不开 memory.db')
  }

  const facts = rows(store)
  if (!facts.length) push('warn', '事实是空的，迁移可能没跑')
  else push('ok', `事实 ${facts.length} 条`)

  const s = store.stats()
  push(s.diary ? 'ok' : 'warn', `日记 ${s.diary} 条`)
  push(s.persona >= 2 ? 'ok' : 'warn', `人格 ${s.persona} 份`)

  if (memes) push(memes.ok ? 'ok' : 'bad', memes.ok ? `梗词典 ${memes.count()} 条可用` : '梗词典库缺失')

  if (jobs.enabled) {
    const lastDiary = store.metaGet(`job:diary:${dayOf()}`, '')
    push(lastDiary ? 'ok' : 'warn', `今天的日记任务：${lastDiary ? '已跑过' : '还没跑'}`)
  } else {
    push('warn', '定时任务（日记/蒸馏）未开启')
  }

  const untagged = facts.filter((f) => !f.tags).length
  if (untagged > facts.length * 0.3) push('warn', `${untagged} 条没有标签，召回会偏弱`)

  const neverUsed = facts.filter((f) => !f.used_count).length
  if (facts.length && neverUsed === facts.length) push('warn', '还没有任何一条被召回过')

  const file = join(dataDir, 'memory.md')
  try {
    const st = statSync(file)
    push(Date.now() - st.mtimeMs < 3 * DAY ? 'ok' : 'warn', `人读版导出：${dayOf(st.mtimeMs)} 更新`)
  } catch {
    push('warn', '还没导出过 memory.md')
  }
  return out.join('\n')
}

/** 关系数据：给前端和静态 HTML 共用。 */
export function exportGraph(store, maxTags = 40, maxSubjects = 12) {
  const facts = rows(store)
  const nodes = new Map()
  const edges = new Map()
  for (const f of facts) {
    const sub = String(f.subject || '').trim()
    const tg = String(f.tags || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean)
    if (sub) nodes.set(`sub:${sub}`, (nodes.get(`sub:${sub}`) || 0) + 1)
    for (const t of tg) {
      nodes.set(`tag:${t}`, (nodes.get(`tag:${t}`) || 0) + 1)
      if (sub) {
        const a = `sub:${sub}`
        const b = `tag:${t}`
        const ek = a < b ? `${a}|${b}` : `${b}|${a}`
        edges.set(ek, (edges.get(ek) || 0) + 1)
      }
    }
  }
  const subs = [...nodes.entries()]
    .filter(([k]) => k.startsWith('sub:'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxSubjects)
  const tags = [...nodes.entries()]
    .filter(([k]) => k.startsWith('tag:'))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxTags)
  const keep = new Set([...subs, ...tags].map(([k]) => k))
  return {
    nodes: [...keep].map((k) => ({
      id: k,
      label: k.replace(/^(sub|tag):/, ''),
      type: k.startsWith('sub:') ? 'subject' : 'tag',
      count: nodes.get(k) || 0,
    })),
    edges: [...edges.entries()]
      .map(([k, weight]) => {
        const [a, b] = k.split('|')
        return { a, b, weight }
      })
      .filter((e) => keep.has(e.a) && keep.has(e.b)),
    facts: facts.length,
  }
}

/** 关系图：把 subject 和 tag 当节点，共现当边，写成一个静态 HTML。 */
export function writeGraph(store, dataDir) {
  const g = exportGraph(store)
  const subList = g.nodes.filter((n) => n.type === 'subject').slice(0, 12)
  const tagList = g.nodes.filter((n) => n.type === 'tag').slice(0, 40)
  const positions = {}
  subList.forEach((n, i) => {
    const ang = (i / Math.max(1, subList.length)) * Math.PI * 2
    positions[n.id] = { x: 400 + Math.cos(ang) * 120, y: 300 + Math.sin(ang) * 120, r: 14 }
  })
  if (subList.length === 1) positions[subList[0].id] = { x: 400, y: 300, r: 14 }
  tagList.forEach((n, i) => {
    const ang = (i / Math.max(1, tagList.length)) * Math.PI * 2
    positions[n.id] = { x: 400 + Math.cos(ang) * 250, y: 300 + Math.sin(ang) * 200, r: 6 }
  })
  const edgeLines = g.edges
    .map((e) => {
      const a = positions[e.a]
      const b = positions[e.b]
      if (!a || !b) return ''
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#5a7" stroke-opacity="${Math.min(1, 0.2 + e.weight / 20)}" stroke-width="${Math.min(4, 1 + e.weight / 8)}"/>`
    })
    .join('\n')
  const dots = Object.entries(positions)
    .map(([k, p]) => {
      const isSub = k.startsWith('sub:')
      const label = k.replace(/^(sub|tag):/, '')
      return `<circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${isSub ? '#2b6cb0' : '#9aa5b1'}"/><text x="${p.x}" y="${p.y - p.r - 4}" text-anchor="middle" font-size="${isSub ? 13 : 10}" fill="#1a202c">${label}</text>`
    })
    .join('\n')
  const html = `<!doctype html><meta charset="utf-8"><title>记忆关系图</title>
<body style="margin:0;background:#f7fafc;font-family:system-ui,'Microsoft YaHei'">
<h2 style="margin:16px 24px">记忆关系图 · ${g.facts} 条事实</h2>
<svg viewBox="0 0 800 600" width="100%" height="600">
${edgeLines}
${dots}
</svg>
<p style="margin:0 24px;color:#4a5568">蓝点=主体（subject），灰点=标签，线越粗=共现越多。生成于 ${new Date().toLocaleString('zh-CN')}</p>
</body>`
  const file = join(dataDir, 'graph.html')
  writeFileSync(file, html, 'utf8')
  return file
}
