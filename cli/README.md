# sema-code

基于 `sema-core` 构建的交互式终端 AI 编程助手（CLI / TUI）。支持多模型管理、代码审查、文件变更检查点与回退、会话恢复与分叉、MCP / Skills / Agents / Hooks / Plugins 生态以及非交互式子命令。

## 一、简介与安装

### 1.1 核心特性

- **多模式交互**：支持 `Agent`（常规开发）、`Plan`（方案规划）、`Design`（界面与设计系统）三种运行模式。
- **精细权限控制**：提供 `Ask`、`AutoEdit`、`AutoRun`、`Bypass` 四档权限策略，支持按工具类型细粒度配置。
- **完整会话能力**：支持会话持久化恢复（`--resume` / `--continue`）、上下文压缩（`/compact`）、轮次分叉（`/turns`）、会话交接（`/handoff`）、长期目标（`/goal`）与快速提问（`/quickchat`）。
- **代码安全保障**：内置文件变更检查点与 Diff 回退（`/changes`），以及针对未提交改动或指定提交范围的代码审查（`/review`）。
- **可扩展生态**：内置 MCP 服务器、Skills、Agents、自定义斜杠命令、Rules/Memory、Hooks、Plugins、定时任务（Cron）与 Chrome 浏览器控制管理。
- **脚本化友好**：所有非交互子命令均支持 `--json` 结构化输出，便于集成到脚本与 CI 流程。

### 1.2 环境要求与安装

- **Node.js**：`>= 20.0.0`

```bash
# 全局安装
npm install -g sema-code

# 或直接使用 npx 临时运行
npx sema-code --version
```

### 1.3 快速开始

在项目根目录下直接运行：

```bash
sema-code
```

首次启动若尚未配置模型，按 `Enter` 或输入 `/model` 即可打开模型添加向导。也可以先运行环境诊断检查配置与模型连通性：

```bash
sema-code doctor --check-api
```

---

## 二、命令行参数与子命令

### 2.1 启动参数

```bash
sema-code [options]
```

| 参数 | 说明 |
| --- | --- |
| `--cwd <dir>` | 指定工作目录（默认为当前目录） |
| `--model <name>` | 指定本次会话使用的模型名称 |
| `--mode <mode>` | 指定运行模式：`Agent` \| `Plan` \| `Design` |
| `--permission <level>` | 指定权限档位：`Ask` \| `AutoEdit` \| `AutoRun` \| `Bypass` |
| `--resume [sessionId]` | 恢复指定 ID 的历史会话；不传 ID 时打开交互式会话选择器 |
| `-c, --continue` | 继续当前工作目录最近一次会话 |
| `--replay <file>` | 离线回放 JSONL 会话事件记录文件（默认跳过 `delayMs` 直接渲染） |
| `--delay` | 配合 `--replay` 使用，显式按 `delayMs` 逐步模拟流式回放 |
| `-V, --version` | 查看当前版本号 |
| `-h, --help` | 查看帮助信息 |

### 2.2 非交互子命令

以下子命令均支持 `--cwd <dir>` 指定目录，以及 `--json` 输出结构化 JSON：

```bash
# 环境与配置诊断（可选测试主模型 API 连通性）
sema-code doctor [--check-api] [--model <name>] [--json]

# 读写 CLI 配置
sema-code config [list | get <key> | set <key> <value> | path]

# 查看与切换模型
sema-code model [list | use <name>]

# 管理 MCP 服务器
sema-code mcp [list | enable <name> | disable <name> | remove <name>]

# 管理 Skills 技能
sema-code skill [list | enable <name> | disable <name> | remove <name>]

# 管理本地历史会话
sema-code history [list | delete <sessionId>] [--limit <n>]

# 查看 Token 与工具使用统计
sema-code usage [--days <7|30|all>]

# 管理 Chrome 浏览器控制
sema-code browser [status | on | off]
```

---

## 三、交互模式与内置命令

### 3.1 运行模式与权限档位

- **运行模式**（`/mode <mode>`）：
  - `Agent`：默认模式，负责代码读写、命令执行与端到端任务交付。
  - `Plan`：规划模式，先分析与制定实施计划，确认后再退出执行。
  - `Design`：设计模式，聚焦界面视觉、交互方案与设计系统。
- **权限档位**（`/permission <level>`）：
  - `Ask`（默认）：文件修改、命令执行等敏感操作前逐项确认。
  - `AutoEdit`：自动允许文件编辑，命令执行等仍需确认。
  - `AutoRun`：自动允许常规工具与命令执行。
  - `Bypass`：跳过权限确认提示（请仅在受信任环境使用）。

