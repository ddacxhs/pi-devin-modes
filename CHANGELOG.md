# Changelog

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
