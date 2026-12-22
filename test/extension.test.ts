import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import devinModesExtension from "../src/index.ts";

interface RegisteredCommand {
	description?: string;
	handler: (args: string, ctx: MockContext) => Promise<void> | void;
}

interface RegisteredShortcut {
	description?: string;
	handler: (ctx: MockContext) => Promise<void> | void;
}

interface RegisteredFlag {
	description?: string;
	type: string;
	default?: unknown;
}

interface RegisteredTool {
	name: string;
	annotations?: { readOnlyHint?: boolean };
	defaultActive?: boolean;
	execute: (
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: MockContext,
	) => Promise<{ content: Array<{ type: string; text: string }>; details?: any; isError?: boolean }>;
}

type EventHandler = (event: Record<string, any>, ctx: MockContext) => Promise<any> | any;

interface MockFooterComponent {
	dispose?: () => void;
	invalidate: () => void;
	render: (width: number) => string[];
}

interface MockContext {
	cwd: string;
	hasUI: boolean;
	model?: { id: string; provider: string; reasoning?: boolean; contextWindow?: number };
	thinkingLevel?: string;
	getContextUsage?: () => { contextWindow?: number; percent?: number | null } | undefined;
	isIdle: () => boolean;
	ui: {
		notify: (message: string, level?: string) => void;
		setStatus: (key: string, value: string | undefined) => void;
		setWidget: (key: string, lines: string[] | undefined) => void;
		setFooter?: (factory: ((tui: any, theme: any, footerData: any) => MockFooterComponent) | undefined) => void;
		select: (title: string, options: string[]) => Promise<string | undefined>;
		confirm: (title: string, message: string) => Promise<boolean>;
		input: (title: string, placeholder?: string) => Promise<string | undefined>;
		editor: (title: string, prefill?: string) => Promise<string | undefined>;
		theme: {
			fg: (color: string, text: string) => string;
			strikethrough: (text: string) => string;
		};
	};
	sessionManager: {
		getBranch: () => Array<{ type: string; customType?: string; data?: any }>;
		getEntries?: () => Array<{ type: string; customType?: string; data?: any }>;
	};
}

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createHarness(options?: {
	initialActiveTools?: string[];
	allTools?: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
	askFlag?: boolean;
	planFlag?: boolean;
	idle?: boolean;
	hasUI?: boolean;
	branchEntries?: Array<{ type: string; customType?: string; data?: any }>;
	selectResponses?: Array<string | undefined>;
	confirmResponses?: boolean[];
	inputResponses?: Array<string | undefined>;
	editorResponses?: Array<string | undefined>;
	withFooter?: boolean;
	footerNoOp?: boolean;
}) {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pi-devin-modes-test-"));
	tempDirs.push(cwd);

	const registeredTools = new Map<string, RegisteredTool>();
	const baseAllTools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> = options?.allTools ?? [
		{ name: "read" },
		{ name: "bash" },
		{ name: "edit" },
		{ name: "write" },
		{ name: "grep" },
		{ name: "find" },
		{ name: "ls" },
		{ name: "powershell" },
		{ name: "mcp__docs__search", annotations: { readOnlyHint: true } },
		{ name: "mcp__github__create_issue", annotations: { readOnlyHint: false } },
	];

	let activeTools = options?.initialActiveTools ?? [
		"read",
		"bash",
		"edit",
		"write",
		"mcp__docs__search",
		"mcp__github__create_issue",
	];

	let setActiveToolsCallCount = 0;
	let idle = options?.idle ?? true;
	let hasUI = options?.hasUI ?? true;
	let branchEntries = options?.branchEntries ? [...options.branchEntries] : [];
	const commands = new Map<string, RegisteredCommand>();
	const shortcuts = new Map<string, RegisteredShortcut>();
	const flags = new Map<string, RegisteredFlag>();
	const handlers = new Map<string, EventHandler[]>();
	const appendedEntries: Array<{ customType: string; data: unknown }> = [];
	const sentUserMessages: string[] = [];
	const notifications: Array<{ message: string; level?: string }> = [];
	const statuses = new Map<string, string | undefined>();
	const widgets = new Map<string, string[] | undefined>();
	let currentFooter: MockFooterComponent | undefined;
	let footerRenderRequests = 0;
	let branchChangeUnsubscribed = 0;
	const footerData = {
		getGitBranch: () => "main",
		getExtensionStatuses: () => {
			const map = new Map<string, string>();
			for (const [k, v] of statuses.entries()) {
				if (v !== undefined) map.set(k, v);
			}
			return map;
		},
		getAvailableProviderCount: () => 2,
		onBranchChange: (_cb: () => void) => () => {
			branchChangeUnsubscribed++;
		},
	};
	const selectQueue = [...(options?.selectResponses ?? [])];
	const confirmQueue = [...(options?.confirmResponses ?? [])];
	let confirmCallCount = 0;
	const inputQueue = [...(options?.inputResponses ?? [])];
	const editorQueue = [...(options?.editorResponses ?? [])];

	const piMock = {
		registerTool(tool: RegisteredTool) {
			registeredTools.set(tool.name, tool);
			if (!baseAllTools.some((item) => item.name === tool.name)) {
				baseAllTools.push({ name: tool.name, annotations: tool.annotations });
			}
			if (tool.defaultActive !== false && !activeTools.includes(tool.name)) {
				activeTools.push(tool.name);
			}
		},
		registerFlag(name: string, opts: RegisteredFlag) {
			flags.set(name, opts);
		},
		getFlag(name: string) {
			if (name === "ask") return options?.askFlag ?? false;
			if (name === "plan") return options?.planFlag ?? false;
			return undefined;
		},
		registerShortcut(key: string, opts: RegisteredShortcut) {
			shortcuts.set(key, opts);
		},
		registerCommand(name: string, opts: RegisteredCommand) {
			commands.set(name, opts);
		},
		on(event: string, handler: EventHandler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		getActiveTools() {
			return [...activeTools];
		},
		getAllTools() {
			return [...baseAllTools];
		},
		setActiveTools(next: string[]) {
			setActiveToolsCallCount++;
			activeTools = [...next];
		},
		appendEntry(customType: string, data?: unknown) {
			const entry = { type: "custom", customType, data };
			appendedEntries.push({ customType, data });
			branchEntries.push(entry);
		},
		sendUserMessage(message: string) {
			sentUserMessages.push(message);
		},
		getThinkingLevel() {
			return "medium";
		},
		getSessionName() {
			return undefined;
		},
	};

	const ctx: MockContext = {
		cwd,
		get hasUI() {
			return hasUI;
		},
		model: { id: "deepseek-v4.1-flash", provider: "miao", reasoning: true, contextWindow: 128000 },
		thinkingLevel: "medium",
		getContextUsage: () => ({ contextWindow: 128000, percent: 15.0 }),
		isIdle: () => idle,
		ui: {
			notify(message: string, level?: string) {
				notifications.push({ message, level });
			},
			setStatus(key: string, value: string | undefined) {
				statuses.set(key, value);
			},
			setWidget(key: string, lines: string[] | undefined) {
				widgets.set(key, lines);
			},
			...(options?.withFooter
				? {
						setFooter(factory: ((tui: any, theme: any, data: any) => MockFooterComponent) | undefined) {
							if (options.footerNoOp) return;
							currentFooter?.dispose?.();
							currentFooter = factory
								? factory(
										{
											requestRender() {
												footerRenderRequests++;
											},
										},
										ctx.ui.theme,
										footerData,
									)
								: undefined;
						},
					}
				: {}),
			async select(_title: string, _options: string[]) {
				return selectQueue.shift();
			},
			async confirm(_title: string, _message: string) {
				confirmCallCount++;
				return confirmQueue.shift() ?? false;
			},
			async input(_title: string, _placeholder?: string) {
				return inputQueue.shift();
			},
			async editor(_title: string, _prefill?: string) {
				return editorQueue.shift();
			},
			theme: {
				fg(color: string, text: string) {
					return `[${color}]${text}`;
				},
				strikethrough(text: string) {
					return `~~${text}~~`;
				},
			},
		},
		sessionManager: {
			getBranch: () => branchEntries,
		},
	};

	devinModesExtension(piMock as any);

	async function emit(eventName: string, event: Record<string, any> = {}) {
		const list = handlers.get(eventName) ?? [];
		let lastResult: any;
		for (const handler of list) {
			const result = await handler(event, ctx);
			if (result !== undefined) {
				lastResult = result;
			}
		}
		return lastResult;
	}

	async function callTool(name: string, params: unknown) {
		const tool = registeredTools.get(name);
		assert.ok(tool, `Expected tool ${name} to be registered`);
		return tool.execute(`call-${name}`, params, undefined, undefined, ctx);
	}

	return {
		cwd,
		commands,
		shortcuts,
		flags,
		handlers,
		registeredTools,
		appendedEntries,
		sentUserMessages,
		notifications,
		statuses,
		widgets,
		getActiveTools: () => [...activeTools],
		getSetActiveToolsCallCount: () => setActiveToolsCallCount,
		getConfirmCallCount: () => confirmCallCount,
		getFooter: () => currentFooter,
		getFooterRenderRequests: () => footerRenderRequests,
		getBranchChangeUnsubscribed: () => branchChangeUnsubscribed,
		setIdle: (nextIdle: boolean) => {
			idle = nextIdle;
		},
		setHasUI: (nextHasUI: boolean) => {
			hasUI = nextHasUI;
		},
		pushSelect: (...vals: Array<string | undefined>) => selectQueue.push(...vals),
		pushConfirm: (...vals: boolean[]) => confirmQueue.push(...vals),
		pushInput: (...vals: Array<string | undefined>) => inputQueue.push(...vals),
		pushEditor: (...vals: Array<string | undefined>) => editorQueue.push(...vals),
		setBranchEntries: (entries: Array<{ type: string; customType?: string; data?: any }>) => {
			branchEntries = [...entries];
		},
		emit,
		callTool,
		ctx,
	};
}

describe("pi-devin-modes extension integration (cache-friendly)", () => {
	it("starts inactive by default (defaultActive: false, no footer takeover), then activates once on manual mode switch and freezes tools", async () => {
		const h = createHarness({ withFooter: true });
		assert.equal(h.commands.has("devin-ask"), true);
		assert.equal(h.commands.has("devin-plan"), true);
		assert.equal(h.commands.has("devin-mode"), true);
		assert.equal(h.commands.has("ask"), false);
		assert.equal(h.commands.has("plan"), false);
		assert.equal(h.commands.has("mode"), false);
		assert.equal(h.commands.has("devin-todos"), true);
		assert.equal(h.commands.has("todos"), false);
		assert.equal(h.shortcuts.has("ctrl+alt+a"), true);
		assert.equal(h.shortcuts.has("ctrl+alt+p"), true);
		assert.equal(h.shortcuts.has("ctrl+alt+m"), true);
		assert.equal(h.flags.get("ask")?.type, "boolean");
		assert.equal(h.flags.get("plan")?.type, "boolean");

		// Never prunes history via context event
		assert.equal(h.handlers.has("context"), false);

		// Before manual activation: 4 tools are registered with defaultActive: false and NOT active
		for (const name of ["write_plan", "exit_plan_mode", "ask_user_question", "todo_write"]) {
			assert.equal(h.registeredTools.get(name)?.defaultActive, false);
			assert.equal(h.getActiveTools().includes(name), false);
		}
		await h.emit("session_start", { reason: "startup" });
		assert.equal(h.getFooter(), undefined);
		assert.equal(h.statuses.get("devin-modes"), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 0);

		// Manual switch to normal (`/devin-mode normal`) immediately activates plugin tools & mounts inline footer once
		await h.commands.get("devin-mode")!.handler("normal", h.ctx);
		for (const name of ["write_plan", "exit_plan_mode", "ask_user_question", "todo_write"]) {
			assert.equal(h.getActiveTools().includes(name), true);
		}
		assert.equal(h.getSetActiveToolsCallCount(), 1);
		assert.ok(h.getFooter(), "Expected inline footer to mount once plugin is activated");
		assert.match(h.getFooter()!.render(120)[1], /\[muted\]⚡ normal$/);

		// Further mode switches keep the tool list frozen (no extra setActiveTools calls)
		await h.commands.get("devin-ask")!.handler("", h.ctx);
		await h.commands.get("devin-plan")!.handler("", h.ctx);
		await h.commands.get("devin-mode")!.handler("normal", h.ctx);
		assert.equal(h.getSetActiveToolsCallCount(), 1);

		// Switching tree to an unactivated branch deactivates tools and restores built-in footer
		h.setBranchEntries([]);
		await h.emit("session_tree", {});
		assert.equal(h.getFooter(), undefined);
		for (const name of ["write_plan", "exit_plan_mode", "ask_user_question", "todo_write"]) {
			assert.equal(h.getActiveTools().includes(name), false);
		}
		assert.equal(h.getSetActiveToolsCallCount(), 2);
	});

	it("keeps active tools and systemPromptOptions untouched across Ask toggle after activation and uses append-only exit notice", async () => {
		const h = createHarness();
		const askCmd = h.commands.get("devin-ask")!;
		const shortcut = h.shortcuts.get("ctrl+alt+a")!;

		// Entering and immediately exiting Ask activates tools once, and before any turn must NOT emit exit notice
		await askCmd.handler("", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal(h.getSetActiveToolsCallCount(), 1);
		const frozenTools = h.getActiveTools();
		await askCmd.handler("", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");

		const promptOptions = { sections: { base: "keep" } as Record<string, string>, selectedTools: [...frozenTools] };
		const noOpBeforeStart = await h.emit("before_agent_start", {
			messageType: "user",
			systemPromptOptions: promptOptions,
		});
		assert.equal(noOpBeforeStart, undefined);

		// Enter Ask mode and run a user turn
		await askCmd.handler("", h.ctx);
		assert.deepEqual(h.getActiveTools(), frozenTools);

		// Non-user messageType skips injection
		const customTurn = await h.emit("before_agent_start", {
			messageType: "custom",
			systemPromptOptions: promptOptions,
		});
		assert.equal(customTurn, undefined);

		const askStart = await h.emit("before_agent_start", {
			messageType: "user",
			systemPromptOptions: promptOptions,
		});
		assert.equal(askStart?.message?.customType, "devin-mode-context");
		assert.equal(askStart?.message?.display, false);
		assert.match(askStart?.message?.content, /^## Mode: Ask/m);

		// systemPromptOptions must remain untouched, and tools stay frozen after first activation
		assert.deepEqual(promptOptions.sections, { base: "keep" });
		assert.deepEqual(promptOptions.selectedTools, frozenTools);
		assert.equal(h.getSetActiveToolsCallCount(), 1);

		// Hard tool_call enforcement
		assert.equal((await h.emit("tool_call", { toolName: "write", input: {} }))?.block, true);
		assert.equal((await h.emit("tool_call", { toolName: "write_plan", input: {} }))?.block, true);
		assert.equal((await h.emit("tool_call", { toolName: "exit_plan_mode", input: {} }))?.block, true);
		assert.equal((await h.emit("tool_call", { toolName: "mcp__github__create_issue", input: {} }))?.block, true);
		assert.equal((await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf /tmp/x" } }))?.block, true);

		assert.equal(await h.emit("tool_call", { toolName: "read", input: {} }), undefined);
		assert.equal(await h.emit("tool_call", { toolName: "ask_user_question", input: {} }), undefined);
		assert.equal(await h.emit("tool_call", { toolName: "todo_write", input: {} }), undefined);
		assert.equal(await h.emit("tool_call", { toolName: "bash", input: { command: "git status" } }), undefined);

		// Exit via shortcut -> emits one-time devin-mode-exit notice on next user turn
		await shortcut.handler(h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");
		assert.deepEqual(h.getActiveTools(), frozenTools);

		const exitNotice = await h.emit("before_agent_start", {
			messageType: "user",
			systemPromptOptions: promptOptions,
		});
		assert.equal(exitNotice?.message?.customType, "devin-mode-exit");
		assert.equal(exitNotice?.message?.display, false);
		assert.match(exitNotice?.message?.content, /^## Mode: Normal/m);
		assert.match(exitNotice?.message?.content, /exited Ask mode/i);

		// Subsequent Normal turn does not repeat exit notice
		const secondNormal = await h.emit("before_agent_start", {
			messageType: "user",
			systemPromptOptions: promptOptions,
		});
		assert.equal(secondNormal, undefined);

		// Normal mode still blocks write_plan and exit_plan_mode, allows write
		assert.equal(await h.emit("tool_call", { toolName: "write", input: {} }), undefined);
		assert.equal((await h.emit("tool_call", { toolName: "write_plan", input: {} }))?.block, true);
		assert.equal((await h.emit("tool_call", { toolName: "exit_plan_mode", input: {} }))?.block, true);
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});

	it("keeps /devin-ask <question> persistently in Ask mode until manually switched", async () => {
		const h = createHarness();
		const askCmd = h.commands.get("devin-ask")!;
		const planCmd = h.commands.get("devin-plan")!;
		const promptOptions = { sections: {}, selectedTools: h.getActiveTools() };

		// /devin-ask <question> from Normal enters persistent Ask mode
		await askCmd.handler("解释一下认证流程", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.deepEqual(h.sentUserMessages, ["解释一下认证流程"]);

		const askStart = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(askStart?.message?.customType, "devin-mode-context");
		assert.match(askStart?.message?.content, /^## Mode: Ask/m);
		assert.doesNotMatch(askStart?.message?.content, /one-shot `\/devin-ask`/);
		assert.equal((await h.emit("tool_call", { toolName: "edit", input: {} }))?.block, true);

		// Settling does NOT auto-exit Ask mode
		await h.emit("agent_settled", { aborted: false });
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal((await h.emit("tool_call", { toolName: "edit", input: {} }))?.block, true);

		// /devin-ask <question> from Plan switches persistently to Ask mode and stays there after settle
		await planCmd.handler("设计缓存淘汰策略", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");

		await askCmd.handler("缓存统计在哪？", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal((await h.emit("tool_call", { toolName: "write_plan", input: {} }))?.block, true);

		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		await h.emit("agent_settled", { aborted: false });
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal((await h.emit("tool_call", { toolName: "write_plan", input: {} }))?.block, true);

		// Manual switch back to normal emits one-time exit notice
		await h.commands.get("devin-mode")!.handler("normal", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");
		const exitNotice = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(exitNotice?.message?.customType, "devin-mode-exit");
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});

	it("supports /devin-mode menu, direct args, invalid/busy guards, and Ctrl+Alt+M cycling", async () => {
		const h = createHarness();
		const modeCmd = h.commands.get("devin-mode")!;
		const cycleShortcut = h.shortcuts.get("ctrl+alt+m")!;

		// Startup stays inactive (no status/footer takeover) until user manually switches mode
		await h.emit("session_start", { reason: "startup" });
		assert.equal(h.statuses.get("devin-modes"), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 0);

		// First cycle activates plugin and switches: normal → ask → plan → normal
		await cycleShortcut.handler(h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal(h.getSetActiveToolsCallCount(), 1);
		await cycleShortcut.handler(h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");
		await cycleShortcut.handler(h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");

		// Direct args including alias and invalid mode
		await modeCmd.handler("ask", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		await modeCmd.handler("plan", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");
		await modeCmd.handler("code", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");

		await modeCmd.handler("unknown-mode", h.ctx);
		assert.equal(h.notifications.at(-1)?.level, "warning");
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");

		// Interactive selector when no args
		h.pushSelect("📝 plan — Strict read-only research & planning until approved");
		await modeCmd.handler("", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");

		// Busy guard blocks /devin-mode
		h.setIdle(false);
		await modeCmd.handler("normal", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");
		assert.equal(h.notifications.at(-1)?.level, "warning");
	});

	it("keeps Plan mode strictly read-only until approved (never calls bash confirm bypass)", async () => {
		const h = createHarness();
		await h.commands.get("devin-plan")!.handler("", h.ctx);

		// Read-only bash is allowed
		assert.equal(await h.emit("tool_call", { toolName: "bash", input: { command: "git diff" } }), undefined);

		// Non-read-only bash is strictly blocked even when interactive UI is available
		h.pushConfirm(true);
		const blockedWithUi = await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } });
		assert.equal(blockedWithUi?.block, true);
		assert.match(blockedWithUi?.reason, /strict read-only/i);
		assert.match(blockedWithUi?.reason, /exit_plan_mode/);
		assert.equal(h.getConfirmCallCount(), 0);

		const blockedMutating = await h.emit("tool_call", { toolName: "bash", input: { command: "rm -rf /tmp/x" } });
		assert.equal(blockedMutating?.block, true);
		assert.equal(h.getConfirmCallCount(), 0);

		// Still blocked without UI
		h.setHasUI(false);
		assert.equal((await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } }))?.block, true);

		// Allowed after explicit approval via exit_plan_mode
		h.setHasUI(true);
		h.pushSelect("Approve and execute plan");
		await h.callTool("exit_plan_mode", {});
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");
		assert.equal(await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } }), undefined);
		assert.equal(await h.emit("tool_call", { toolName: "write", input: {} }), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});

	it("runs write_plan in .pi/plans/ and handles all exit_plan_mode outcomes cleanly", async () => {
		const h = createHarness();
		const planCmd = h.commands.get("devin-plan")!;
		const promptOptions = { sections: {}, selectedTools: h.getActiveTools() };

		const outsideWrite = await h.callTool("write_plan", {
			title: "Test",
			summary: "Summary",
			plan: "## Steps",
		});
		assert.equal(outsideWrite.isError, true);

		await planCmd.handler("", h.ctx);
		const firstWrite = await h.callTool("write_plan", {
			title: "Cache Plan",
			summary: "Add LRU cache.",
			plan: "## Implementation Steps\n1. Add cache",
		});
		assert.equal(firstWrite.isError, undefined);
		const relPath = firstWrite.details.relativePath as string;
		assert.match(relPath, /^\.pi\/plans\/\d{4}-\d{2}-\d{2}-cache-plan\.md$/);
		const absPath = path.join(h.cwd, relPath);
		assert.equal(fs.readFileSync(absPath, "utf8"), "# Cache Plan\n\nAdd LRU cache.\n\n## Implementation Steps\n1. Add cache\n");

		// Plan mode before_agent_start appends plan_mode message with Current plan file
		const planStart = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(planStart?.message?.customType, "devin-mode-context");
		assert.match(planStart?.message?.content, new RegExp(relPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

		// 1) Stay in Plan mode
		h.pushSelect("Stay in Plan mode");
		const stayRes = await h.callTool("exit_plan_mode", {});
		assert.equal(stayRes.details.approved, false);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");

		// 2) Refine plan
		h.pushSelect("Refine plan (provide feedback)");
		h.pushEditor("Please also benchmark memory usage.");
		const refineRes = await h.callTool("exit_plan_mode", {});
		assert.equal(refineRes.details.action, "refine");
		assert.match(refineRes.content[0].text, /benchmark memory usage/);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");

		// 3) Approve and exit only -> sends one-time devin-mode-exit notice on next user turn
		h.pushSelect("Approve and exit Plan mode (execute later)");
		const exitOnlyRes = await h.callTool("exit_plan_mode", {});
		assert.equal(exitOnlyRes.details.approved, true);
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");
		await h.emit("agent_settled", { aborted: false });
		assert.equal(h.sentUserMessages.length, 0);

		const exitNoticeAfterPlan = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(exitNoticeAfterPlan?.message?.customType, "devin-mode-exit");
		assert.match(exitNoticeAfterPlan?.message?.content, /exited Plan mode/i);

		// 4) Re-enter Plan, inject context, Approve and execute -> auto execution prompt replaces exit notice
		await planCmd.handler("", h.ctx);
		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		h.pushSelect("Approve and execute plan");
		await h.callTool("exit_plan_mode", { summary: "Start with src/cache.ts" });
		assert.equal(h.statuses.get("devin-modes"), "[muted]⚡ normal");

		// Aborted settle skips auto execution
		await h.emit("agent_settled", { aborted: true });
		assert.equal(h.sentUserMessages.length, 0);

		// Normal settle triggers execution prompt, without duplicating devin-mode-exit notice
		await planCmd.handler("", h.ctx);
		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		h.pushSelect("Approve and execute plan");
		await h.callTool("exit_plan_mode", { summary: "Start with src/cache.ts" });
		await h.emit("agent_settled", { aborted: false });
		assert.equal(h.sentUserMessages.length, 1);
		assert.match(h.sentUserMessages[0], new RegExp(relPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
		assert.match(h.sentUserMessages[0], /Start with src\/cache\.ts/);

		const nextUserTurn = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(nextUserTurn, undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});

	it("supports ask_user_question and todo_write + /devin-todos", async () => {
		const h = createHarness();

		h.pushSelect("Other (type custom answer)", "[ ] Auth — JWT tokens", "[ ] Cache — Redis", "✓ Done");
		h.pushInput("Use SQLite");
		const qaRes = await h.callTool("ask_user_question", {
			questions: [
				{
					header: "Storage",
					question: "Which storage backend?",
					options: [{ label: "Postgres" }, { label: "Memory" }],
				},
				{
					header: "Features",
					question: "Select modules",
					multiSelect: true,
					options: [
						{ label: "Auth", description: "JWT tokens" },
						{ label: "Cache", description: "Redis" },
					],
				},
			],
		});
		assert.equal(qaRes.details.cancelled, false);
		assert.deepEqual(qaRes.details.answers[0].answers, ["Use SQLite"]);
		assert.deepEqual(qaRes.details.answers[1].answers, ["Auth", "Cache"]);

		h.setHasUI(false);
		const noUiQa = await h.callTool("ask_user_question", {
			questions: [{ question: "Confirm?", options: [{ label: "Yes" }, { label: "No" }] }],
		});
		assert.equal(noUiQa.details.cancelled, true);
		assert.match(noUiQa.content[0].text, /No interactive UI available/i);
		h.setHasUI(true);

		const todoRes = await h.callTool("todo_write", {
			todos: [
				{ id: "t1", content: "Inspect entrypoints", status: "completed" },
				{ id: "t2", content: "Draft plan", status: "in_progress" },
			],
		});
		assert.match(todoRes.content[0].text, /1\/2 completed/);
		assert.deepEqual(h.widgets.get("devin-modes-todos"), [
			"[success]~~☑ Inspect entrypoints~~",
			"[accent]◐ Draft plan",
		]);

		await h.commands.get("devin-todos")!.handler("", h.ctx);
		assert.match(h.notifications.at(-1)!.message, /Inspect entrypoints/);

		await h.commands.get("devin-todos")!.handler("clear", h.ctx);
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("clears finished todos on next user message while keeping unfinished todos across turns", async () => {
		const h = createHarness();
		const promptOptions = { sections: {}, selectedTools: h.getActiveTools() };

		// Unfinished todos persist across user messages
		await h.callTool("todo_write", {
			todos: [
				{ id: "t1", content: "Done step", status: "completed" },
				{ id: "t2", content: "Open step", status: "in_progress" },
			],
		});
		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.deepEqual(h.widgets.get("devin-modes-todos"), [
			"[success]~~☑ Done step~~",
			"[accent]◐ Open step",
		]);

		await h.callTool("todo_write", {
			todos: [{ id: "t3", content: "Queued step", status: "pending" }],
		});
		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.deepEqual(h.widgets.get("devin-modes-todos"), ["[muted]☐ Queued step"]);

		// Finished todos (completed / cancelled) stay visible at turn end and on custom triggers
		await h.callTool("todo_write", {
			todos: [
				{ id: "t1", content: "Finished step", status: "completed" },
				{ id: "t2", content: "Cancelled step", status: "cancelled" },
			],
		});
		await h.emit("agent_settled", { aborted: false });
		assert.deepEqual(h.widgets.get("devin-modes-todos"), [
			"[success]~~☑ Finished step~~",
			"[dim]~~✕ Cancelled step~~",
		]);

		await h.emit("before_agent_start", { messageType: "custom", systemPromptOptions: promptOptions });
		assert.deepEqual(h.widgets.get("devin-modes-todos"), [
			"[success]~~☑ Finished step~~",
			"[dim]~~✕ Cancelled step~~",
		]);

		// Next user message clears finished todos and persists todos: []
		const entriesBeforeClear = h.appendedEntries.length;
		const normalRes = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(normalRes, undefined);
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.appendedEntries.length, entriesBeforeClear + 1);
		assert.deepEqual((h.appendedEntries.at(-1)!.data as { todos: unknown[] }).todos, []);

		await h.emit("session_tree", {});
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);

		// Also clears in Ask mode and persists
		await h.commands.get("devin-ask")!.handler("", h.ctx);
		await h.callTool("todo_write", {
			todos: [{ id: "a1", content: "Answered question", status: "completed" }],
		});
		const entriesBeforeAsk = h.appendedEntries.length;
		const askRes = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(askRes?.message?.customType, "devin-mode-context");
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.appendedEntries.length, entriesBeforeAsk + 1);
		assert.deepEqual((h.appendedEntries.at(-1)!.data as { todos: unknown[] }).todos, []);

		// Also clears in Plan mode and persists
		await h.commands.get("devin-plan")!.handler("", h.ctx);
		await h.callTool("todo_write", {
			todos: [{ id: "p1", content: "Drafted plan", status: "completed" }],
		});
		const entriesBeforePlan = h.appendedEntries.length;
		const planRes = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(planRes?.message?.customType, "devin-mode-context");
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.appendedEntries.length, entriesBeforePlan + 1);
		assert.deepEqual((h.appendedEntries.at(-1)!.data as { todos: unknown[] }).todos, []);

		// Exiting Plan mode with finished todos persists once and returns exit notice
		await h.callTool("todo_write", {
			todos: [{ id: "p2", content: "Finalized plan", status: "completed" }],
		});
		await h.commands.get("devin-plan")!.handler("", h.ctx);
		const entriesBeforeExit = h.appendedEntries.length;
		const exitRes = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(exitRes?.message?.customType, "devin-mode-exit");
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.appendedEntries.length, entriesBeforeExit + 1);
		assert.deepEqual((h.appendedEntries.at(-1)!.data as { todos: unknown[] }).todos, []);
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});

	it("handles busy guard, --plan / --ask priority, and branch restoration including legacy ask-mode entries", async () => {
		const hBusy = createHarness({ idle: false });
		await hBusy.commands.get("devin-plan")!.handler("", hBusy.ctx);
		await hBusy.commands.get("devin-plan")!.handler("build feature", hBusy.ctx);
		assert.equal(hBusy.sentUserMessages.length, 0);
		assert.equal(hBusy.notifications.every((n) => n.level === "warning"), true);

		const hFlags = createHarness({ askFlag: true, planFlag: true });
		await hFlags.emit("session_start", { reason: "startup" });
		assert.equal(hFlags.statuses.get("devin-modes"), "[warning]🔍 ask");

		const hPlanFlag = createHarness({ planFlag: true });
		await hPlanFlag.emit("session_start", { reason: "startup" });
		assert.equal(hPlanFlag.statuses.get("devin-modes"), "[warning]📝 plan");

		hPlanFlag.setBranchEntries([
			{
				type: "custom",
				customType: "devin-modes",
				data: {
					mode: "normal",
					hasInjectedRestrictedContext: false,
					needsNormalModeNotice: true,
					lastExitedMode: "plan",
					todos: [{ id: "1", content: "Restored todo", status: "pending" }],
				},
			},
		]);
		await hPlanFlag.emit("session_tree", {});
		assert.equal(hPlanFlag.statuses.get("devin-modes"), "[muted]⚡ normal");
		assert.deepEqual(hPlanFlag.widgets.get("devin-modes-todos"), ["[muted]☐ Restored todo"]);
		const restoredExitNotice = await hPlanFlag.emit("before_agent_start", { messageType: "user" });
		assert.equal(restoredExitNotice?.message?.customType, "devin-mode-exit");

		hPlanFlag.setBranchEntries([
			{
				type: "custom",
				customType: "ask-mode",
				data: { enabled: true },
			},
		]);
		await hPlanFlag.emit("session_tree", {});
		assert.equal(hPlanFlag.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal((await hPlanFlag.emit("tool_call", { toolName: "write", input: {} }))?.block, true);
		assert.equal(hPlanFlag.getSetActiveToolsCallCount(), 1);
	});

	it("mounts inline footer after manual mode activation without taking a 3rd status line, and falls back when setFooter is a no-op", async () => {
		const h = createHarness({ withFooter: true });
		await h.emit("session_start", { reason: "startup" });

		// Inactive by default: built-in footer stays untouched
		assert.equal(h.getFooter(), undefined);
		assert.equal(h.statuses.get("devin-modes"), undefined);

		// Activate via /devin-mode normal
		await h.commands.get("devin-mode")!.handler("normal", h.ctx);
		const footer = h.getFooter();
		assert.ok(footer, "Expected custom inline footer to be mounted");
		assert.equal(h.statuses.get("devin-modes"), undefined);

		const normalLines = footer.render(120);
		assert.equal(normalLines.length, 2);
		assert.match(normalLines[1], /deepseek-v4\.1-flash • medium\[dim\] • \[muted\]⚡ normal$/);

		const rendersBefore = h.getFooterRenderRequests();
		await h.commands.get("devin-mode")!.handler("ask", h.ctx);
		assert.ok(h.getFooterRenderRequests() > rendersBefore);
		assert.equal(h.statuses.get("devin-modes"), undefined);
		const askLines = footer.render(120);
		assert.equal(askLines.length, 2);
		assert.match(askLines[1], /deepseek-v4\.1-flash • medium\[dim\] • \[warning\]🔍 ask$/);

		await h.shortcuts.get("ctrl+alt+m")!.handler(h.ctx);
		const planLines = footer.render(120);
		assert.equal(planLines.length, 2);
		assert.match(planLines[1], /deepseek-v4\.1-flash • medium\[dim\] • \[warning\]📝 plan$/);

		h.pushSelect("Approve and execute plan");
		await h.callTool("exit_plan_mode", {});
		const afterApproveLines = footer.render(120);
		assert.equal(afterApproveLines.length, 2);
		assert.match(afterApproveLines[1], /\[muted\]⚡ normal$/);

		// Dispose cleans up branch listener
		footer.dispose?.();
		assert.equal(h.getBranchChangeUnsubscribed(), 1);

		// No-op setFooter (e.g. RPC mode) falls back to setStatus cleanly after activation
		const hNoOp = createHarness({ withFooter: true, footerNoOp: true, askFlag: true });
		await hNoOp.emit("session_start", { reason: "startup" });
		assert.equal(hNoOp.getFooter(), undefined);
		assert.equal(hNoOp.statuses.get("devin-modes"), "[warning]🔍 ask");
		assert.equal(h.getSetActiveToolsCallCount(), 1);
	});
});
