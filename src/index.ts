/**
 * pi-devin-modes
 *
 * Prompt-cache-friendly Devin-style Ask and Plan modes extension for Pi:
 * - Inactive by default on startup (4 workflow tools start with defaultActive: false, built-in footer stays untouched)
 * - Activates on the first manual mode switch (`/devin-mode`, `/devin-ask`, `/devin-plan`, shortcuts, or `--ask` / `--plan`),
 *   then keeps tool declarations frozen across mode transitions to preserve KV prompt caches
 * - Mode prompts and exit notices are appended via before_agent_start custom messages
 *   without touching systemPromptOptions or pruning history
 * - Once activated, status renders inline next to model & thinking level in Pi's footer
 * - `/devin-mode [normal|ask|plan]`: Switch mode interactively or directly
 * - `/devin-ask [question]`: Toggle persistent Ask mode (strict read-only) or send a question in Ask mode
 * - `/devin-plan [task]`: Toggle persistent Plan mode (strict read-only until approved) or start planning a task
 * - `/devin-todos [clear]`: View or clear the active todo list
 * - `Ctrl+Alt+A` / `Ctrl+Alt+P` / `Ctrl+Alt+M`: Toggle Ask, toggle Plan, or cycle mode (normal → ask → plan)
 * - `--ask` / `--plan`: Start Pi in Ask or Plan mode
 * - Tools: `write_plan`, `exit_plan_mode`, `ask_user_question`, `todo_write`
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createDevinModesFooter, formatModeBadge } from "./footer.ts";
import { registerDevinModeTools } from "./tools.ts";
import {
	ALL_DEVIN_MODE_TOOLS,
	ALL_DEVIN_MODE_TOOL_SET,
	areAllTodosDone,
	buildAskModePrompt,
	buildNormalModeExitNotice,
	buildPlanExecutionPrompt,
	buildPlanModePrompt,
	detectPromptToolAvailability,
	formatTodoSummary,
	formatTodoWidgetLines,
	getNextMode,
	isSafeReadOnlyCommand,
	isToolAllowedInAskMode,
	isToolAllowedInPlanMode,
	parseAgentMode,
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
	activated?: boolean;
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

const MODE_MENU_OPTIONS: ReadonlyArray<{ mode: AgentMode; label: string }> = [
	{ mode: "normal", label: "⚡ normal — Full editing and command access" },
	{ mode: "ask", label: "🔍 ask — Strict read-only Q&A" },
	{ mode: "plan", label: "📝 plan — Strict read-only research & planning until approved" },
];

export default function devinModesExtension(pi: ExtensionAPI): void {
	let pluginActivated = false;
	let persistentMode: AgentMode = "normal";
	let currentPlan: PlanMetadata | undefined;
	let todos: TodoItem[] = [];
	let hasInjectedRestrictedContext = false;
	let needsNormalModeNotice = false;
	let lastExitedMode: "ask" | "plan" | undefined;
	let pendingExecution: { plan?: PlanMetadata; summary?: string } | undefined;
	let latestCtx: ExtensionContext | undefined;
	let footerTui: { requestRender: () => void } | undefined;
	let customFooterInstalled = false;

	function getEffectiveMode(): AgentMode {
		return persistentMode;
	}

	function syncPluginToolActivation(shouldBeActive: boolean): void {
		const active = pi.getActiveTools();
		if (shouldBeActive) {
			const missing = ALL_DEVIN_MODE_TOOLS.filter((name) => !active.includes(name));
			if (missing.length > 0) {
				pi.setActiveTools([...active, ...missing]);
			}
			return;
		}

		const hasPluginTools = ALL_DEVIN_MODE_TOOLS.some((name) => active.includes(name));
		if (hasPluginTools) {
			pi.setActiveTools(active.filter((name) => !ALL_DEVIN_MODE_TOOL_SET.has(name)));
		}
	}

	function ensureCustomFooter(ctx: ExtensionContext): void {
		latestCtx = ctx;
		if (!ctx.hasUI || customFooterInstalled || typeof ctx.ui.setFooter !== "function") {
			return;
		}
		ctx.ui.setFooter(
			createDevinModesFooter({
				getMode: () => persistentMode,
				getCtx: () => latestCtx,
				getThinkingLevel: () =>
					typeof pi.getThinkingLevel === "function" ? pi.getThinkingLevel() : latestCtx?.thinkingLevel,
				getSessionName: () => (typeof pi.getSessionName === "function" ? pi.getSessionName() : undefined),
				statusKey: STATUS_KEY,
				onMount: (tui) => {
					customFooterInstalled = true;
					footerTui = tui;
				},
				onDispose: () => {
					customFooterInstalled = false;
					footerTui = undefined;
				},
			}),
		);
	}

	function updateStatusAndWidget(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;

		if (!pluginActivated) {
			if (customFooterInstalled && typeof ctx.ui.setFooter === "function") {
				ctx.ui.setFooter(undefined);
			}
			ctx.ui.setStatus(STATUS_KEY, undefined);
		} else {
			ensureCustomFooter(ctx);
			if (customFooterInstalled) {
				// Clear the separate status line so mode renders inline next to model/thinking level only
				ctx.ui.setStatus(STATUS_KEY, undefined);
				footerTui?.requestRender();
			} else {
				ctx.ui.setStatus(STATUS_KEY, formatModeBadge(persistentMode, ctx.ui.theme));
			}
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
			activated: pluginActivated,
			mode: persistentMode,
			currentPlan,
			todos,
			hasInjectedRestrictedContext,
			needsNormalModeNotice,
			lastExitedMode,
		});
	}

	function setPersistentMode(nextMode: AgentMode, ctx: ExtensionContext): boolean {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before switching modes.", "warning");
			}
			return false;
		}

		const wasActivated = pluginActivated;
		if (wasActivated && nextMode === persistentMode) {
			updateStatusAndWidget(ctx);
			if (ctx.hasUI) {
				ctx.ui.notify(`Already in ${nextMode} mode.`, "info");
			}
			return true;
		}

		const previousMode = persistentMode;
		pluginActivated = true;
		persistentMode = nextMode;
		pendingExecution = undefined;
		syncPluginToolActivation(true);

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
				ctx.ui.notify(
					"Ask mode enabled (persistent, strict read-only). Switch manually via /devin-mode, /devin-ask, or Ctrl+Alt+M.",
					"info",
				);
			} else if (nextMode === "plan") {
				ctx.ui.notify(
					"Plan mode enabled (persistent, strict read-only until approved). Use write_plan & exit_plan_mode, or switch via /devin-mode / Ctrl+Alt+M.",
					"info",
				);
			} else if (!wasActivated) {
				ctx.ui.notify("pi-devin-modes activated in normal mode. Workflow tools are now active.", "info");
			} else {
				ctx.ui.notify("Switched to normal mode. Full editing access is active.", "info");
			}
		}
		return true;
	}

	function togglePersistentMode(target: "ask" | "plan", ctx: ExtensionContext): boolean {
		return setPersistentMode(persistentMode === target ? "normal" : target, ctx);
	}

	function cyclePersistentMode(ctx: ExtensionContext): boolean {
		return setPersistentMode(getNextMode(persistentMode), ctx);
	}

	function runAskQuestion(question: string, ctx: ExtensionContext): void {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before running /devin-ask <question>.", "warning");
			}
			return;
		}

		if (persistentMode !== "ask") {
			if (!setPersistentMode("ask", ctx)) {
				return;
			}
		}

		pi.sendUserMessage(question);
	}

	function runPlanTask(task: string, ctx: ExtensionContext): void {
		if (!ctx.isIdle()) {
			if (ctx.hasUI) {
				ctx.ui.notify("Agent is busy. Wait for the current turn to finish before running /devin-plan <task>.", "warning");
			}
			return;
		}

		if (persistentMode !== "plan") {
			if (!setPersistentMode("plan", ctx)) {
				return;
			}
		}

		pi.sendUserMessage(task);
	}

	function restoreFromBranch(ctx: ExtensionContext): { hasPersistedEntry: boolean } {
		pluginActivated = false;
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
				pluginActivated = persistentMode === "ask";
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
				const inferredActive =
					persistentMode !== "normal" ||
					todos.length > 0 ||
					currentPlan !== undefined ||
					hasInjectedRestrictedContext ||
					needsNormalModeNotice;
				pluginActivated =
					entry.data.activated === true || (entry.data.activated !== false && inferredActive);
			}
		}

		return {
			hasPersistedEntry: entry !== undefined,
		};
	}

	// Register 4 Devin workflow tools (defaultActive: false; activated lazily on first mode switch)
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
			togglePersistentMode("ask", ctx);
		},
	});

	pi.registerShortcut("ctrl+alt+p", {
		description: "Toggle Plan mode (research & planning)",
		handler: async (ctx) => {
			togglePersistentMode("plan", ctx);
		},
	});

	pi.registerShortcut("ctrl+alt+m", {
		description: "Cycle mode (normal → ask → plan)",
		handler: async (ctx) => {
			cyclePersistentMode(ctx);
		},
	});

	// Commands (prefixed with /devin- to avoid colliding with other Pi extensions)
	pi.registerCommand("devin-mode", {
		description: "Switch agent mode interactively or directly: /devin-mode [normal|ask|plan]",
		handler: async (args, ctx) => {
			if (!ctx.isIdle()) {
				if (ctx.hasUI) {
					ctx.ui.notify("Agent is busy. Wait for the current turn to finish before switching modes.", "warning");
				}
				return;
			}

			const rawArg = args.trim();
			if (rawArg) {
				const target = parseAgentMode(rawArg);
				if (!target) {
					if (ctx.hasUI) {
						ctx.ui.notify(`Unknown mode "${rawArg}". Valid modes: normal, ask, plan.`, "warning");
					}
					return;
				}
				setPersistentMode(target, ctx);
				return;
			}

			if (!ctx.hasUI) {
				return;
			}

			const options = MODE_MENU_OPTIONS.map((item) =>
				pluginActivated && item.mode === persistentMode ? `${item.label} (current)` : item.label,
			);
			const menuTitle = pluginActivated
				? "Switch mode (Ctrl+Alt+M to cycle)"
				: "Activate pi-devin-modes (select a mode to enable)";
			const choice = await ctx.ui.select(menuTitle, options);
			if (!choice) {
				return;
			}

			const selectedIndex = options.indexOf(choice);
			const selected = MODE_MENU_OPTIONS[selectedIndex];
			if (selected) {
				setPersistentMode(selected.mode, ctx);
			}
		},
	});

	pi.registerCommand("devin-ask", {
		description: "Toggle persistent Ask mode (read-only) or ask a question in Ask mode: /devin-ask [question]",
		handler: async (args, ctx) => {
			const question = args.trim();
			if (!question) {
				togglePersistentMode("ask", ctx);
				return;
			}
			runAskQuestion(question, ctx);
		},
	});

	pi.registerCommand("devin-plan", {
		description: "Toggle persistent Plan mode or start planning a task: /devin-plan [task]",
		handler: async (args, ctx) => {
			const task = args.trim();
			if (!task) {
				togglePersistentMode("plan", ctx);
				return;
			}
			runPlanTask(task, ctx);
		},
	});

	pi.registerCommand("devin-todos", {
		description: "View or clear current session todos: /devin-todos [clear]",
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
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.messageType !== "user") return;

		let shouldPersist = false;
		if (areAllTodosDone(todos)) {
			todos = [];
			updateStatusAndWidget(ctx);
			shouldPersist = true;
		}

		const effectiveMode = getEffectiveMode();
		if (effectiveMode === "ask") {
			hasInjectedRestrictedContext = true;
			needsNormalModeNotice = false;
			lastExitedMode = undefined;
			if (shouldPersist) {
				persistState();
			}
			return {
				message: {
					customType: MODE_CONTEXT_CUSTOM_TYPE,
					content: buildAskModePrompt({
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
			if (shouldPersist) {
				persistState();
			}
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

		if (shouldPersist) {
			persistState();
		}
	});

	// Hard enforcement boundary for tool restrictions and bash rules
	pi.on("tool_call", async (event) => {
		const effectiveMode = getEffectiveMode();

		if (effectiveMode !== "plan" && PLAN_ONLY_TOOL_SET.has(event.toolName)) {
			return {
				block: true,
				reason: `Tool "${event.toolName}" is only available in Plan mode. Enter Plan mode with /devin-plan or /devin-mode plan first.`,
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
					reason: `Ask mode (read-only): bash command blocked. Only read-only commands are allowed. Switch modes via /devin-ask, /devin-mode, or Ctrl+Alt+M to run mutating commands.\nCommand: ${command}`,
				};
			}

			// Plan mode: strictly read-only until explicitly approved via exit_plan_mode
			return {
				block: true,
				reason: `Plan mode (strict read-only): non-read-only bash command blocked. Only read-only inspection commands are allowed until the plan is approved via exit_plan_mode (or you switch modes manually via /devin-mode or /devin-plan).\nCommand: ${command}`,
			};
		}

		const allowed =
			effectiveMode === "ask"
				? isToolAllowedInAskMode(event.toolName, pi.getAllTools())
				: isToolAllowedInPlanMode(event.toolName, pi.getAllTools());

		if (!allowed) {
			const modeLabel = effectiveMode === "ask" ? "Ask mode" : "Plan mode";
			const exitHint =
				effectiveMode === "plan"
					? "Approve the plan via exit_plan_mode or switch modes manually via /devin-mode or /devin-plan to execute changes."
					: "Switch modes manually via /devin-ask, /devin-mode, or Ctrl+Alt+M to use it.";
			return {
				block: true,
				reason: `${modeLabel}: tool "${event.toolName}" is disabled because it may modify files or external state. ${exitHint}`,
			};
		}
	});

	// Trigger post-approval plan execution once the approval turn settles
	pi.on("agent_settled", async (event) => {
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
				pluginActivated = true;
			} else if (pi.getFlag("plan") === true) {
				persistentMode = "plan";
				pluginActivated = true;
			}
		}

		syncPluginToolActivation(pluginActivated);
		updateStatusAndWidget(ctx);
	});

	// Restore branch state when switching tree nodes
	pi.on("session_tree", async (_event, ctx) => {
		restoreFromBranch(ctx);
		syncPluginToolActivation(pluginActivated);
		updateStatusAndWidget(ctx);
	});
}
