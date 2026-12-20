# dsh-memcore / dsh-memcore

> DeepSeek Harness（DSH）的统一记忆内核插件。
> npm 包名 `dsh-memcore`，本机安装目录仍叫 `dsh-memcore`，两者是同一份代码。

把原来散在 5 个插件里的记忆能力收进一个 SQLite 库：**事实、日记、人格、关系图、梗词典**都在里面，配一套工具让模型自己记/查/删，配一块设置面板让人能看、能改、能导出。

---

## 一、它解决什么问题

旧方案是五个插件各管一摊：长期记忆一个库、人格一个库、日记一个文件、梗词典一个 16MB 的库、图谱又一个脚本。结果是：

- 数据分散，想「把这个人的事全导出来」要拼四五份文件；
- 注入时各插件互相不知道对方注入了什么，容易重复、容易超预算；
- 有的插件依赖已经冻结的 Python 脚本，环境一变就哑火；
- 面板各自一个，切来切去。

本插件把这些合并成一份 `memory.db` + 一份 `memes.db`，注入按统一预算切块，面板一个入口全管。

---

## 二、功能清单（详细）

### 1. 上下文注入（6 段，按顺序、各自有预算）

| 注入段 | 名字 | 默认顺序 | 作用 | 开关 |
|---|---|---|---|---|
| 人设 | `memory:persona` | 299 | 整张人设卡 `soul:<卡名>`（不截断，3000 字也完整）+ 主人档案 500 字；没有卡才退回 self/owner 摘要 | `injectCore` |
| 长期底色 | `memory:core` | 300 | 高重要度事实 + 近期事件 + 最近日记 | `injectCore` |
| 按话召回 | `memory:recall` | 301 | 拿当前这句话去库里打分召回旧事，只在对题时引用 | `injectRecall` |
| 主动提一句 | `memory:nudge` | 302 | 召回里重要度 ≥0.85 的，允许模型顺口提一句；接不上就不提 | `injectNudge` |
| 今天的小事 | `memory:todo` | 303 | 到点没写日记/没蒸馏时，轻轻提醒模型去做（详见第 5 节） | `injectTodo` |
| 识海旧事 | `memory:mind` | 305 | 拿当前这句话去 `mind_graph.json` 召回旧事（第 11 节） | `injectMindGraph` |
| 最近说过的几句 | `memory:chat` | 306 | 把聊天记录里最近 6 小时内的对话原文（含**它自己说过的话**）注进来；没人说话时退回「你上次说过的话」（第 13 节） | `chatlogInject` |
| 梗自动预查 | `memory:memes` | 950 | 像在问梗时先把词条查好塞进来（第 10 节） | `injectMemes` |

每段都有独立字符预算（`coreChars` / `recallChars` / `nudgeChars`），超了截断，不会把上下文挤爆。

**冷热分区（Archeon 思路）**：`recallCueOnly` 打开后，只有话里出现线索词（还记得/上次/以前/那次/你说过…）才去翻冷区。默认**关**——因为「我内存是多少」这种没有线索词但确实要查旧事的问题会被误伤。想省预算就自己开。

**召回缓存**：同一句话（同 session + 同文本）在 `cacheMs`（默认 20 秒）内只算一次分，不重复查询。

### 2. 工具（模型自己能调）

