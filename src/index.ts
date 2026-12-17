/**
 * pi-devin-modes
 *
 * Prompt-cache-friendly Devin-style Ask and Plan modes extension for Pi:
 * - Tool declarations stay frozen across the entire session (never calls setActiveTools)
 * - Mode prompts and exit notices are appended via before_agent_start custom messages
 *   without touching systemPromptOptions or pruning history
 * - `/ask` (no args): Toggle persistent Ask mode (strict read-only)
 * - `/ask <question>`: Run a one-shot read-only query and restore previous mode on agent_settled
 * - `/plan` (no args): Toggle persistent Plan mode (exploration + planning + approval before edits)
 * - `/plan <task>`: Enter persistent Plan mode and immediately send <task>
 * - `/todos [clear]`: View or clear the active todo list
 * - `Ctrl+Alt+A` / `Ctrl+Alt+P`: Toggle Ask / Plan mode
 * - `--ask` / `--plan`: Start Pi in Ask or Plan mode
 * - Tools: `write_plan`, `exit_plan_mode`, `ask_user_question`, `todo_write`
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerDevinModeTools } from "./tools.ts";
import {
	buildAskModePrompt,
	buildNormalModeExitNotice,
	buildPlanExecutionPrompt,
	buildPlanModePrompt,
	detectPromptToolAvailability,
	formatTodoSummary,
	formatTodoWidgetLines,
	isSafeReadOnlyCommand,
	isToolAllowedInAskMode,
	isToolAllowedInPlanMode,
	PLAN_ONLY_TOOL_SET,
	resolveSafePlanPath,
	type AgentMode,
	type PlanMetadata,
	type TodoItem,
} from "./utils.ts";

const DEVIN_MODES_ENTRY_TYPE = "devin-modes";
const LEGACY_ASK_MODE_ENTRY_TYPE = "ask-mode";
const MODE_CONTEXT_CUSTOM_TYPE = "devin-mode-context";
const MODE_EXIT_CUSTOM_TYPE = "devin-mode-exit";
const STATUS_KEY = "devin-modes";
const TODO_WIDGET_KEY = "devin-modes-todos";

interface DevinModesEntryData {
	mode?: AgentMode;
	currentPlan?: PlanMetadata;
	todos?: TodoItem[];
	hasInjectedRestrictedContext?: boolean;
	needsNormalModeNotice?: boolean;
	lastExitedMode?: "ask" | "plan";
	// Legacy field from ask-mode v0.1.0
	enabled?: boolean;
}

interface SessionBranchEntry {
	type: string;
	customType?: string;
	data?: DevinModesEntryData;
}

export default function devinModesExtension(pi: ExtensionAPI): void {
	let persistentMode: AgentMode = "normal";
	let oneShotAskActive = false;
	let currentPlan: PlanMetadata | undefined;
	let todos: TodoItem[] = [];
	let hasInjectedRestrictedContext = false;
	let needsNormalModeNotice = false;
	let lastExitedMode: "ask" | "plan" | undefined;
	let pendingExecution: { plan?: PlanMetadata; summary?: string } | undefined;

	function getEffectiveMode(): AgentMode {
		return oneShotAskActive ? "ask" : persistentMode;
	}

	function updateStatusAndWidget(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;

		if (oneShotAskActive) {
			ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("accent", "🔍 ask (once)"));
		} else if (persistentMode === "ask") {
			ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("warning", "🔍 ask"));
		} else if (persistentMode === "plan") {
			ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("warning", "📝 plan"));
		} else {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		}

		if (typeof ctx.ui.setWidget === "function") {
			if (todos.length === 0) {
				ctx.ui.setWidget(TODO_WIDGET_KEY, undefined);
			} else {
				const plainLines = formatTodoWidgetLines(todos);
				const styledLines = todos.map((item, index) => {
					const line = plainLines[index] ?? item.content;
					if (item.status === "completed") {
						const content =
							typeof ctx.ui.theme.strikethrough === "function"
								? ctx.ui.theme.strikethrough(line)
								: line;
						return ctx.ui.theme.fg("success", content);
					}
					if (item.status === "in_progress") {
						return ctx.ui.theme.fg("accent", line);
					}
					if (item.status === "cancelled") {
						const content =
							typeof ctx.ui.theme.strikethrough === "function"
								? ctx.ui.theme.strikethrough(line)
								: line;
						return ctx.ui.theme.fg("dim", content);
					}
					return ctx.ui.theme.fg("muted", line);
				});
				ctx.ui.setWidget(TODO_WIDGET_KEY, styledLines);
			}
		}
	}

	function persistState(): void {
		pi.appendEntry(DEVIN_MODES_ENTRY_TYPE, {
			mode: persistentMode,
			currentPlan,
			todos,
			hasInjectedRestrictedContext,
			needsNormalModeNotice,
			lastExitedMode,
		});
	}

	function switchPersistentMode(target: "ask" | "plan", ctx: ExtensionContext): boolean {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before switching modes.", "warning");
			}
			return false;
		}

		const previousMode = persistentMode;
		const nextMode: AgentMode = previousMode === target ? "normal" : target;
		persistentMode = nextMode;
		oneShotAskActive = false;
		pendingExecution = undefined;

		if (nextMode === "normal") {
			if (hasInjectedRestrictedContext && (previousMode === "ask" || previousMode === "plan")) {
				needsNormalModeNotice = true;
				lastExitedMode = previousMode;
			}
			hasInjectedRestrictedContext = false;
		} else {
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
		}

		updateStatusAndWidget(ctx);
		persistState();

		if (ctx.hasUI) {
			if (nextMode === "ask") {
				ctx.ui.notify("Ask mode enabled (read-only). File modifications are blocked.", "info");
			} else if (nextMode === "plan") {
				ctx.ui.notify("Plan mode enabled. Research & plan with write_plan; exit via exit_plan_mode or /plan.", "info");
			} else {
				ctx.ui.notify("Returned to normal mode. Full editing access is active.", "info");
			}
		}
		return true;
	}

	function runOneShotAsk(question: string, ctx: ExtensionContext): void {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before running /ask <question>.", "warning");
			}
			return;
		}

		if (persistentMode === "ask") {
			pi.sendUserMessage(question);
			return;
		}

		oneShotAskActive = true;
		updateStatusAndWidget(ctx);

		try {
			pi.sendUserMessage(question);
		} catch (error) {
			oneShotAskActive = false;
			updateStatusAndWidget(ctx);
			throw error;
		}
	}

	function runPlanTask(task: string, ctx: ExtensionContext): void {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before running /plan <task>.", "warning");
			}
			return;
		}

		if (persistentMode !== "plan") {
			persistentMode = "plan";
			oneShotAskActive = false;
			pendingExecution = undefined;
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
			updateStatusAndWidget(ctx);
			persistState();
			if (ctx.hasUI) {
				ctx.ui.notify("Plan mode enabled for task planning.", "info");
			}
		}

		pi.sendUserMessage(task);
	}

	function restoreFromBranch(ctx: ExtensionContext): { hasPersistedEntry: boolean } {
		oneShotAskActive = false;
		persistentMode = "normal";
		currentPlan = undefined;
		todos = [];
		hasInjectedRestrictedContext = false;
		needsNormalModeNotice = false;
		lastExitedMode = undefined;
		pendingExecution = undefined;

		const branch = ctx.sessionManager.getBranch() as SessionBranchEntry[];
		const entry = branch
			.filter(
				(item) =>
					item.type === "custom" &&
					(item.customType === DEVIN_MODES_ENTRY_TYPE || item.customType === LEGACY_ASK_MODE_ENTRY_TYPE),
			)
			.pop();

		if (entry?.data) {
			if (entry.customType === LEGACY_ASK_MODE_ENTRY_TYPE) {
				persistentMode = entry.data.enabled === true ? "ask" : "normal";
				hasInjectedRestrictedContext = persistentMode === "ask";
			} else {
				const rawMode = entry.data.mode;
				persistentMode = rawMode === "ask" || rawMode === "plan" ? rawMode : "normal";
				const savedPlan = entry.data.currentPlan;
				if (savedPlan && typeof savedPlan.relativePath === "string") {
					const safePath = resolveSafePlanPath(ctx.cwd, savedPlan.relativePath);
					if (safePath) {
						currentPlan = { ...savedPlan };
					}
				}
				todos = Array.isArray(entry.data.todos) ? entry.data.todos.map((item) => ({ ...item })) : [];
				hasInjectedRestrictedContext = entry.data.hasInjectedRestrictedContext === true;
				needsNormalModeNotice = entry.data.needsNormalModeNotice === true;
				lastExitedMode =
					entry.data.lastExitedMode === "ask" || entry.data.lastExitedMode === "plan"
						? entry.data.lastExitedMode
						: undefined;
			}
		}

		return {
			hasPersistedEntry: entry !== undefined,
		};
	}

	// Register 4 Devin workflow tools (frozen as defaultActive: true)
	registerDevinModeTools(pi, {
		getEffectiveMode,
		getCurrentPlan: () => currentPlan,
		setCurrentPlan: (plan, ctx) => {
			currentPlan = plan;
			updateStatusAndWidget(ctx);
			persistState();
		},
		getTodos: () => todos.map((item) => ({ ...item })),
		setTodos: (nextTodos, ctx) => {
			todos = nextTodos.map((item) => ({ ...item }));
			updateStatusAndWidget(ctx);
			persistState();
		},
		approveAndExitPlan: (ctx, executeAfterExit, summary) => {
			persistentMode = "normal";
			oneShotAskActive = false;
			if (!executeAfterExit && hasInjectedRestrictedContext) {
				needsNormalModeNotice = true;
				lastExitedMode = "plan";
			} else {
				needsNormalModeNotice = false;
				lastExitedMode = undefined;
			}
			hasInjectedRestrictedContext = false;
			pendingExecution = executeAfterExit ? { plan: currentPlan, summary } : undefined;
			updateStatusAndWidget(ctx);
			persistState();
		},
	});

	// Flags
	pi.registerFlag("ask", {
		description: "Start in Ask mode (read-only Q&A)",
		type: "boolean",
		default: false,
	});

	pi.registerFlag("plan", {
		description: "Start in Plan mode (research & planning)",
		type: "boolean",
		default: false,
	});

	// Shortcuts
	pi.registerShortcut("ctrl+alt+a", {
		description: "Toggle Ask mode (read-only Q&A)",
		handler: async (ctx) => {
			switchPersistentMode("ask", ctx);
		},
	});

	pi.registerShortcut("ctrl+alt+p", {
		description: "Toggle Plan mode (research & planning)",
		handler: async (ctx) => {
			switchPersistentMode("plan", ctx);
		},
	});

	// Commands
	pi.registerCommand("ask", {
		description: "Toggle Ask mode (read-only) or run a one-shot read-only question: /ask [question]",
		handler: async (args, ctx) => {
			const question = args.trim();
			if (!question) {
				switchPersistentMode("ask", ctx);
				return;
			}
			runOneShotAsk(question, ctx);
		},
	});

	pi.registerCommand("plan", {
		description: "Toggle Plan mode or start planning a task: /plan [task]",
		handler: async (args, ctx) => {
			const task = args.trim();
			if (!task) {
				switchPersistentMode("plan", ctx);
				return;
			}
			runPlanTask(task, ctx);
		},
	});

	pi.registerCommand("todos", {
		description: "View or clear current session todos: /todos [clear]",
		handler: async (args, ctx) => {
			if (args.trim().toLowerCase() === "clear") {
				todos = [];
				updateStatusAndWidget(ctx);
				persistState();
				if (ctx.hasUI) {
					ctx.ui.notify("Cleared all todos.", "info");
				}
				return;
			}

			if (ctx.hasUI) {
				ctx.ui.notify(`Todos:\n${formatTodoSummary(todos)}`, "info");
			}
		},
	});

	// Append mode context or one-time exit notice at the tail of user-initiated runs.
	// Never edits systemPromptOptions or strips history, preserving the KV prompt cache prefix.
	pi.on("before_agent_start", async (event) => {
		if (event.messageType !== "user") return;

		const effectiveMode = getEffectiveMode();
		if (effectiveMode === "ask") {
			hasInjectedRestrictedContext = true;
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
			return {
				message: {
					customType: MODE_CONTEXT_CUSTOM_TYPE,
					content: buildAskModePrompt({
						isOneShot: oneShotAskActive && persistentMode !== "ask",
						tools: detectPromptToolAvailability(pi.getActiveTools()),
					}),
					display: false,
				},
			};
		}

		if (effectiveMode === "plan") {
			hasInjectedRestrictedContext = true;
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
			return {
				message: {
					customType: MODE_CONTEXT_CUSTOM_TYPE,
					content: buildPlanModePrompt({
						tools: detectPromptToolAvailability(pi.getActiveTools()),
						planFilePath: currentPlan?.relativePath,
					}),
					display: false,
				},
			};
		}

		if (needsNormalModeNotice) {
			const exited = lastExitedMode;
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
			persistState();
			return {
				message: {
					customType: MODE_EXIT_CUSTOM_TYPE,
					content: buildNormalModeExitNotice(exited),
					display: false,
				},
			};
		}
	});

	// Hard enforcement boundary for tool restrictions and bash rules
	pi.on("tool_call", async (event, ctx) => {
		const effectiveMode = getEffectiveMode();

		if (effectiveMode !== "plan" && PLAN_ONLY_TOOL_SET.has(event.toolName)) {
			return {
				block: true,
				reason: `Tool "${event.toolName}" is only available in Plan mode. Enter Plan mode with /plan first.`,
			};
		}

		if (effectiveMode === "normal") {
			return;
		}

		if (event.toolName === "bash") {
			const input = event.input as { command?: unknown } | undefined;
			const command = typeof input?.command === "string" ? input.command : "";

			if (isSafeReadOnlyCommand(command)) {
				return;
			}

			if (effectiveMode === "ask") {
				return {
					block: true,
					reason: `Ask mode (read-only): bash command blocked. Only read-only commands are allowed. Exit Ask mode with /ask to run mutating commands.\nCommand: ${command}`,
				};
			}

			// Plan mode: request explicit user approval when interactive UI is available
			if (ctx.hasUI && typeof ctx.ui.confirm === "function") {
				const approved = await ctx.ui.confirm(
					"Plan mode: approve non-read-only bash command?",
					`This command is not in the read-only allowlist:\n\n${command}\n\nAllow running it in Plan mode?`,
				);
				if (approved) {
					return;
				}
				return {
					block: true,
					reason: `Plan mode: user declined running non-read-only bash command.\nCommand: ${command}`,
				};
			}

			return {
				block: true,
				reason: `Plan mode: non-read-only bash command blocked without interactive approval.\nCommand: ${command}`,
			};
		}

		const allowed =
			effectiveMode === "ask"
				? isToolAllowedInAskMode(event.toolName, pi.getAllTools())
				: isToolAllowedInPlanMode(event.toolName, pi.getAllTools());

		if (!allowed) {
			const modeLabel = effectiveMode === "ask" ? "Ask mode" : "Plan mode";
			const exitCmd = effectiveMode === "ask" ? "/ask" : "/plan";
			return {
				block: true,
				reason: `${modeLabel}: tool "${event.toolName}" is disabled because it may modify files or external state. Exit ${modeLabel} with ${exitCmd} to use it.`,
			};
		}
	});

	// Finalize one-shot Ask queries and trigger post-approval plan execution
	pi.on("agent_settled", async (event, ctx) => {
		if (oneShotAskActive) {
			oneShotAskActive = false;
			if (persistentMode === "normal" && hasInjectedRestrictedContext) {
				needsNormalModeNotice = true;
				lastExitedMode = "ask";
				hasInjectedRestrictedContext = false;
				persistState();
			}
			updateStatusAndWidget(ctx);
		}

		if (pendingExecution) {
			const pending = pendingExecution;
			pendingExecution = undefined;
			if (!event.aborted && getEffectiveMode() === "normal") {
				pi.sendUserMessage(buildPlanExecutionPrompt(pending.plan, pending.summary));
			}
		}
	});

	// Restore branch state and apply CLI flags on session start
	pi.on("session_start", async (_event, ctx) => {
		const { hasPersistedEntry } = restoreFromBranch(ctx);

		if (!hasPersistedEntry) {
			if (pi.getFlag("ask") === true) {
				persistentMode = "ask";
			} else if (pi.getFlag("plan") === true) {
				persistentMode = "plan";
			}
		}

		updateStatusAndWidget(ctx);
	});

	// Restore branch state when switching tree nodes
	pi.on("session_tree", async (_event, ctx) => {
		restoreFromBranch(ctx);
		updateStatusAndWidget(ctx);
	});
}
