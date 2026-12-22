# Changelog

## [1.1.0]

### Breaking Changes
- Prefixed all slash commands to avoid collisions with other Pi extensions (no unprefixed aliases retained):
  - `/mode` → `/devin-mode`
  - `/ask` → `/devin-ask`
  - `/plan` → `/devin-plan`
  - `/todos` → `/devin-todos`
- `/devin-ask <question>` now stays in persistent Ask mode until manually switched, instead of auto-exiting after one turn.
- Removed the `ctx.ui.confirm` bypass for non-read-only `bash` commands in Plan mode; all write tools and non-read-only commands are strictly blocked until explicit plan approval via `exit_plan_mode` or a manual mode switch.

### Added
- `/devin-mode [normal|ask|plan]` command (interactive selector or direct switch; aliases `code` and `default` → `normal`) and `Ctrl+Alt+M` shortcut to cycle modes (`normal → ask → plan → normal`).
- Inline footer mode badge (`src/footer.ts`) rendered next to the model and thinking level on line 2 (`⚡ normal` / `🔍 ask` / `📝 plan`), with zero runtime dependencies and graceful fallback to `ctx.ui.setStatus` when `setFooter` is absent or a no-op (e.g. RPC mode).
- `test/footer.test.ts` covering width/truncation helpers, token/cwd formatting, mode badges, and footer line rendering.

### Changed
- Lazy default-inactive lifecycle: all 4 tools (`write_plan`, `exit_plan_mode`, `ask_user_question`, `todo_write`) now register with `defaultActive: false` and Pi's built-in footer stays untouched until the first manual mode switch or `--ask` / `--plan`. Once activated, tool declarations remain frozen across mode transitions to preserve KV prompt caches; switching to an unactivated branch via `session_tree` restores the default inactive state.
- Completed/cancelled todos (`areAllTodosDone`) now stay visible at turn end and auto-clear on the next user-initiated message, while unfinished (`pending` / `in_progress`) todos persist across turns.
- Updated `README.md`, `README.zh-CN.md`, `README.ja.md`, and `README.ko.md` to document the new commands, lazy activation, inline footer, and strict Plan mode behavior.

## [1.0.0]

- Initial `pi-devin-modes` release combining Devin-style **Ask** and **Plan** modes for Pi:
  - Dual `/ask` command (`Ctrl+Alt+A`, `--ask`): persistent read-only Q&A mode and one-shot `/ask <question>` restoration via `agent_settled`.
  - Dual `/plan` command (`Ctrl+Alt+P`, `--plan`): persistent multi-phase planning mode with `ctx.ui.confirm` approval for non-read-only `bash` commands.
  - Built-in workflow tools in `src/tools.ts`:
    - `write_plan` (Plan-only execution; stores Markdown plans under `.pi/plans/` with path-traversal protection).
    - `exit_plan_mode` (Plan-only execution; interactive 4-option approval flow with automatic post-exit implementation trigger).
    - `ask_user_question` (always available, `readOnlyHint: true`; structured single/multi-select UI with `"Other"` input).
    - `todo_write` (always available, `readOnlyHint: true`; live todo widget + `/todos [clear]`).
  - Prompt-cache-friendly architecture: frozen `defaultActive: true` tool declarations (zero `setActiveTools` calls), append-only `before_agent_start` context messages (`devin-mode-context`), and one-time `devin-mode-exit` notices without touching `systemPromptOptions` or pruning history.
  - Quote-aware segmented read-only `bash` allowlist validator (`src/utils.ts`) and `tool_call` enforcement blocking `edit`/`write`/`powershell` and non-`readOnlyHint` custom/MCP tools.
  - Root `index.ts` entrypoint for clean package display in Pi and branch-aware session persistence (`session_start` / `session_tree`, compatible with legacy `ask-mode` entries).