### 3.2 内置斜杠命令

在交互输入框中输入 `/` 可触发命令补全，常用内置命令如下：

| 分类 | 命令 | 说明 |
| --- | --- | --- |
| **基础与会话** | `/help` (`/h`, `/?`) | 查看可用命令与快捷键 |
| | `/clear` | 清空当前会话与上下文 |
| | `/compact` | 压缩当前对话上下文以释放 Token |
| | `/resume [sessionId]` | 浏览并恢复历史会话（支持搜索、重命名、删除） |
| | `/turns` (`/fork`) | 浏览会话轮次，支持原地 Fork 或 Branch 到新会话 |
| | `/handoff [focus]` | 生成交接文档并自动在新会话继续 |
| | `/exit` (`/quit`, `/q`) | 优雅退出 `sema-code` |
| **模型与配置** | `/model [modelName]` | 打开模型管理面板或快捷切换当前会话模型 |
| | `/config` (`/settings`) | 打开系统配置面板（主题、语言、权限与内核开关） |
| | `/mode [Agent\|Plan\|Design]` | 查看或切换运行模式 |
| | `/permission [Ask\|AutoEdit\|AutoRun\|Bypass]` | 查看或切换权限档位（别名 `/perm`） |
| | `/import` | 从其他工具导入配置 |
| **研发与协作** | `/changes` (`/diff`) | 查看本会话文件变更检查点 Diff 并支持回退 |
| | `/review [uncommitted\|<commit>\|<from>..<to>]` | 代码审查（未提交改动或指定提交范围） |
| | `/tasks` (`/bg`) | 查看与管理后台任务和子代理 |
| | `/goal [description]` | 管理或设定长期目标 |
| | `/quickchat [question]` | 快速提问（不干扰主会话上下文） |
| | `/design` | 打开设计系统与设计资产面板 |
| **扩展与生态** | `/mcp` | 管理 MCP 服务器 |
| | `/skills` (`/skill`) | 管理 Skills 技能 |
| | `/agents` (`/agent`) | 管理 Agents 子代理 |
| | `/commands` (`/command`) | 管理自定义斜杠命令 |
| | `/rules` / `/memory` | 查看或编辑 Rules 与 Memory |
| | `/hooks` / `/plugins` / `/cron` | 管理 Hooks、Plugins 与定时任务 |
| | `/browser [on\|off\|status]` | 管理 Chrome 浏览器控制 |
| **实用工具** | `/usage` (`/stats`) | 查看 Token 与工具调用统计 |
| | `/open [list\|<index>\|<path>]` | 打开生成的图片产物或指定路径（别名 `/preview`） |
| | `/copy` (`/cp`) | 复制最近一条 AI 回复全文到剪贴板 |

### 3.3 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `/` | 触发斜杠命令补全 |
| `@` | 引用工作区文件 |
| `\+Enter` / `Ctrl+J` | 输入框内换行 |
| `Ctrl+O` | 展开 / 折叠工具调用与思考明细 |
| `Ctrl+C` | 中断当前生成；空闲时退出 |
| `Esc` | 关闭当前弹层面板或中断当前轮次 |

---

## 四、配置与数据目录

### 4.1 配置文件路径与常用项

CLI 配置文件默认位于 `~/.sema/cli/config.json`（若设置了 `SEMA_ROOT` 环境变量，则位于 `$SEMA_ROOT/cli/config.json`）。可通过 `sema-code config path` 查看实际路径。

常用配置项（均可通过 `sema-code config set <key> <value>` 或交互面板 `/config` 修改）：

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `lang` | `zh` | 界面语言：`zh` \| `en` |
| `theme` | `default` | 终端主题：`default` \| `amber` \| `emerald` \| `violet` \| `mono` |
| `defaultAgentMode` | `Agent` | 默认运行模式 |
| `defaultPermissionLevel` | `Ask` | 默认权限档位 |
| `stream` | `true` | 是否开启流式输出 |
| `thinking` | `true` | 是否启用模型深度思考 |
| `showThinkingText` | `false` | 是否在终端展开思考过程正文 |
| `notifyOnComplete` | `true` | 长任务完成后是否发送终端通知 |
| `enableBrowserControl` | `false` | 是否启用 Chrome 浏览器控制 |

### 4.2 主题与语言

```bash
# 切换主题
sema-code config set theme emerald

# 切换语言为英文
sema-code config set lang en
```

---

## 五、本地开发与协议

### 5.1 开发与构建

```bash
cd cli
npm install

# 开发模式（监听重新构建）
npm run dev

# 类型检查
npm run typecheck

# 运行单元测试
npm test

# 生产构建
npm run build
```
