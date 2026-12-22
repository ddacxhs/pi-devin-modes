# pi-devin-modes

**English** | [简体中文](README.zh-CN.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

Devin-style **Ask** and **Plan** modes extension for [Pi](https://pi.dev), bringing structured read-only Q&A, multi-phase implementation planning, interactive clarification prompts, and a prompt-cache-friendly execution model.

## Overview

`pi-devin-modes` adds two dedicated agent modes and four workflow tools to Pi without breaking KV prompt caches during long conversations:

- **Ask Mode (`/devin-ask`)**: Strictly read-only codebase exploration and Q&A. Explains architecture, traces call chains, cites file paths/line numbers, and suggests approaches without modifying files or running mutating commands.
- **Plan Mode (`/devin-plan`)**: Structured 5-phase research and design workflow (`Understand → Design → Verification Planning → Present Plan → Call ExitPlanMode`) backed by `.pi/plans/` Markdown files and interactive user approval before edits begin.

## Features

### Ask Mode

- **Toggle persistent mode**: Run `/devin-ask` (with no arguments) or press `Ctrl+Alt+A` to switch between Normal and Ask mode (or directly switch from Plan mode to Ask mode).
- **Persistent status & manual switching**: The active mode badge (`⚡ normal` / `🔍 ask` / `📝 plan`) renders inline right next to the model and thinking level in Pi's footer (no extra line; falls back to the status bar when custom footers are unavailable). Run `/devin-ask <question>` to enter persistent Ask mode and send `<question>`; the mode stays active across turns until you switch manually via `/devin-mode`, `/devin-ask`, `/devin-plan`, `Ctrl+Alt+A`, `Ctrl+Alt+P`, or `Ctrl+Alt+M`.
- **Startup flag**: Launch Pi directly in Ask mode with `pi --ask` (takes precedence over `--plan` if both are specified).

### Plan Mode

- **Toggle persistent mode**: Run `/devin-plan` (with no arguments) or press `Ctrl+Alt+P` to toggle Plan mode (or switch directly from Ask mode).
- **Start a planning task**: Run `/devin-plan <task>` to enter persistent Plan mode and immediately send `<task>` for multi-turn research, clarification, and plan refinement.
- **Strict read-only until approved**: Read-only allowlisted `bash` commands run automatically; all mutating tools and non-read-only `bash` commands are strictly blocked until the user explicitly approves via `exit_plan_mode` (or switches modes manually).
- **Startup flag**: Launch Pi directly in Plan mode with `pi --plan`.

### Built-in Workflow Tools

| Tool | Active Availability | Callable Modes | Purpose |
|---|---|---|---|
| `write_plan` | Lazy (`defaultActive: false`; activated on first mode switch) | Plan only | Creates or overwrites the Markdown plan file in `.pi/plans/YYYY-MM-DD-<slug>.md` with path-traversal protection. |
| `exit_plan_mode` | Lazy (`defaultActive: false`; activated on first mode switch) | Plan only | Prompts the user to approve & execute, approve & exit, refine with feedback, or stay in Plan mode. |
| `ask_user_question` | Lazy (`defaultActive: false`, `readOnlyHint: true`; activated on first mode switch) | All modes (once activated) | Asks 1–4 structured single- or multi-select clarification questions with custom `"Other"` input (falls back to plain text without UI). |
| `todo_write` | Lazy (`defaultActive: false`, `readOnlyHint: true`; activated on first mode switch) | All modes (once activated) | Replaces the session branch todo list and updates the live Pi widget (`pending`, `in_progress`, `completed`, `cancelled`). |

> Conditional prompt rendering automatically adapts Ask and Plan guidance to whichever optional tools (`grep`, `find`, `ls`, `web_search`, `todo_write`, `ask_user_question`, `write_plan`, `exit_plan_mode`) are active in the current session.

### Prompt-Cache-Friendly Architecture

Switching modes mid-session in naive extensions invalidates prefix KV caches by altering system prompts, mutating tool declarations, or pruning history. `pi-devin-modes` avoids all three:

1. **Zero Idle Overhead & Frozen After Activation**: On a normal startup, all 4 workflow tools stay inactive (`defaultActive: false`) and Pi's built-in footer remains untouched. Once you manually switch modes (`/devin-mode`, `/devin-ask`, `/devin-plan`, `Ctrl+Alt+A/P/M`, or `--ask`/`--plan`), the 4 tools are activated once and remain frozen across all subsequent mode switches (`normal ↔ ask ↔ plan`) without ever calling `setActiveTools()` again.
2. **Append-Only Mode Context**: Instead of mutating `systemPromptOptions.sections` or filtering past messages via a `context` hook, `before_agent_start` appends an implicit tail message (`customType: "devin-mode-context"`, `display: false`) on user-initiated turns while Ask or Plan mode is active.
3. **One-Time Exit Notice**: On the first Normal-mode user turn after leaving an active Ask/Plan context (except when `exit_plan_mode` immediately triggers implementation), `before_agent_start` appends a single `devin-mode-exit` message clearing prior read-only constraints.

### Security & Tool Enforcement Matrix

Mode restrictions are strictly enforced at runtime via `tool_call` hooks and tool execution guards:

| Tool / Action | Normal Mode | Ask Mode | Plan Mode |
|---|---|---|---|
| `read`, `grep`, `find`, `ls` | Allowed | Allowed | Allowed |
| `edit`, `write`, `powershell` | Allowed | Blocked | Blocked |
| Read-only `bash` (allowlisted, quote-aware segments) | Allowed | Allowed | Allowed |
| Mutating / non-allowlisted `bash` | Allowed | Blocked | Blocked (until approved via `exit_plan_mode`) |
| `write_plan`, `exit_plan_mode` | Blocked | Blocked | Allowed |
| `ask_user_question`, `todo_write` | Allowed | Allowed | Allowed |
| Other MCP / extension tools (`readOnlyHint === true`) | Allowed | Allowed | Allowed |
| Other MCP / extension tools (missing or `readOnlyHint !== true`, e.g. `codemode`) | Allowed | Blocked | Blocked |

### Branch-Aware Session Persistence

State (`mode`, active `.pi/plans/` metadata validated against path traversal, `todos`, and exit-notice flags) is saved to the session branch via `pi.appendEntry("devin-modes", ...)` and restored automatically on `session_start` and `session_tree` (including backward compatibility with legacy `ask-mode` entries).

## Installation

Follows the [Pi package specification](https://pi.dev) (`pi-package`). Choose any of the standard Pi installation sources:

### 1. From npm (user settings: `~/.pi/agent/settings.json`)

```bash
pi install npm:pi-devin-modes
```

### 2. From Git / GitHub

```bash
pi install git:github.com/ddacxhs/pi-devin-modes
# Or using an HTTPS URL:
pi install https://github.com/ddacxhs/pi-devin-modes
# Pin to a specific tag or commit:
pi install git:github.com/ddacxhs/pi-devin-modes@v1.1.0
```

### 3. Project-local installation (`.pi/settings.json`, requires project trust)

```bash
pi install -l npm:pi-devin-modes
# or
pi install -l git:github.com/ddacxhs/pi-devin-modes
```

### 4. Try without installing (`-e`)

```bash
pi -e npm:pi-devin-modes
# or
pi -e git:github.com/ddacxhs/pi-devin-modes
```

### 5. From a local clone (development / contributing)

```bash
git clone https://github.com/ddacxhs/pi-devin-modes.git
pi install ./pi-devin-modes
```

### Manage & Reload

```bash
pi list                        # List installed packages
pi update --extensions         # Reconcile and update installed extensions
pi config                      # Enable/disable package resources (or --local for project scope)
pi remove npm:pi-devin-modes   # Uninstall (replace with git: or local path if installed that way)
```

If Pi is already running, execute `/reload` inside your session to load changes immediately.

## Commands, Shortcuts & CLI Flags

| Interface | Name | Behavior |
|---|---|---|
| Command | `/devin-mode` | Open an interactive menu to switch between `normal`, `ask`, and `plan`. |
| Command | `/devin-mode <normal\|ask\|plan>` | Switch directly to the specified mode (aliases: `code`, `default` → `normal`). |
| Command | `/devin-ask` | Toggle persistent Ask mode on/off (switches cleanly from Plan mode). |
| Command | `/devin-ask <question>` | Enter persistent Ask mode and send `<question>` immediately. |
| Command | `/devin-plan` | Toggle persistent Plan mode on/off (switches cleanly from Ask mode). |
| Command | `/devin-plan <task>` | Enter persistent Plan mode and send `<task>` immediately. |
| Command | `/devin-todos` | Notify with a formatted summary of current session todos. |
| Command | `/devin-todos clear` | Clear all todos and remove the todo widget. |
| Shortcut | `Ctrl+Alt+A` | Toggle persistent Ask mode. |
| Shortcut | `Ctrl+Alt+P` | Toggle persistent Plan mode. |
| Shortcut | `Ctrl+Alt+M` | Cycle modes (`normal → ask → plan → normal`). |
| CLI Flag | `--ask` | Start Pi in Ask mode (priority over `--plan`). |
| CLI Flag | `--plan` | Start Pi in Plan mode. |

> Mode switches and `/devin-ask` / `/devin-plan` task invocations are guarded by `ctx.isIdle()` so active streaming turns are never corrupted mid-flight.

## Plan Workflow

1. **Understand**: Explore with `read` (and `grep`/`find`/`ls` or read-only `bash` like `rg`/`fd`/`git log`), track open questions with `todo_write`, and clarify ambiguities early with `ask_user_question`.
2. **Design & Verification Planning**: Evaluate tradeoffs, identify edge cases, define concrete implementation steps and verification commands.
3. **Save & Present**: Persist the full Markdown plan via `write_plan` into `.pi/plans/YYYY-MM-DD-<slug>.md` (replaces the file on each update; `# <title>` heading + one-sentence summary header).
4. **Approval (`exit_plan_mode`)**: Presents four choices via `ctx.ui.select`:
   - **Approve and execute plan**: Exits Plan mode immediately and triggers the implementation turn on `agent_settled` (skipped if aborted).
   - **Approve and exit Plan mode (execute later)**: Exits Plan mode and waits for manual user input (sends `devin-mode-exit` on the next user turn).
   - **Refine plan (provide feedback)**: Opens `ctx.ui.editor` (or `input` fallback) and returns revision notes to the agent while staying in Plan mode.
   - **Stay in Plan mode**: Keeps Plan mode active.

## Project Structure

```text
pi-devin-modes/
├── index.ts              # Root extension entrypoint (displays as `pi-devin-modes` in Pi)
├── package.json          # Pi package manifest (`pi.extensions`, zero runtime dependencies)
├── src/
│   ├── footer.ts         # Custom inline footer rendering mode badge next to model & thinking level
│   ├── index.ts          # Mode state machine, commands, shortcuts, flags, lifecycle hooks
│   ├── tools.ts          # Tool registrations (write_plan, exit_plan_mode, ask_user_question, todo_write)
│   └── utils.ts          # Pure prompt builders, plan path helpers, shell segment & command validator
├── test/
│   ├── extension.test.ts # Integration tests with mock ExtensionAPI & ExtensionContext
│   ├── footer.test.ts    # Unit tests for ANSI width, truncation, and inline footer rendering
│   └── utils.test.ts     # Unit tests for prompts, tool checks, plan paths, shell validator
├── README.md
├── README.zh-CN.md
├── README.ja.md
├── README.ko.md
├── CHANGELOG.md
└── LICENSE
```

## Development & Testing

`pi-devin-modes` has zero third-party runtime dependencies (Node.js built-ins only, with `import type` for Pi types), so tests execute directly on Node.js without `npm install`:

```bash
npm test
```

Verify Pi extension loading directly from the CLI:

```bash
pi --verbose --list-models
pi --ask --list-models
pi --plan --list-models
```

## License

[MIT](LICENSE)
