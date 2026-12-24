/**
 * 梗自动预查（合并自 dsh-memewiki 的「自动思考梗」）。
 *
 * 原来只有 memory_meme 工具，模型得自己想起来查；这里改成每轮看最后一条用户消息：
 * 像在问梗就把词条塞进系统提示，先接梗、别让模型硬猜。判词规则照抄原插件。
 */

const QUESTION_RE =
  /(?:是)?(?:什么梗|啥梗|什么来头|什么来历|什么出处|什么意思|啥意思|怎么用|怎么接|怎么玩|如何用)(?:啊|呀|呢|的|啊这是)?[？?。！!~～]*$/
const BARE_RE = /^[\u4e00-\u9fa5A-Za-z0-9·]{2,10}$/

const EMPTY = new Set(['这', '那', '它', '他', '她', '这个', '那个', '你', '这句话', '那句话', '上面', '刚才', '下文', '前面'])
const STOP = new Set([
  '在吗', '在不在', '哈哈', '哈哈哈', '笑死', '好的', '好吧', '晚安', '早安',
  '睡觉', '吃饭', '干嘛', '没事', '收到', '谢谢', '好耶', '草', '典', '乐',
  '你好', '您好', '辛苦了', '早', '晚安啦', '吃了吗', '忙吗', '累', '困',
  '天气', '下雨', '上班', '下班', '在干嘛', '你说呢', '怎么了',
])

/** 「你听说过XX吗 / 你知道XX吗」这类问法，直接取中间那个词 */
const HEARD_RE = /(?:听说过|听过|知道|懂)\s*[「“]?([^？?，,。！!\s「」“”]{2,10})[」”]?\s*(?:吗|嘛|么|不)/
const CHAT = new Set([
  '我是谁', '错了', '情绪', '接下一句', '你也学一个', '今天看什么', '到底多少了',
  '搜出来了吗', '来点贴吧评价', '都是同龄人', '你同事', '道德这么高',
  '这是谁的手臂', '比我能串', '宝宝你醒了', '中国人能不能飞', '你现在什么人格',
])
const SENTENCE = /怎么样|怎么|多少|为什么|能不能|是不是|什么|了吗|了没|一下|你说|要不要|有没有/
const WAKE = ['小鲸鱼', '大鲸鱼', '大肥鲸', '小肥鲸', '大肥鱼', '奶鱼', '鲸鱼', 'deepseek', 'ds']

const TEACH_RE =
  /(?:这|那)(?:个)?(?:梗)?(?:其实|本来|就)?是\s*[「“"'『]?([^，,。！!？?：:；;\s「」“”"'『』]{1,16})[」”"'』]?\s*的(?:梗|段子|说法|出处|来源)/
const QUESTION_START = /^(?:谁|啥|什么|哪|哪个|哪位|咋|怎么|为什么|多少|几)/

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

function clean(text) {
  let t = String(text || '').trim()
  t = t.replace(/^(@\S+\s*)+/, '')
  for (const w of WAKE) {
    if (t.startsWith(w)) {
      t = t.slice(w.length).trim().replace(/^[，,。.！!？?:：]+|[，,。.！!？?:：]+$/g, '')
      break
    }
  }
  return t.trim()
}

/** 像在问梗就返回候选词，否则 null */
export function extractQuery(text) {
  const t = clean(text)
  if (!t) return null
  const heard = HEARD_RE.exec(t)
  if (heard && !STOP.has(heard[1])) return heard[1]
  const m = QUESTION_RE.exec(t)
  if (m) {
    let head = t.slice(0, m.index).replace(/^[ ，,。.！!？?]+|[ ，,。.！!？?]+$/g, '')
    head = head.replace(/^[是]+|[是]+$/g, '').trim()
    head = head.replace(/(这个梗|那个梗|这梗|那梗|这个|那个)$/, '').trim()
    head = head.replace(/(到底|究竟)$/, '').trim()
    if (EMPTY.has(head)) return null
    if (head.length <= 2 && '这那它他她'.includes(head[0])) return null
    return head.length > 1 && head.length <= 12 ? head : null
  }
  if (BARE_RE.test(t) && !STOP.has(t) && !CHAT.has(t) && !SENTENCE.test(t)) return t
  return null
}

/** 用户在讲「这是X的梗」：返回原句，否则空串 */
export function extractTeach(text) {
  const t = clean(text)
  const m = t ? TEACH_RE.exec(t) : null
  if (!m || QUESTION_START.test(m[1])) return ''
  return t
}

/** 词条 → 给模型看的短文本：「怎么用」在前，方便直接接梗 */
export function renderEntry(row) {
  if (!row) return ''
  const lines = [`[梗百科]「${String(row.title || '')}」`]
  const tags = clip(row.tags, 120)
  const usage = clip(row.usage, 700)
  const summary = clip(row.summary, 500)
  if (tags) lines.push(`标签：${tags}`)
  if (usage) lines.push(`怎么用 / 怎么接：\n${usage}`)
  if (summary) lines.push(`出处与含义：\n${summary}`)
  return lines.join('\n')
}

