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

interface MockContext {
	cwd: string;
	hasUI: boolean;
	isIdle: () => boolean;
	ui: {
		notify: (message: string, level?: string) => void;
		setStatus: (key: string, value: string | undefined) => void;
		setWidget: (key: string, lines: string[] | undefined) => void;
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
	const selectQueue = [...(options?.selectResponses ?? [])];
	const confirmQueue = [...(options?.confirmResponses ?? [])];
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
	};

	const ctx: MockContext = {
		cwd,
		get hasUI() {
			return hasUI;
		},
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
			async select(_title: string, _options: string[]) {
				return selectQueue.shift();
			},
			async confirm(_title: string, _message: string) {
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
	it("freezes all 4 Devin workflow tools as defaultActive and never registers context pruning", () => {
		const h = createHarness();
		assert.equal(h.commands.has("ask"), true);
		assert.equal(h.commands.has("plan"), true);
		assert.equal(h.commands.has("todos"), true);
		assert.equal(h.shortcuts.has("ctrl+alt+a"), true);
		assert.equal(h.shortcuts.has("ctrl+alt+p"), true);
		assert.equal(h.flags.get("ask")?.type, "boolean");
		assert.equal(h.flags.get("plan")?.type, "boolean");

		// Never prunes history via context event
		assert.equal(h.handlers.has("context"), false);

		for (const name of ["write_plan", "exit_plan_mode", "ask_user_question", "todo_write"]) {
			assert.equal(h.registeredTools.get(name)?.defaultActive, true);
			assert.equal(h.getActiveTools().includes(name), true);
		}
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("keeps active tools and systemPromptOptions untouched across Ask toggle and uses append-only exit notice", async () => {
		const h = createHarness();
		const frozenTools = h.getActiveTools();
		const askCmd = h.commands.get("ask")!;
		const shortcut = h.shortcuts.get("ctrl+alt+a")!;

		// Entering and immediately exiting Ask before any turn must NOT emit exit notice
		await askCmd.handler("", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]🔍 ask");
		await askCmd.handler("", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), undefined);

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

		// systemPromptOptions must remain untouched
		assert.deepEqual(promptOptions.sections, { base: "keep" });
		assert.deepEqual(promptOptions.selectedTools, frozenTools);
		assert.equal(h.getSetActiveToolsCallCount(), 0);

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
		assert.equal(h.statuses.get("devin-modes"), undefined);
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
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("handles one-shot /ask <question> (normal & inside Plan mode) without modifying tool loadout", async () => {
		const h = createHarness();
		const askCmd = h.commands.get("ask")!;
		const planCmd = h.commands.get("plan")!;
		const promptOptions = { sections: {}, selectedTools: h.getActiveTools() };

		// One-shot from Normal mode
		await askCmd.handler("解释一下认证流程", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[accent]🔍 ask (once)");
		assert.deepEqual(h.sentUserMessages, ["解释一下认证流程"]);

		const oneShotStart = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(oneShotStart?.message?.customType, "devin-mode-context");
		assert.match(oneShotStart?.message?.content, /one-shot `\/ask`/);
		assert.equal((await h.emit("tool_call", { toolName: "edit", input: {} }))?.block, true);

		// Settling back to Normal triggers one-time exit notice on next user turn
		await h.emit("agent_settled", { aborted: true });
		assert.equal(h.statuses.get("devin-modes"), undefined);
		const exitAfterOneShot = await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		assert.equal(exitAfterOneShot?.message?.customType, "devin-mode-exit");

		// One-shot /ask inside Plan mode restores back to Plan mode
		await planCmd.handler("设计缓存淘汰策略", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");

		await askCmd.handler("缓存统计在哪？", h.ctx);
		assert.equal(h.statuses.get("devin-modes"), "[accent]🔍 ask (once)");
		assert.equal((await h.emit("tool_call", { toolName: "write_plan", input: {} }))?.block, true);

		await h.emit("before_agent_start", { messageType: "user", systemPromptOptions: promptOptions });
		await h.emit("agent_settled", { aborted: false });
		assert.equal(h.statuses.get("devin-modes"), "[warning]📝 plan");
		assert.equal(await h.emit("tool_call", { toolName: "write_plan", input: {} }), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("enforces Plan mode bash confirmation when interactive UI is available and blocks without UI", async () => {
		const h = createHarness();
		await h.commands.get("plan")!.handler("", h.ctx);

		assert.equal(await h.emit("tool_call", { toolName: "bash", input: { command: "git diff" } }), undefined);

		h.pushConfirm(false);
		assert.equal((await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } }))?.block, true);

		h.pushConfirm(true);
		assert.equal(await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } }), undefined);

		h.setHasUI(false);
		assert.equal((await h.emit("tool_call", { toolName: "bash", input: { command: "npm test" } }))?.block, true);
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("runs write_plan in .pi/plans/ and handles all exit_plan_mode outcomes cleanly", async () => {
		const h = createHarness();
		const planCmd = h.commands.get("plan")!;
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
		assert.equal(h.statuses.get("devin-modes"), undefined);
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
		assert.equal(h.statuses.get("devin-modes"), undefined);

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
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("supports ask_user_question and todo_write + /todos", async () => {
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

		await h.commands.get("todos")!.handler("", h.ctx);
		assert.match(h.notifications.at(-1)!.message, /Inspect entrypoints/);

		await h.commands.get("todos")!.handler("clear", h.ctx);
		assert.equal(h.widgets.get("devin-modes-todos"), undefined);
		assert.equal(h.getSetActiveToolsCallCount(), 0);
	});

	it("handles busy guard, --plan / --ask priority, and branch restoration including legacy ask-mode entries", async () => {
		const hBusy = createHarness({ idle: false });
		await hBusy.commands.get("plan")!.handler("", hBusy.ctx);
		await hBusy.commands.get("plan")!.handler("build feature", hBusy.ctx);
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
		assert.equal(hPlanFlag.statuses.get("devin-modes"), undefined);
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
		assert.equal(hPlanFlag.getSetActiveToolsCallCount(), 0);
	});
});