| 工具 | 干什么 |
|---|---|
| `memory_remember` | 写一条记忆：`kind` 分 fact/event/preference/rule/insight，带 `importance`（0~1）和 `tags`；内容哈希去重，重复不写入 |
| `memory_recall` | 按关键词/标签查，按「关键词命中 + 重要度 + 时间衰减」打分排序 |
| `memory_forget` | 按 `id` / 原文片段 / 标签删除 |
| `memory_diary` | 写日记，按天记，一天可多条；写完自动清掉当天的「待写」标记 |
| `memory_daily` | 手动触发一次「日记/蒸馏」任务；headless 失败时会把当天标成待办，下次对话提醒模型补写 |
| `memory_consolidate` | 统计事实/日记/人格数量，并重新生成可读的 `memory.md` |
| `memory_insights` | 一句话说清库里现在有什么：多少条、最在意的是什么、最近动过什么 |
| `memory_timeline` | 按时间倒序拉最近 N 条，附一份「成长」概览 |
| `memory_chat` | 查聊天记录：`query` 关键词全文检索 / 不限就按时间倒序；`days` 限定天数、`limit` 条数、`selfOnly` 只看自己说的 |
| `memory_sync_chat` | 立刻同步一次聊天记录：`full` 全量重扫、`days` 指定天数范围 |
| `memory_graph` | 生成/刷新 `graph.html` 关系图，返回文件位置 |
| `meme_search` | 查梗词典（6792 条中文网络梗），两段式：先按标题/别名精确命中，不够再按正文模糊补 |
| `meme_feedback` | 给梗词条打反馈：good / bad / refine / missing，可带一句补充说明 |
| `meme_submit` | 把一条纠正提交到梗维基（要用户同意；需先连好站点）。只给要补的那段，插件自己拉原文拼接 |
| `memory_admin` | 对话里改设置（和面板等效）：`enabled` / `injectCore` / `injectRecall` / `injectNudge` / `injectTodo` / `recallCueOnly` / `autoCapture` / 各字符预算 / `jobs.enabled` / `jobs.mode`；`value` 留空只查看 |

### 3. 设置面板（DS 设置页 → 记忆内核，order 96）

七个页签：

1. **概览**：事实/日记/人格/梗词典四个计数、洞察、体检、最近任务日志；两个按钮——**整理记忆**（重新生成 memory.md + 报统计）、**导出 Markdown**（浏览器里直接下载 .md）。
2. **事实**：搜索、按重要度排序查看、新增、删除。
3. **日记**：倒序列表，显示日期、正文、标签。
4. **人格**：`owner` / `self` 等键值，直接看到底稿；`soul:<卡名>` 是从 patch 汇入的人设卡存档（只读展示，不重复注入）。
5. **关系图**：SVG 图，节点是事实/标签，可导出。
6. **梗词典**：搜索 + 每条卡片下的「这条准 / 这条不准 / 补充」按钮 + 底部「我标过的反馈」列表；「编辑」可直接改本地词条的摘要/用法，保存后立刻生效；顶部「梗维基社区」可填联系方式领凭证、一键同步社区词库。
7. **设置**：总开关、四个注入开关、字符预算、重要度门槛、任务开关与时间、运行方式（提醒 / 后台硬跑）；底部 **现在写日记 / 现在蒸馏人格** 两个按钮可直接触发一次任务（提醒模式下只打待办标记并提示回到对话里写）。

所有开关写进 `config.json`，改完**不用重启**（每轮 `reload()` 读热配置）。

### 4. 自动记录

用户话里出现「记住…」「以后都…」「别再…」这类句式时，`autoCapture` 会抓一条落库（默认开），不用模型额外调工具。

### 5. 定时任务（两种运行方式）

| 方式 | 行为 | 需要 API key |
|---|---|---|
| `remind`（默认） | 到点只在库的 `meta` 里打一个 `pending` 标记并写日志；下一轮对话由 `memory:todo` 注入提醒，让当前对话的模型顺手写 | 不需要 |
| `auto` | 到点 spawn 一个 headless 会话去硬跑日记/蒸馏 | 需要（headless profile 要有凭据） |

默认时间是日记 `23:50`、蒸馏 `04:10`，可在面板改。`jobs.log` 记录每次挂载与触发。

> 本机实测：headless 方式会报 `MISSING_CREDENTIAL: llm-deepseek`，所以默认用 remind，绕开这个依赖。

### 6. 梗词典

- 数据是 cnmeme.wiki 的公开词条（6792 条），装插件时若发现 `<dataDir>/memes.db` 不存在，会从旧 memewiki 包里复制一份过来，不动原包。
- 查询用 LIKE 两段式，够快且不建索引。
- 反馈写在同库的 `memes_feedback` 表，面板可回看。
- **词库更新**：`node scripts/sync-memes.mjs`（扫描全站 + 增量更新），支持 `--dry-run`、`--no-existing`、`--dir <数据目录>`；写库前自动备份 `memes.db.bak-<时间戳>`，写完更新 `meta.built_at` / `count`。

