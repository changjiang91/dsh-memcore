# 记忆技能（memory-core）

这份技能说明怎么用记忆内核。记忆全部存在一个 SQLite 里（`<DSH_HOME>/memory-core/memory.db`），
不再有多份 md 需要手动维护；`memory.md` 只是给人看的导出副本。

## 什么时候记

记：
- 主人明确的偏好、规矩、要求（“以后都…”“别再…”）
- 重要决定、约定、时间点（换硬件、装什么东西、谁负责什么）
- 反复出现的事实（称呼、账号、群号、目录约定）
- 关于本鱼自己的设定（音色、语气、底线）

不记：
- 闲聊、一次性任务细节、临时状态
- 能从文件/命令现查到的（路径、版本号这类，除非有约定意味）
- 主人的情绪随口一说

## 怎么写

- 一句话说清，别带“用户说”“我记住了”这类前缀
- `kind`：`rule`（规矩）/ `pref`（偏好）/ `fact`（事实）/ `event`（事件）/ `insight`（长期观察）
- `subject`：主体，例如 `主人`、`本鱼`、`dsh`
- `tags`：逗号分隔，2~4 个，方便召回
- `importance`：规矩/底线 0.85~0.95，偏好 0.7，普通事实 0.5~0.6

## 工具

| 工具 | 用途 |
|---|---|
| `memory_remember` | 写一条（自动去重） |
| `memory_recall` | 按关键词查，带日期/类型/重要度/id |
| `memory_forget` | 按 id / 原文 / 标签删 |
| `memory_consolidate` | 导出人读版 `memory.md` + 统计 |
| `memory_diary` | 写一条日记（按天） |
| `memory_insights` | 体检 + 洞察（增长、标签、召回热度） |
| `memory_timeline` | 时间线 + 两周成长对比 |
| `memory_graph` | 生成关系图 `graph.html` |
| `meme_search` / `meme_feedback` | 梗词典查询 / 反馈 |
| `memory_daily` | 手动补跑日记 / 蒸馏任务 |
| `memory_admin` | 看/改设置（写 `config.json`，热生效） |

## 注入约定

每次会话固定注入三段（预算内裁剪，无关就忽略）：
1. `memory:core` —— 人格底色 + 高重要度事实 + 近期记得的事 + 最近日记
2. `memory:recall` —— 和当前这句话相关的旧事
3. `memory:nudge` —— 对得上时允许主动提一句的高重要度旧事

## 会话开关

`/memory off` 关闭当前会话的注入与自动记录；`/memory on` 恢复；`/memory status` 查看。

## 收尾

会话结束前如有值得沉淀的，用 `memory_consolidate` 导出一份；重要规则当天就该写进去，别攒。