export const RULES =
  '[梗百科·内置用法]\n' +
  '1. 查到词条就先接梗、别科普：照「怎么用/怎么接」回一句，像本来就会；\n' +
  '2. 只有对方明确问「这是什么梗」才解释出处，一两句就够，不要念词条；\n' +
  '3. 查不到就说不知道，别硬编，也别把两个不相干的梗拼一起；\n' +
  '4. 说话用短句，别用客服腔；\n' +
  '5. 用户纠正你、或主动告诉你某个梗的来历（「这个梗不是这么用的」「出处错了」「这是XX的梗」）时，先接住、别辩解；然后问一句「要不要把这个纠正反馈给梗维基？」——他同意才调 memory_meme_submit，别自己偷偷发。'

/** 用户在讲一个梗：先接住，再问要不要补进梗维基 */
export function teachHint(text) {
  return '[梗百科·用户在给你讲一个梗]\n' +
    `用户刚说：「${clip(text, 60)}」——他是在告诉你这个梗的来历或正确用法，不是在问梗。\n` +
    '1. 先接住：照他给的说法用一句，别辩解、别科普；\n' +
    '2. 然后主动问一句「要不要把这个补进梗维基？」——用你自己的话说，别像客服；\n' +
    '3. 他明确同意才调 memory_meme_submit，别自己偷偷发。'
}

const POKE_LEAD =
  '[主动玩梗·这轮手边有料]\n' +
  '下面是我自己翻梗库挑出来的，跟当前话题沾点边。用不用看情况：\n' +
  '· 能自然接上——就在这句话里顺口用一下，像本来就会，别单独成段；\n' +
  '· 接不上、或者硬凑——一个字都别提，提了就是尬；\n' +
  '· 别念梗名、别科普出处，除非对方问「这什么梗」；\n' +
  '· 一轮最多用一个，别把三条一起抖出来。'

const MOOD_RE =
  /(哈哈|笑死|搞笑|太逗|乐了|绷不住|破防|emo|累死|好累|烦死|无语|离谱|绝了|服了|救命|崩溃|难受|想哭|哭了|生气|气死|爽|牛啊|离谱|逆天|抽象|离谱|尬)/i

/** 这句话里有没有情绪/笑点信号——有才说明适合搭一句梗，纯事务性的话别乱抛 */
export function hasMood(text) {
  return MOOD_RE.test(String(text || ''))
}

/** 主动抛梗：把挑好的词条渲染成一小段提示；rows 为空就返回空串 */
export function pokeHint(rows, degree = 0) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.title)
  if (!list.length) return ''
  const v = Math.max(0, Math.min(100, Math.round(Number(degree) || 0)))
  const lines = list.slice(0, 3).map((r) => {
    const usage = clip(r.usage, 260)
    const tags = clip(r.tags, 60)
    const head = `- 「${String(r.title || '')}」` + (tags ? `（${tags}）` : '')
    return usage ? `${head}\n  怎么用：${usage.replace(/\n+/g, ' ')}` : head
  })
  const spice =
    v >= 80
      ? '（尺度很高：损一点、抽象一点也没事，别端着。）'
      : v >= 50
        ? '（尺度中等：别人玩得开就跟着玩，别主动冲人。）'
        : '（尺度偏低：只用不伤人的那种，别损人。）'
  return `${POKE_LEAD}\n${spice}\n${lines.join('\n')}`
}

/** 玩梗尺度：默认关，开了才注入；0 有底线，100 放开串 */
export function toneHint(on, degree) {
  if (!on) return ''
  const v = Math.max(0, Math.min(100, Math.round(Number(degree) || 0)))
  let label = ''
  let text = ''
  if (v <= 20) {
    label = '很低'
    text = '把对面当真人尊重。可以接正面梗、自嘲、夸人；黑称一律不接、不复读，遇到侮辱性外号直接点一句它为什么不好，不跟着起哄。'
  } else if (v <= 45) {
    label = '偏低'
    text = '可以损操作、损发挥，不损长相、不损病。别人先用黑称、且明显是玩的时候，跟着接半句；不带头用，不上纲上线。'
  } else if (v <= 70) {
    label = '中等'
    text = '按社区语境来：别人玩得开的梗就跟着玩，损操作、损战绩、损名言都行；冲家人的词不带头用。'
  } else {
    label = '很高'
    text = '放开串：黑称也照玩（别人先甩出来的词接着玩，别扫兴），损操作、损战绩、损长相都接，别端着。只对真事，不自己编新攻击。'
  }
  return `[玩梗尺度·串子程度 ${v}/100（${label}）]\n${text}`
}