> 注意：这个同步依赖 cnmeme.wiki 的 API。实测在部分网络环境下该站 20 秒超时，此时同步会卡在扫描阶段，属网络问题不是脚本问题。

### 7. 外部记忆汇入（把散在外面的记忆并成一份）

还在 md 文件里的记忆会被增量收进同一个库，读的时候只查库这一处：

| 来源 | 收成什么 |
|---|---|
| `<DSH_HOME>/memories/**/*.md`（soul-md / 旧 plugin-memory 的记忆页） | 列表项 → 事实（kind=fact） |
| `~/.memory/**/*.md`（页面库：user / projects / log） | 列表项 → 事实 |
| `~/.dsh/whale-diary*.md`（鲸的两本日记） | `## 日期` 分节 → 日记 |
| profile `cordis.patch.yml` 里 soul-md 的 `cards:` | 人设卡 → 人格表，键名 `soul:<卡名>` |

- **去重**：事实、日记都靠内容 hash 唯一约束，同一段重复跑不会长出第二份；重复时接口如实返回 `factsDup / diaryDup`，不谎报成功。人设卡按文本比对，内容没变就不重写。
- **不覆盖**：人格（self / owner）只在库里没有时才补，不会把蒸馏好的自述冲掉；人设卡单独占 `soul:` 键，也不碰这两个键。
- **人设卡会注入，但和说人话插件互斥**：`soul:` 前缀的卡（当前是 `soul:大肥鱼`，3002 字）整张注入 `memory:persona`，不截断，后面再跟 `owner` 前 500 字的【主人档案】。但只要装了 `dsh-plain-talk` 并且它选用了自带人设（`~/.dsh/plain-talk.json` 里 `persona` 不是 `none`），这里就自动让位——只注入【主人档案】，不注入成长卡，免得「本鱼 / 哼、呜」和「本小姐 / 好呀好呀」两套自称同时进提示词、模型只能折中。把那边切回「不用人设」，这张卡立刻恢复。判定在每次组装提示词时现读文件，改完不用重启。
- **触发时机**：插件启动时自动跑一次；面板概览的「汇入外部 md」按钮；`POST /api/memory-core/sync`；命令行 `node scripts/import.mjs --apply`。
- **边界**：这是单向汇入，源文件仍由 soul-md / bili-whale 自己写，本插件只负责收进来读；不做反向写回，避免两边互相覆盖。改人设卡仍去 patch 里改，下次汇入会自动更新库里的副本。

### 8. 关系图 / 报表

- `insights`：一句话总结库里现在有什么。
- `checkup`：体检——库大小、条目数、最近写入时间、任务是否开启、梗库是否就位。
- `timeline` / `growth`：时间线与成长概览。
- `writeGraph` / `exportGraph`：生成 `graph.html`（本地可打开的 SVG 关系图），面板里也直接渲染。

### 10. 梗自动预查与社区（补齐 memewiki 的三块）

- **自动预查**：每轮看最后一条用户消息。像在问梗（「X是什么梗 / 听说过X吗 / 裸词」）就先查词条，把「怎么用/怎么接 + 出处」塞进 `memory:memes`；用户是在讲梗（「这是X的梗」）则换成「先接住，再问要不要反馈」，不会去查。
- **玩梗尺度**：`memesTone` 打开后按 `memesToneDegree`（0–100 分四档）注入一段口径；默认关，交给人自己判断。
- **社区下载**：面板「梗词典 → 梗维基社区 → 同步社区词库」调 `POST /api/memory-core/memes/sync`，后台跑 `scripts/sync-memes.mjs`，日志在 `memes-sync.log`。
- **社区提交**：先填联系方式点「连接梗维基」领 90 天凭证（`POST /api/memory-core/memes/connect`），之后模型调 `meme_submit` 只交「要补的那段」，插件自己拉站点原文、按小节拼好再提交。
- **实测边界**：cnmeme.wiki 的接口在本机很慢（单次 20–30 秒，首页 4 秒），全量扫描要按「页数 × 30 秒」算；脚本能连上、能开始扫描，但**我没有跑完一次全量**，所以「跑完能更新」这一步未实测。

