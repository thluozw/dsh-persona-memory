# dsh-persona-mem

给 [DeepSeek Harness](https://github.com/deepseek-ai) 的两用插件：**人格注入** + **长期记忆**，两个模块可独立开关。

## 它做什么

### 1. 人格注入

把一段人格文本注入每个会话的系统提示词。两种来源：

- **设置页里写的人格**（`personaText`），优先
- 留空时读数据目录的 `persona.md`

再拼上 `我.md`（她对自己的自述）和一份简短模板，一起进入系统提示词。

### 2. 长期记忆

- **聊天归档**：会话里的事实消息写进 `dataDir/archive.sqlite`，同时按天导出 JSONL 给人看
- **`memory_find`**：按空格拆词（最多 5 个），对聊天、日记、认识页做**字面、区分大小写**的扫描；同一处命中词越多排越前，不要求全中，会标出没中的词
- **`memory_read`**：按 `find` 返回的 `ref` 读全文
- **`note_add`**：往 `note.md` 追加带时间的笔记，只增不改
- **认识页**：`认识/` 下按主题一页一个 `.md`，用 `[[标题]]` 互链；`目录.md` 是给她看的索引

三个工具只在记忆模块开启时注册。

## 界面

装上并**重启 DSH** 后有两处：

- **设置 → 左侧菜单「人格与记忆」**：编辑人格全文、开关两个模块、改称呼和记忆参数
- **会话标题栏**：`人格 开/关`、`记忆 开/关` 两个全局开关

两处共用同一份配置，改动写进 profile 配置。设置页保存后下一条消息即生效；插件重载会自动覆盖已存在的会话（补注册人格段和记忆工具）。

## 安装

```bash
# 从 npm
dsh plugin --profile <profile> add dsh-persona-mem

# 从 GitHub
dsh plugin --profile <profile> add https://github.com/thluozw/dsh-persona-memory

# 本地目录
dsh plugin --profile <profile> add /path/to/dsh-persona-memory
```

装完重启 DSH。

### 兼容的 DSH 版本

`engines.dsh`：`>=0.2.1-rc.2 <0.3.0-0 || >=0.3.0-rc.2 <0.4.0-0`。

DSH 升级后如果插件被拒绝加载（`incompatible-version`），先确认本插件是否已发布支持该版本的新版本；没有的话再改 `package.json` 的 `engines.dsh` 并实测。

> 客户端注册 id 必须与 npm 包名一致（`dsh-persona-mem`）；改名时请同步修改 `client.js` 里的 `id`。

## 配置

在插件行的 `config` 里（也可由设置页写入）：

| 键 | 默认 | 说明 |
|---|---|---|
| `dataDir` | `~/.dsh/persona-memory` | 所有记忆数据；放在插件目录外，升级不会动它 |
| `timeZone` | `Asia/Shanghai` | 时间标注与按天归档用的时区 |
| `personaEnabled` | `true` | 人格模块开关 |
| `memoryEnabled` | `true` | 记忆模块开关 |
| `recallEnabled` | `false` | 每轮自动注入记忆块（实验功能） |
| `personaText` | 空 | 人格全文；留空用 `persona.md` |
| `personaFile` | `<dataDir>/persona.md` | 人格文件 |
| `selfFile` | `<dataDir>/我.md` | 自述文件 |
| `templateFile` | 插件自带 `template.md` | 提示词模板 |
| `selfMaxChars` | `5000` | 自述注入上限 |
| `companionName` / `partnerName` | `伙伴` / `你` | 模板里的称呼 |
| `memoryTurns` / `noteLines` | `30` / `50` | 记忆里带的原文轮数、笔记条数 |
| `sessions` | `[]` | 可见会话白名单；空 = 全部 |

## 数据布局

```
$DSH_HOME/persona-memory/   # 或自定义 dataDir

├── archive.sqlite      聊天归档（正本）
├── conversations/      按天导出的 JSONL
├── note.md             笔记，只增不改
├── 我.md               她的自述
├── persona.md          人格（personaText 为空时使用）
├── 认识/               认识页 + 目录.md
└── diary/              日记
```

## 边界与已知限制

- 检索是**字面匹配、区分大小写**：没有共同文字的往事找不到；零结果不代表没发生过
- 归档随聊天量线性变慢，不适合海量语料
- 开关是**全局**的，不是每个会话独立
- `recallEnabled`（每轮自动注入记忆块）默认关闭，属于实验功能
- 人格改动后，已存在的会话要新开一轮或压缩一次才刷新

## 许可

MIT
