# pi-devin-modes

[English](README.md) | **简体中文** | [日本語](README.ja.md) | [한국어](README.ko.md)

为 [Pi](https://pi.dev) 打造的 Devin 风格 **Ask** 与 **Plan** 双模式扩展，提供严格的只读代码问答、五阶段结构化规划、交互式澄清提问以及长对话友好的 Prompt Cache 保护机制。

## 概述

`pi-devin-modes` 在不破坏长对话 KV Prompt Cache 的前提下，为 Pi 引入两种专用工作模式与四个配套工作流工具：

- **Ask 模式（`/ask`）**：严格只读的代码库探索与问答。负责梳理架构、追踪调用链、引用具体文件路径与行号并给出方案建议，绝不修改文件或执行变更命令。
- **Plan 模式（`/plan`）**：结构化的五阶段研究与设计流程（`Understand → Design → Verification Planning → Present Plan → Call ExitPlanMode`），支持在 `.pi/plans/` 中维护 Markdown 计划文件，并在动手修改前请求用户交互审批。

## 核心特性

### Ask 模式

- **切换持续模式**：执行 `/ask`（无参数）或按 `Ctrl+Alt+A` 在普通模式与 Ask 模式间切换（也可直接从 Plan 模式切换至 Ask 模式）。
- **单次只读问答**：执行 `/ask <question>` 仅在当前轮次启用只读 Ask 模式，并在回合彻底结束（`agent_settled`，包括中断或自动重试后）自动恢复至进入前的模式（普通模式或 Plan 模式）。
- **启动参数**：使用 `pi --ask` 直接以 Ask 模式启动 Pi（同时指定 `--ask` 与 `--plan` 时以 `--ask` 优先）。

### Plan 模式

- **切换持续模式**：执行 `/plan`（无参数）或按 `Ctrl+Alt+P` 开关 Plan 模式（也可直接从 Ask 模式切换至 Plan 模式）。
- **带任务进入规划**：执行 `/plan <task>` 进入持续 Plan 模式并立即发送 `<task>`，支持多轮深度探索、提问澄清与方案修订。
- **交互式 bash 审批**：白名单内的只读 `bash` 命令自动放行；非只读 `bash` 命令在存在交互界面时通过 `ctx.ui.confirm` 弹窗请求用户确认（无 UI 时直接拦截）。
- **启动参数**：使用 `pi --plan` 直接以 Plan 模式启动 Pi。

### 内置工作流工具

| 工具名 | 声明状态 | 可调用模式 | 用途 |
|---|---|---|---|
| `write_plan` | 始终声明（`defaultActive: true`） | 仅 Plan 模式 | 在 `.pi/plans/YYYY-MM-DD-<slug>.md` 创建或全量覆写 Markdown 计划文件（内置路径穿越防护）。 |
| `exit_plan_mode` | 始终声明（`defaultActive: true`） | 仅 Plan 模式 | 提示用户选择批准并立即执行、批准并退出、提供修改意见或留在 Plan 模式。 |
| `ask_user_question` | 始终声明（`defaultActive: true`, `readOnlyHint: true`） | 所有模式 | 向用户发起 1–4 个结构化单选或多选澄清问题，支持自定义 `"Other"` 输入（无 UI 时降级为纯文本提示）。 |
| `todo_write` | 始终声明（`defaultActive: true`, `readOnlyHint: true`） | 所有模式 | 更新当前会话分支的 todo 列表并实时渲染 Pi widget（`pending`、`in_progress`、`completed`、`cancelled`）。 |

> 提示词采用条件渲染，会根据当前会话实际活跃的可选工具（`grep`、`find`、`ls`、`web_search`、`todo_write`、`ask_user_question`、`write_plan`、`exit_plan_mode`）自动调整 Ask 与 Plan 的引导内容。

### 缓存友好架构（Prompt-Cache-Friendly）

如果在长对话中途增删工具定义、改写系统提示词或裁剪历史消息，会导致前缀 KV Cache 整段失效。`pi-devin-modes` 通过以下三项设计规避缓存失效：

1. **冻结工具声明**：4 个工作流工具全部启用 `defaultActive: true`，扩展全程不调用 `pi.setActiveTools()`，也不改写 `systemPromptOptions.selectedTools`，保证顶层工具定义自始至终保持不变。
2. **仅末尾追加上下文（Append-Only）**：不修改 `systemPromptOptions.sections`，也不注册 `context` 钩子删除历史消息，而是在 Ask/Plan 模式下的用户回合通过 `before_agent_start` 在对话末尾追加隐式上下文消息（`customType: "devin-mode-context"`，`display: false`）。
3. **一次性退出声明**：离开曾注入过约束的 Ask/Plan 模式回到普通模式后的首个用户回合，通过 `before_agent_start` 追加一条 `devin-mode-exit` 消息以解除之前的只读限制（若由 `exit_plan_mode` 选择「批准并立即执行」，则直接复用执行提示词，不重复发送）。

### 安全策略与工具拦截矩阵

所有模式边界均在运行时通过 `tool_call` 钩子与工具执行守卫严格强制执行：

| 工具 / 操作 | Normal 模式 | Ask 模式 | Plan 模式 |
|---|---|---|---|
| `read`, `grep`, `find`, `ls` | 允许 | 允许 | 允许 |
| `edit`, `write`, `powershell` | 允许 | 拦截 | 拦截 |
| 只读 `bash`（引号感知分段白名单校验） | 允许 | 允许 | 允许 |
| 变更型 / 非白名单 `bash` | 允许 | 拦截 | `ctx.ui.confirm` 弹窗确认（无 UI 时拦截） |
| `write_plan`, `exit_plan_mode` | 拦截 | 拦截 | 允许 |
| `ask_user_question`, `todo_write` | 允许 | 允许 | 允许 |
| 其他 MCP / 扩展工具（`readOnlyHint === true`） | 允许 | 允许 | 允许 |
| 其他 MCP / 扩展工具（未标注或 `readOnlyHint !== true`，如 `codemode`） | 允许 | 拦截 | 拦截 |

### 分支感知的会话持久化

模式状态（`mode`、通过路径安全校验的 `.pi/plans/` 元数据、`todos` 及退出提示标记）通过 `pi.appendEntry("devin-modes", ...)` 保存在当前会话分支中，并在 `session_start` 与 `session_tree` 时自动恢复（同时向下兼容旧版 `ask-mode` 记录）。单次 `/ask <question>` 不会覆盖持久化模式状态。

## 安装方式

遵循 [Pi 包规范](https://pi.dev)（`pi-package`），支持以下所有标准安装方式：

### 1. 通过 npm 安装（写入全局配置 `~/.pi/agent/settings.json`）

```bash
pi install npm:pi-devin-modes
```

### 2. 通过 Git / GitHub 安装

```bash
pi install git:github.com/ddacxhs/pi-devin-modes
# 或使用 HTTPS URL：
pi install https://github.com/ddacxhs/pi-devin-modes
# 锁定指定 tag 或 commit：
pi install git:github.com/ddacxhs/pi-devin-modes@v1.0.0
```

### 3. 项目级安装（写入 `.pi/settings.json`，需授予 project trust）

```bash
pi install -l npm:pi-devin-modes
# 或
pi install -l git:github.com/ddacxhs/pi-devin-modes
```

### 4. 单次试用（不写入配置，`--extension` / `-e`）

```bash
pi -e npm:pi-devin-modes
# 或
pi -e git:github.com/ddacxhs/pi-devin-modes
```

### 5. 从本地克隆源码安装（开发 / 贡献用）

```bash
git clone https://github.com/ddacxhs/pi-devin-modes.git
pi install ./pi-devin-modes
```

### 管理与热重载

```bash
pi list                        # 查看已安装的扩展包
pi update --extensions         # 检查并同步更新扩展包
pi config                      # 交互式启用或禁用包资源（--local 用于项目级）
pi remove npm:pi-devin-modes   # 卸载（如按 git 或本地路径安装，请替换为对应 source）
```

若 Pi 正在运行中，可在会话内直接执行 `/reload` 立即加载最新改动。

## 命令、快捷键与 CLI 参数

| 类型 | 名称 | 行为说明 |
|---|---|---|
| 命令 | `/ask` | 开关持续 Ask 模式（支持从 Plan 模式直接切换）。 |
| 命令 | `/ask <question>` | 执行单次只读问答；在 `agent_settled` 后恢复原模式。 |
| 命令 | `/plan` | 开关持续 Plan 模式（支持从 Ask 模式直接切换）。 |
| 命令 | `/plan <task>` | 进入持续 Plan 模式并立即发送 `<task>` 开始规划。 |
| 命令 | `/todos` | 通知展示当前会话格式化后的 todo 列表。 |
| 命令 | `/todos clear` | 清空全部 todo 并移除 widget。 |
| 快捷键 | `Ctrl+Alt+A` | 切换持续 Ask 模式。 |
| 快捷键 | `Ctrl+Alt+P` | 切换持续 Plan 模式。 |
| CLI 参数 | `--ask` | 以 Ask 模式启动 Pi（优先级高于 `--plan`）。 |
| CLI 参数 | `--plan` | 以 Plan 模式启动 Pi。 |

> 所有模式切换与带任务触发命令均受 `ctx.isIdle()` 保护，避免在流式输出过程中破坏当前回合状态。

## Plan 工作流

1. **理解（Understand）**：使用 `read`（以及活跃的 `grep`/`find`/`ls` 或只读 `bash` 如 `rg`/`fd`/`git log`）探索代码，用 `todo_write` 记录待确认问题，并通过 `ask_user_question` 尽早澄清需求歧义。
2. **设计与验证规划（Design & Verification Planning）**：权衡实现方案、识别边界风险，明确具体实施步骤与验证命令。
3. **保存与展示（Save & Present）**：通过 `write_plan` 将完整 Markdown 计划保存至 `.pi/plans/YYYY-MM-DD-<slug>.md`（每次调用全量更新，文件顶部自动包含 `# <title>` 标题与一句话摘要）。
4. **审批流转（`exit_plan_mode`）**：通过 `ctx.ui.select` 提供 4 个选项：
   - **Approve and execute plan**：立即退出 Plan 模式并在 `agent_settled` 时自动触发实施轮次（若被中止则跳过）。
   - **Approve and exit Plan mode (execute later)**：退出 Plan 模式并等待用户手动输入下一条指令（下一轮自动注入 `devin-mode-exit`）。
   - **Refine plan (provide feedback)**：打开 `ctx.ui.editor`（或回退到 `input`）输入修订意见，保持在 Plan 模式并将反馈返回给 agent。
   - **Stay in Plan mode**：继续留在 Plan 模式。

## 项目结构

```text
pi-devin-modes/
├── index.ts              # 根目录扩展入口（在 Pi 中干净展示为 `pi-devin-modes`）
├── package.json          # Pi 包清单（`pi.extensions`，零第三方运行时依赖）
├── src/
│   ├── index.ts          # 模式状态机、命令、快捷键、CLI 参数与生命周期钩子
│   ├── tools.ts          # 工具注册（write_plan, exit_plan_mode, ask_user_question, todo_write）
│   └── utils.ts          # 纯提示词构造、计划路径安全处理、shell 分段与只读命令校验
├── test/
│   ├── extension.test.ts # 基于 mock ExtensionAPI & ExtensionContext 的集成测试
│   └── utils.test.ts     # 提示词、工具过滤、计划路径与 shell 校验单元测试
├── README.md
├── README.zh-CN.md
├── README.ja.md
├── README.ko.md
├── CHANGELOG.md
└── LICENSE
```

## 开发与测试

`pi-devin-modes` 没有任何第三方运行时依赖（仅使用 Node.js 内置模块，对 Pi 类型仅使用 `import type`），无需运行 `npm install` 即可直接执行测试：

```bash
npm test
```

使用 CLI 直接验证扩展加载情况：

```bash
pi --verbose --list-models
pi --ask --list-models
pi --plan --list-models
```

## 开源协议

[MIT](LICENSE)