### 11. 识海（mind_graph 注入，补齐 mind-graph）

- 数据文件在数据目录下的 `state/mind_graph.json`，由同目录 `tools/memory.py` 维护（L1 识海）。
- python 和 `memory.py` 的实际位置不用写死在代码里：默认按 `~/.dsh/dsh-runtimes/...` 与 `~/.dsh/dsh-data/tools/memory.py` 推导，想指定就在 `~/.dsh/memory-core.local.json` 里写 `{"python": "...", "script": "..."}`（该文件不随包发布）。
- 每轮拿当前这句话去 `memory.py render` 召回，最多 600 字，塞进 `memory:mind`；同一句 20 秒内复用结果，不起第二次 python。
- python、脚本、数据任一缺失就静默返回空串，绝不打断对话。实测 `dump` 16 节点、`render` 返回 471 字。
- 开关 `injectMindGraph`；它和 `memory:recall` 是两套数据（SQLite 事实 vs 识海 json），内容可能重叠，介意就把其中一个关掉。

### 12. 迁移与修库脚本

| 脚本 | 作用 |
|---|---|
| `scripts/import.mjs` | 命令行壳：`--apply` 才真写；解析与去重逻辑都在 `lib/ingest.js`，和运行时同步共用一份 |
| `scripts/repair.mjs` | 修库：去重复、补字段、重建索引 |
| `scripts/finalize.mjs` | 收尾：补 `meta`、统计、生成 memory.md |
| `scripts/sync-memes.mjs` | 词库增量同步（见上） |
| `skills/memory.md` | 给模型的技能说明：什么时候该记、该查、该删 |

### 13. 聊天记录汇入（解决「说完就忘」）

**为什么要有**：以前只记「事」，不记「话」。QQ 上它自己说过的内容全在 SnowLuma 的消息库里，插件一行都不读，于是出现「它发给我的话，它自己不知道」「同一个梗反复说」「刚认过的账回头不认」。

**数据从哪来**：自动发现 SnowLuma 的消息库，多账号时取最新那份：

```
<SnowLuma>/app/data/<QQ号>/messages.db
```

也可以手动指定：配置项 `chatlogDb`（绝对路径）。

**读出来是什么**：

| 字段 | 说明 |
|---|---|
| `kind` | `group` 群聊 / `private` 私聊 |
| `conv` / `conv_id` | 群名或对方昵称 / 会话 ID |
| `who` | 说话的人 |
| `self` | 是不是**它自己**说的 |
| `text` | 正文，CQ 码和消息段压成 `[图片]` `[语音]` 这类占位，正文截 400 字 |

「自己说的」判定：群聊看 `user_id === self_id`，私聊看 `private_direction === 1`（1 = 发出，0 = 收到）。

**存在哪**：同一个 `memory.db` 里新建 `chat` 表（`ts` 倒序索引、`self` 索引、`day` 索引），靠 `hash` 唯一约束去重，同一批重复灌不会长胖。

**怎么用**：

1. **注入** `memory:chat`（order 306）：取最近 6 小时内最多 12 条原文，预算 `chatlogInjectChars`（默认 700 字）。窗口里没人说话时，退回注入「你上次说过的话」——最近 5 条它自己说的，避免它否认自己说过。
2. **工具**：`memory_chat` 查历史（支持关键词、按天、只看自己说的），`memory_sync_chat` 手动同步。
3. **日记素材**：`runDiaryOnce` 优先用库里的聊天记录当素材（`chatMaterialsFromStore`，最多 3500 字），不再只依赖 SnowLuma 那几行启动日志。这样 `remind` 模式下模型写日记时，手里真的有话可写。

**同步策略**：

