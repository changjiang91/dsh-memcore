# dsh-memcore（npm 上的发布名；插件 id 仍是 memory-core）

统一记忆内核（DSH 插件）。把「事实 / 日记 / 人格」装进一个 SQLite 文件，按预算注入上下文，并提供一组工具让模型自己记、自己查、自己删。

## 它替代了什么

| 旧插件 | 能力 | 在本插件里的位置 |
|---|---|---|
| dsh-plugin-memory | 长期 markdown 记忆、注入 | `facts` 表 + `memory:core` 注入段 |
| dsh-archeon-mem | 冷热分层、按线索召回 | `memory:recall` 注入段（按当前消息关键词打分） |
| dsh-mind-graph | 关键词召回注入 | 同上，且不再依赖已冻结的 `memory.py` |
| dsh-persona-memory | 人格蒸馏、日记 | `persona` / `diary` 表 + `memory_diary` 工具 |
| dsh-memewiki | 梗词典 | **不合并**（词典不是记忆，另行保留） |

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
    config:
      enabled: true
      autoCapture: true      # 用户说“记住…”时自动落一条
      coreChars: 2200        # 长期底色注入预算
      recallChars: 1100      # 召回注入预算
      importantMin: 0.7
      recentDays: 45
```

数据落在 `~/.dsh/memory-core/memory.db`，导出的可读版是 `memory.md`。

## 工具

- `memory_remember`：写一条（事实/偏好/规矩/事件），内容哈希去重
- `memory_recall`：按关键词查
- `memory_forget`：按 id / 原文 / 标签删
- `memory_consolidate`：统计 + 导出 markdown
- `memory_diary`：写日记

## 迁移

```powershell
& "C:\Users\<user>\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe" scripts/import.mjs          # 先看统计
& "..." scripts/import.mjs --apply    # 真写
```

数据源：`~/.dsh/memories/**/*.md`、`~/.memory/**/*.md`、`~/.dsh/whale-diary*.md`。
重复内容不会二次写入（内容哈希去重）。