- 启动 5 秒后自动跑一次（延迟是为了不拖慢插件加载）；首次全量、之后只补增量。
- 全量按 2000 条一批倒着翻，靠「这批最早的时间戳」当游标，游标不前进就停，最多 60 批（12 万条）。
- 实测本机 5.5 万条扫描约 11 秒，入库 54870 条（差的是纯图片/通知类无正文事件，正常）；重复跑第二次新增 0 条。

**配置项**：

| 键 | 默认 | 说明 |
|---|---|---|
| `chatlog` | `true` | 总开关 |
| `chatlogDb` | `''` | 手动指定消息库路径，留空自动找 |
| `chatlogDays` | `180` | 增量同步往回看多少天 |
| `chatlogAutoSync` | `true` | 启动时自动同步 |
| `chatlogInject` | `true` | 是否注入「最近说过的几句」 |
| `chatlogInjectChars` | `700` | 注入预算 |

**边界**：

- 只读，绝不写 SnowLuma 的库。
- 消息库里没有正文的（纯图、纯语音、系统通知）会被跳过，所以入库数会略少于总条数。
- 消息库不存在或路径变了，静默跳过，不影响对话。

---

## 三、安装

```powershell
# 1) 装包（或用 file: 指向本地目录）
npm i dsh-memcore

# 2) 让 DS 加载：profile 的 package.json 里加两处
#    dependencies:  "dsh-memcore": "file:<你的本地包目录>"
#    dsh.profile.bundles: 追加 "dsh-memcore"

# 3) patch 里开条目（cordis.patch.yml）
```

```yaml
- id: memory-core
  name: dsh-memcore
  config:
    enabled: true
    autoCapture: true
    coreChars: 2200
    recallChars: 1100
    injectTodo: true
    jobs:
      enabled: true
      mode: remind
```

> 关键坑：只在 `cordis.patch.yml` 里 `insert` **不会**被加载，DS 只认 profile `package.json` 的 `dependencies` + `dsh.profile.bundles` 白名单。这一点踩过一次，记在这里。

---

## 四、文件与数据

```
~/.dsh/memory-core/
  memory.db          事实 / 日记 / 人格 / 聊天记录 / meta（SQLite）
  memory.md          人可读导出（consolidate 生成）
  memes.db           梗词典 6792 条 + memes_feedback
  config.json        热配置（覆盖 patch 默认值）
  jobs.log           定时任务日志
  graph.html         关系图
```

表结构：`facts(id, ts, text, kind, importance, tags, hash)`、`diary(id, ts, day, text, tags)`、`persona(key, value, ts)`、`meta(key, v)`、`chat(id, ts, day, kind, conv, conv_id, who, self, text, hash)`、`memes(title, slug, tags, usage, origin, other, summary, aliases)`、`memes_feedback(id, ts, title, verdict, note)`。

---

## 五、已知边界（别当成 bug）

- `auto` 模式需要 headless profile 有可用的 LLM 凭据，没有就退回 `remind`。
- `recallCueOnly` 打开会漏掉「没有线索词的旧事提问」，默认关。
- 面板的真实渲染只在 DS 内验证过入口注册（`settings.section / memory-core / order 96`），无桌面截图能力时无法逐像素确认。
- `sync-memes.mjs` 依赖外站 API，网络不通时不会自动降级。
- 外部 md 记忆是**单向汇入**：库里能读到全部，但反向写回不开放，删除源文件不影响已入库内容。

---

## 六、和旧插件的关系

| 旧插件 | 现在 |
|---|---|
| dsh-plugin-memory | 事实库 + `memory:core` 注入 |
| dsh-archeon-mem | 冷热分区思路 → `recallCueOnly` + 召回缓存 |
| dsh-mind-graph | 关键词召回 → `memory:recall` |
| dsh-persona-memory（distill + journal） | `persona` / `diary` 表 + `memory_diary` 工具（MIT，来源 Speraymer） |
| dsh-memewiki | 梗词典合并进 `memes.db` + 面板反馈页 |

---

## 许可证

MIT。人格蒸馏部分基于 [dsh-persona-distill](https://github.com/Speraymer/dsh-persona-distill)（MIT），版权归原作者。
