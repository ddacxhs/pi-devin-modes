/**
 * Pure utility functions for pi-devin-modes.
 * Zero external runtime dependencies (Node built-ins only) so both Pi (jiti) and Node's test runner execute cleanly.
 */

import path from "node:path";

export type AgentMode = "normal" | "ask" | "plan";
export type TodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

/**
 * Parse a user-supplied mode name (case-insensitive) into an AgentMode.
 * Supports aliases "code" and "default" for "normal".
 */
export function parseAgentMode(input: string): AgentMode | null {
	const normalized = input.trim().toLowerCase();
	if (normalized === "normal" || normalized === "code" || normalized === "default") {
		return "normal";
	}
	if (normalized === "ask" || normalized === "plan") {
		return normalized;
	}
	return null;
}

/**
 * Return the next mode in the manual cycle: normal → ask → plan → normal.
 */
export function getNextMode(mode: AgentMode): AgentMode {
	if (mode === "normal") return "ask";
	if (mode === "ask") return "plan";
	return "normal";
}

export interface TodoItem {
	id: string;
	content: string;
	status: TodoStatus;
}

export interface PlanMetadata {
	title: string;
	summary: string;
	relativePath: string;
}

export interface PromptToolAvailability {
	hasGrep: boolean;
	hasFind: boolean;
	hasLs: boolean;
	hasWebSearch: boolean;
	hasTodoWrite: boolean;
	hasAskUserQuestion: boolean;
	hasWritePlan: boolean;
	hasExitPlanMode: boolean;
}

export const READ_ONLY_NON_BASH_BUILTIN_TOOLS = new Set<string>(["read", "grep", "find", "ls"]);
export const BLOCKED_BUILTIN_TOOLS = new Set<string>(["edit", "write", "powershell"]);
export const ALWAYS_AVAILABLE_EXTENSION_TOOLS: readonly string[] = ["ask_user_question", "todo_write"];
export const ALWAYS_AVAILABLE_EXTENSION_TOOL_SET = new Set<string>(ALWAYS_AVAILABLE_EXTENSION_TOOLS);
export const PLAN_ONLY_TOOLS: readonly string[] = ["write_plan", "exit_plan_mode"];
export const PLAN_ONLY_TOOL_SET = new Set<string>(PLAN_ONLY_TOOLS);
export const ALL_DEVIN_MODE_TOOLS: readonly string[] = [...PLAN_ONLY_TOOLS, ...ALWAYS_AVAILABLE_EXTENSION_TOOLS];
export const ALL_DEVIN_MODE_TOOL_SET = new Set<string>(ALL_DEVIN_MODE_TOOLS);

export interface ToolMetaLike {
	name: string;
	annotations?: {
		readOnlyHint?: boolean;
	};
}

/**
 * Determine whether a tool is allowed while Ask mode is active.
 * Built-in edit/write/powershell and Plan-only tools are blocked.
 * Read-only built-ins, ask_user_question, todo_write are allowed.
 * Other extension / MCP tools are allowed only when explicitly annotated with readOnlyHint: true.
 */
export function isToolAllowedInAskMode(toolName: string, allTools: readonly ToolMetaLike[]): boolean {
	if (BLOCKED_BUILTIN_TOOLS.has(toolName) || PLAN_ONLY_TOOL_SET.has(toolName)) {
		return false;
	}
	if (toolName === "bash" || READ_ONLY_NON_BASH_BUILTIN_TOOLS.has(toolName) || ALWAYS_AVAILABLE_EXTENSION_TOOL_SET.has(toolName)) {
		return true;
	}
	const meta = allTools.find((tool) => tool.name === toolName);
	return meta?.annotations?.readOnlyHint === true;
}

/**
 * Determine whether a tool is allowed while Plan mode is active.
 * Same as Ask mode, plus write_plan and exit_plan_mode.
 */
export function isToolAllowedInPlanMode(toolName: string, allTools: readonly ToolMetaLike[]): boolean {
	if (PLAN_ONLY_TOOL_SET.has(toolName)) {
		return true;
	}
	return isToolAllowedInAskMode(toolName, allTools);
}

/**
 * Detect optional and built-in tools in the currently active tool list for prompt rendering.
 */
export function detectPromptToolAvailability(activeTools: readonly string[]): PromptToolAvailability {
	return {
		hasGrep: activeTools.includes("grep"),
		hasFind: activeTools.includes("find"),
		hasLs: activeTools.includes("ls"),
		hasWebSearch: activeTools.some((name) => name === "web_search" || name.endsWith("__web_search")),
		hasTodoWrite: activeTools.includes("todo_write"),
		hasAskUserQuestion: activeTools.includes("ask_user_question"),
		hasWritePlan: activeTools.includes("write_plan"),
		hasExitPlanMode: activeTools.includes("exit_plan_mode"),
	};
}

/**
 * Normalize a plan title into a filesystem-safe slug.
 */
export function slugifyPlanTitle(title: string): string {
	const cleaned = title
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9\s-_]/g, "")
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60)
		.replace(/-+$/g, "");

	return cleaned || "plan";
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

/**
 * Build a relative plan file path under `.pi/plans/`.
 */
export function buildPlanRelativePath(title: string, now: Date = new Date()): string {
	const datePrefix = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
	const slug = slugifyPlanTitle(title);
	const suffix =
		slug === "plan"
			? `${slug}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
			: slug;
	return path.posix.join(".pi", "plans", `${datePrefix}-${suffix}.md`);
}

/**
 * Resolve a plan relative path inside `<cwd>/.pi/plans/` while blocking path traversal.
 */
export function resolveSafePlanPath(cwd: string, relativePath: string): string | null {
	if (!relativePath || path.isAbsolute(relativePath)) {
		return null;
	}
	const plansRoot = path.resolve(cwd, ".pi", "plans");
	const target = path.resolve(cwd, relativePath);
	if (!target.startsWith(`${plansRoot}${path.sep}`) || !target.endsWith(".md")) {
		return null;
	}
	return target;
}

/**
 * Format plan Markdown with `# <title>` heading and one-sentence summary header.
 */
export function formatPlanMarkdown(title: string, summary: string, planBody: string): string {
	const cleanTitle = title.trim();
	const cleanSummary = summary.trim();
	const cleanBody = planBody.trim();
	const firstLine = cleanBody.split(/\r?\n/, 1)[0]?.trim() ?? "";
	const hasHeading = /^#\s+\S/.test(firstLine);

	let result: string;
	if (hasHeading) {
		result = cleanBody;
	} else if (cleanSummary) {
		result = `# ${cleanTitle}\n\n${cleanSummary}${cleanBody ? `\n\n${cleanBody}` : ""}`;
	} else {
		result = `# ${cleanTitle}${cleanBody ? `\n\n${cleanBody}` : ""}`;
	}

	return `${result.replace(/\s+$/, "")}\n`;
}

function formatToolCodeList(names: readonly string[]): string {
	if (names.length === 1) return `\`${names[0]}\``;
	if (names.length === 2) return `\`${names[0]}\` and \`${names[1]}\``;
	return `${names.slice(0, -1).map((n) => `\`${n}\``).join(", ")}, and \`${names[names.length - 1]}\``;
}

function getExploreBuiltins(tools: PromptToolAvailability): string[] {
	const list: string[] = [];
	if (tools.hasGrep) list.push("grep");
	if (tools.hasFind) list.push("find");
	if (tools.hasLs) list.push("ls");
	list.push("read");
	return list;
}

/**
 * Build Devin Ask-style context message text with conditional tool rendering.
 */
export function buildAskModePrompt(
	optionsOrOneShot:
		| boolean
		| {
				isOneShot?: boolean;
				tools?: Partial<PromptToolAvailability>;
		  } = {},
): string {
	const isOneShot = typeof optionsOrOneShot === "boolean" ? optionsOrOneShot : optionsOrOneShot.isOneShot === true;
	const tools: PromptToolAvailability = {
		hasGrep: false,
		hasFind: false,
		hasLs: false,
		hasWebSearch: false,
		hasTodoWrite: false,
		hasAskUserQuestion: false,
		hasWritePlan: false,
		hasExitPlanMode: false,
		...(typeof optionsOrOneShot === "boolean" ? {} : optionsOrOneShot.tools),
	};

	const intro = isOneShot
		? "You are answering a one-shot `/devin-ask` query in **ask mode** (active for this turn, overriding any earlier mode state in history). Focus on answering the user's question clearly and thoroughly. Do NOT make any code changes."
		: "You are in **ask mode** (active right now, overriding any earlier mode state in history). Focus on answering the user's question clearly and thoroughly. Do NOT make any code changes.";

	const exploreBuiltins = getExploreBuiltins(tools);
	const canDoLines = [
		`- Use ${formatToolCodeList(exploreBuiltins)} to explore and understand the codebase`,
		"- Use read-only `bash` inspection commands (such as `rg`, `fd`, `ls`, `git status`, `git log`, `git diff`) to search and inspect files",
	];
	if (tools.hasWebSearch) {
		canDoLines.push("- Use `web_search` when available to research topics beyond the codebase");
	}
	if (tools.hasTodoWrite) {
		canDoLines.push("- Use `todo_write` to organize your findings");
	}
	if (tools.hasAskUserQuestion) {
		canDoLines.push("- Use `ask_user_question` to clarify the user's question if needed");
	}
	canDoLines.push(
		"- Provide detailed, well-structured answers with file paths and code references",
		"- Explain code, architecture, patterns, and behavior",
		"- Suggest approaches without implementing them",
	);

	const editGuidance = isOneShot
		? "5. **When asked to edit files** — do not attempt to call write tools; explain that `/devin-ask` runs in read-only Ask mode, suggest the approach or code snippet, and remind the user they can resend the request without `/devin-ask` to apply changes"
		: "5. **When asked to edit files** — do not attempt to call write tools; explain that Ask mode is read-only, suggest the approach or code snippet, and remind the user they can switch modes via `/devin-mode`, `/devin-ask`, `Ctrl+Alt+A`, or `Ctrl+Alt+M` to exit Ask mode";

	return `## Mode: Ask

${intro}

### Constraints
- Do NOT use \`edit\`, \`write\`, \`powershell\`, \`write_plan\`, \`exit_plan_mode\`, or mutating \`bash\` commands (even if declared in the tool list, calls to disallowed tools are blocked)
- Do NOT commit, push, create, delete, or modify any files
- Focus exclusively on answering the user's question using read-only tools
- MCP and extension tools may be used for research, but only tools annotated as read-only (\`readOnlyHint: true\`) can be called

### What You Can Do
${canDoLines.join("\n")}

### Guidelines
1. **Be thorough** — search broadly, follow references, trace call chains
2. **Cite your sources** — include file paths and line numbers for all claims
3. **Stay focused** — answer the question, don't volunteer to make changes
4. **Be direct** — give clear answers, not plans to implement something
${editGuidance}`;
}

/**
 * Build Devin Plan-style context message text with conditional tool rendering.
 */
export function buildPlanModePrompt(options: {
	tools?: Partial<PromptToolAvailability>;
	planFilePath?: string;
} = {}): string {
	const tools: PromptToolAvailability = {
		hasGrep: false,
		hasFind: false,
		hasLs: false,
		hasWebSearch: false,
		hasTodoWrite: false,
		hasAskUserQuestion: false,
		hasWritePlan: false,
		hasExitPlanMode: false,
		...options.tools,
	};

	const planFileBullets = tools.hasWritePlan
		? [
				"- Maintain your plan with the `write_plan` tool: pass a short title, a one-sentence summary, and the full plan in Markdown",
				"- `write_plan` replaces the whole plan file in `.pi/plans/`, so pass the complete plan each time; call it again as your understanding evolves",
				...(options.planFilePath ? [`- Current plan file: \`${options.planFilePath}\``] : []),
			]
		: [
				"- `write_plan` is currently unavailable; present your complete Markdown plan directly in your response",
			];

	const exploreBuiltins = getExploreBuiltins(tools);
	const exploreLines: string[] = [];
	if (tools.hasGrep) {
		exploreLines.push("   - Use `grep` to find specific patterns, usages, or implementations");
	}
	if (tools.hasFind || tools.hasLs) {
		const locators = [tools.hasFind ? "`find`" : "", tools.hasLs ? "`ls`" : ""].filter(Boolean).join(" and ");
		exploreLines.push(`   - Use ${locators} to locate files and inspect directory structure`);
	}
	if (!tools.hasGrep || (!tools.hasFind && !tools.hasLs)) {
		exploreLines.push("   - Use read-only `bash` commands (such as `rg`, `fd`, `ls`, `git log`, `git diff`) to search patterns and inspect structure");
	}
	exploreLines.push("   - Use `read` to deeply understand critical files");
	if (tools.hasWebSearch) {
		exploreLines.push("   - Use `web_search` when available to research topics beyond the codebase");
	}

	const phase1Steps: string[] = [
		`1. **Explore the codebase** using ${formatToolCodeList(exploreBuiltins)} and read-only \`bash\`\n${exploreLines.join("\n")}`,
		`2. **Map the scope:**\n   - Which files/modules are involved?\n   - What are the dependencies and call chains?\n   - Are there existing patterns to follow?`,
	];

	if (tools.hasTodoWrite) {
		phase1Steps.push(
			`3. **Track open questions** using the \`todo_write\` tool\n   - Add todos for any ambiguities or questions that arise\n   - Continue adding new todos as you discover more questions during exploration`,
		);
	}

	const clarifyStepNumber = phase1Steps.length + 1;
	if (tools.hasAskUserQuestion) {
		phase1Steps.push(
			`${clarifyStepNumber}. **Clarify ambiguities early** using the \`ask_user_question\` tool\n   - Use \`ask_user_question\` to ask the user structured multiple-choice questions about important decisions, scope, or ambiguities\n   - Don't make large assumptions - ask the user when their input matters\n   - Keep questions focused: 1-4 questions per call, 2-4 options each, with short headers`,
		);
	} else {
		phase1Steps.push(
			`${clarifyStepNumber}. **Clarify ambiguities early**\n   - Ask concise clarifying questions directly in your response about important decisions, scope, or ambiguities\n   - Don't make large assumptions - ask the user when their input matters`,
		);
	}

	const phase5Section = tools.hasExitPlanMode
		? tools.hasAskUserQuestion
			? `### Phase 5: Call ExitPlanMode
Once you have asked any clarifying questions using \`ask_user_question\` and are satisfied with your final plan, call \`exit_plan_mode\` to signal that you're done planning and ready for user approval.`
			: `### Phase 5: Call ExitPlanMode
Once you have resolved any clarifying questions with the user and are satisfied with your final plan, call \`exit_plan_mode\` to signal that you're done planning and ready for user approval.`
		: `### Phase 5: Ready for Review
Once you are satisfied with your final plan, present it clearly and let the user know they can exit Plan mode with \`/devin-plan\` (or press \`Ctrl+Alt+P\`) to proceed with implementation.`;

	const approvalPhrase = tools.hasExitPlanMode
		? "approves the plan via `exit_plan_mode`"
		: "approves the plan and exits Plan mode";

	return `## Mode: Plan

You are in **planning mode** (active right now, overriding any earlier mode state in history). Do NOT make code changes - focus only on research and planning.

### Constraints
- Do NOT edit any files except your plan file in the plans directory (\`.pi/plans/\`) via \`write_plan\` (even if \`edit\`/\`write\` appear in the tool list, calls to them are blocked)
- Do NOT attempt to implement or execute changes until the user explicitly ${approvalPhrase}
- Use ONLY read-only commands with the \`bash\` tool (e.g. \`git log\`, \`git diff\`, \`rg\`, \`fd\`, \`ls\`) - mutating or non-read-only commands are strictly blocked until the user ${approvalPhrase}
- MCP and extension tools may be used for research, but only tools annotated as read-only (\`readOnlyHint: true\`) can be called
- Do NOT commit, push, or modify configuration
- Focus exclusively on understanding and planning

### Plan File
${planFileBullets.join("\n")}

---

## Plan Workflow

### Phase 1: Understand
**Goal:** Comprehensive understanding of the task and relevant code.

${phase1Steps.join("\n\n")}

### Phase 2: Design
**Goal:** Create a concrete implementation approach.

1. **Identify the approach:**
   - What's the simplest solution that meets requirements?
   - Are there multiple approaches? Which is best and why?
   - What are the tradeoffs?

2. **Consider edge cases and risks:**
   - What could go wrong?
   - Backwards compatibility concerns?
   - Performance implications?

3. **Draft implementation steps:**
   - Ordered list of specific changes
   - Files to modify with brief description
   - New files to create (if any)

### Phase 3: Verification Planning
**Goal:** Define how to verify the implementation works.

1. **Testing strategy:**
   - Existing tests to run
   - New tests needed
   - Manual verification steps

2. **Build/lint/typecheck commands** to run for validation

### Phase 4: Present Plan
**Goal:** Present a clear, actionable plan to the user.

Structure your plan as:
\`\`\`
## Summary
[1-2 sentences on what and why]

## Implementation Steps
1. [Step with file path and description]
2. ...

## Files to Modify
- \`path/to/file\` - [brief description]

## Verification
- [ ] [How to test]
- [ ] [Commands to run]

## Risks/Considerations
- [Any concerns or tradeoffs]
\`\`\`

${phase5Section}

---

**Remember:** A thorough plan prevents wasted implementation effort. Take time to explore and ask questions.`;
}

/**
 * Build a concise append-only exit notice for the first Normal-mode turn after leaving Ask or Plan mode.
 */
export function buildNormalModeExitNotice(exitedMode?: "ask" | "plan"): string {
	const modeLabel = exitedMode === "plan" ? "Plan mode" : exitedMode === "ask" ? "Ask mode" : "Ask/Plan mode";
	return `## Mode: Normal

You have exited ${modeLabel} and returned to **normal mode**.
Ignore any earlier Ask or Plan mode read-only restrictions in the conversation history.
All editing, writing, and \`bash\` tools are now enabled for normal development work. Note that \`write_plan\` and \`exit_plan_mode\` remain Plan-mode-only.`;
}

/**
 * Build the follow-up implementation message sent after ExitPlanMode approval.
 */
export function buildPlanExecutionPrompt(plan?: PlanMetadata, summary?: string): string {
	const lines = [
		"The implementation plan has been approved. Plan mode is now exited and full editing tools are restored.",
	];

	if (plan?.relativePath) {
		lines.push(`Plan file: \`${plan.relativePath}\`${plan.title ? ` (${plan.title})` : ""}`);
		lines.push(`Read \`${plan.relativePath}\` if needed and implement the approved plan step by step.`);
	} else {
		lines.push("Implement the approved plan step by step.");
	}

	if (summary?.trim()) {
		lines.push("", `Approval summary: ${summary.trim()}`);
	}

	lines.push(
		"",
		"Keep todo progress updated with `todo_write` if todos are tracked, and run the planned verification checks once changes are complete.",
	);

	return lines.join("\n");
}

const TODO_STATUS_ICON: Record<TodoStatus, string> = {
	pending: "☐",
	in_progress: "◐",
	completed: "☑",
	cancelled: "✕",
};

/**
 * Format todo items into concise plain-text summary lines.
 */
export function formatTodoSummary(todos: readonly TodoItem[]): string {
	if (todos.length === 0) {
		return "No todos.";
	}
	return todos
		.map((item, index) => `${index + 1}. ${TODO_STATUS_ICON[item.status]} [${item.status}] ${item.content} (${item.id})`)
		.join("\n");
}

/**
 * Return true when the todo list is non-empty and every item is in a terminal state (completed or cancelled).
 */
export function areAllTodosDone(todos: readonly TodoItem[]): boolean {
	return todos.length > 0 && todos.every((item) => item.status === "completed" || item.status === "cancelled");
}

/**
 * Format todo items into compact lines for UI widget display.
 */
export function formatTodoWidgetLines(todos: readonly TodoItem[], maxLength = 72): string[] {
	return todos.map((item) => {
		const raw = item.content.replace(/\s+/g, " ").trim();
		const text = raw.length > maxLength ? `${raw.slice(0, maxLength - 3)}...` : raw;
		return `${TODO_STATUS_ICON[item.status]} ${text}`;
	});
}

// ============================================================================
// Shell command splitting and read-only validation
// ============================================================================

const HARMLESS_REDIRECTS = /^(?:2>&1|1>&2|>&2|(?:1|2|&)?>>?\s*\/dev\/null)(?=$|[\s;|&])/;

/**
 * Scan raw shell text outside quotes for dangerous expansions/redirections and split by top-level
 * command separators (`&&`, `||`, `|`, `;`, `\n`). Returns null on unclosed quotes or unsafe shell syntax.
 */
export function splitShellSegments(command: string): string[] | null {
	if (!command || !command.trim()) {
		return null;
	}

	const segments: string[] = [];
	let current = "";
	let quote: "'" | '"' | null = null;
	let i = 0;

	while (i < command.length) {
		const ch = command[i];
		const next = command[i + 1];

		if (quote === "'") {
			current += ch;
			if (ch === "'") {
				quote = null;
			}
			i++;
			continue;
		}

		if (quote === '"') {
			if (ch === "\\") {
				if (i + 1 >= command.length) {
					return null;
				}
				current += ch + next;
				i += 2;
				continue;
			}
			if (ch === "`") {
				return null;
			}
			if (ch === "$" && next === "(") {
				return null;
			}
			current += ch;
			if (ch === '"') {
				quote = null;
			}
			i++;
			continue;
		}

		// Outside quotes
		if (ch === "\\") {
			if (i + 1 >= command.length) {
				return null;
			}
			current += ch + next;
			i += 2;
			continue;
		}

		if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
			i++;
			continue;
		}

		// Command substitution or process substitution outside single quotes
		if (ch === "`") {
			return null;
		}
		if (ch === "$" && next === "(") {
			return null;
		}
		if ((ch === "<" || ch === ">") && next === "(") {
			return null;
		}

		// Check harmless stderr/dev-null redirections before rejecting '>' or '&'
		if (ch === "1" || ch === "2" || ch === ">" || ch === "&") {
			const rest = command.slice(i);
			const harmless = rest.match(HARMLESS_REDIRECTS);
			if (harmless && (ch !== "1" && ch !== "2" ? true : i === 0 || /\s/.test(command[i - 1]))) {
				i += harmless[0].length;
				continue;
			}
		}

		// Any other '>' redirection is unsafe (writes or truncates files)
		if (ch === ">") {
			return null;
		}

		// Command separators
		if (ch === "&" && next === "&") {
			const trimmed = current.trim();
			if (!trimmed) return null;
			segments.push(trimmed);
			current = "";
			i += 2;
			continue;
		}

		// Background operator '&' is not allowed
		if (ch === "&") {
			return null;
		}

		if (ch === "|" && next === "|") {
			const trimmed = current.trim();
			if (!trimmed) return null;
			segments.push(trimmed);
			current = "";
			i += 2;
			continue;
		}

		if (ch === "|" || ch === ";" || ch === "\n") {
			const trimmed = current.trim();
			if (trimmed) {
				segments.push(trimmed);
			} else if (ch === "|") {
				return null;
			}
			current = "";
			i++;
			continue;
		}

		current += ch;
		i++;
	}

	if (quote !== null) {
		return null;
	}

	const last = current.trim();
	if (last) {
		segments.push(last);
	}

	return segments.length > 0 ? segments : null;
}

function tokenizeSegment(segment: string): string[] | null {
	const tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: "'" | '"' | null = null;
	let i = 0;

	while (i < segment.length) {
		const ch = segment[i];

		if (quote === "'") {
			if (ch === "'") {
				quote = null;
			} else {
				current += ch;
			}
			hasToken = true;
			i++;
			continue;
		}

		if (quote === '"') {
			if (ch === "\\") {
				if (i + 1 >= segment.length) return null;
				const next = segment[i + 1];
				if (next === '"' || next === "\\" || next === "$" || next === "`") {
					current += next;
				} else {
					current += ch + next;
				}
				i += 2;
			} else if (ch === '"') {
				quote = null;
				i++;
			} else {
				current += ch;
				i++;
			}
			hasToken = true;
			continue;
		}

		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			i++;
			continue;
		}

		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			i++;
			continue;
		}

		if (ch === "\\") {
			if (i + 1 >= segment.length) return null;
			current += segment[i + 1];
			hasToken = true;
			i += 2;
			continue;
		}

		current += ch;
		hasToken = true;
		i++;
	}

	if (quote !== null) {
		return null;
	}
	if (hasToken) {
		tokens.push(current);
	}
	return tokens;
}

const SIMPLE_READ_ONLY_COMMANDS = new Set<string>([
	// File inspection
	"cat",
	"head",
	"tail",
	"less",
	"more",
	"bat",
	"batcat",
	"nl",
	"od",
	"hexdump",
	"xxd",
	"strings",
	"file",
	"stat",
	"readlink",
	"realpath",
	"basename",
	"dirname",
	"md5sum",
	"sha1sum",
	"sha256sum",
	"sha512sum",
	"cksum",
	// Directory & search
	"ls",
	"ll",
	"la",
	"eza",
	"exa",
	"tree",
	"pwd",
	"du",
	"df",
	"rg",
	"grep",
	"egrep",
	"fgrep",
	"ag",
	"ack",
	"fd",
	"fdfind",
	"which",
	"whereis",
	"type",
	// Text processing & utilities
	"wc",
	"uniq",
	"cut",
	"tr",
	"diff",
	"cmp",
	"comm",
	"fold",
	"column",
	"expand",
	"unexpand",
	"rev",
	"paste",
	"join",
	"echo",
	"printf",
	"true",
	"false",
	"test",
	"[",
	"jq",
	// System info
	"uname",
	"whoami",
	"id",
	"hostname",
	"date",
	"cal",
	"uptime",
	"ps",
	"free",
	"nproc",
	"lscpu",
	"printenv",
]);

const FIND_FORBIDDEN_FLAGS = new Set<string>([
	"-delete",
	"-exec",
	"-execdir",
	"-ok",
	"-okdir",
	"-fprint",
	"-fprint0",
	"-fprintf",
	"-fls",
]);

function isSafeFind(args: readonly string[]): boolean {
	return !args.some((arg) => FIND_FORBIDDEN_FLAGS.has(arg.toLowerCase()));
}

function isSafeSort(args: readonly string[]): boolean {
	for (const arg of args) {
		if (arg === "-o" || arg === "--output" || arg.startsWith("--output=")) {
			return false;
		}
		if (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("o")) {
			return false;
		}
	}
	return true;
}

function isSafeSed(args: readonly string[]): boolean {
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (
			arg === "-i" ||
			arg === "-I" ||
			arg === "-f" ||
			arg === "--in-place" ||
			arg.startsWith("--in-place=") ||
			arg === "--file" ||
			arg.startsWith("--file=")
		) {
			return false;
		}
		if (arg.startsWith("-") && !arg.startsWith("--") && /[iIf]/.test(arg)) {
			return false;
		}
		if (arg.startsWith("--expression=")) {
			if (hasUnsafeSedScript(arg.slice("--expression=".length))) return false;
			continue;
		}
		// Block GNU sed execute flag / write commands in scripts
		if (arg === "-e" && i + 1 < args.length) {
			if (hasUnsafeSedScript(args[i + 1])) return false;
			i++;
			continue;
		}
		if (!arg.startsWith("-") && hasUnsafeSedScript(arg)) {
			return false;
		}
	}
	return true;
}

function hasUnsafeSedScript(script: string): boolean {
	// Detect sed 'w file', 'W file', GNU sed 'e' command, or s///w flag
	const addr = "(?:\\d+|\\$|\\/[^\\/\\n]*\\/)";
	const cmdPattern = new RegExp(`(?:^|[;\\n])\\s*(?:${addr}(?:\\s*,\\s*${addr})?\\s*)?[wWe](?:\\s|$)`);
	return cmdPattern.test(script) || /s([^a-zA-Z0-9\s]).*?\1.*?\1[a-zA-Z0-9]*w(?:\s|$)/.test(script);
}

function isSafeAwk(args: readonly string[]): boolean {
	for (const arg of args) {
		if (/\bsystem\s*\(/.test(arg) || /\bgetline\b/.test(arg)) {
			return false;
		}
		if (/>>/.test(arg) || /\bprint(?:f)?\b[^;\n]*>/.test(arg) || /\|\s*["']/.test(arg)) {
			return false;
		}
	}
	return true;
}

const GIT_READ_ONLY_SUBCOMMANDS = new Set<string>([
	"status",
	"log",
	"diff",
	"show",
	"rev-parse",
	"rev-list",
	"ls-files",
	"ls-tree",
	"ls-remote",
	"describe",
	"shortlog",
	"blame",
	"annotate",
	"grep",
	"cat-file",
	"merge-base",
	"name-rev",
	"count-objects",
	"version",
	"help",
]);

function isSafeGit(args: readonly string[]): boolean {
	let i = 0;
	// Consume safe global git flags
	while (i < args.length) {
		const arg = args[i];
		if (arg === "--version" || arg === "--help" || arg === "-h") {
			return true;
		}
		if (arg === "--no-pager" || arg === "-p" || arg === "--paginate" || arg === "--bare") {
			i++;
			continue;
		}
		if (arg === "-C" || arg === "--git-dir" || arg === "--work-tree") {
			if (i + 1 >= args.length) return false;
			i += 2;
			continue;
		}
		if (arg.startsWith("--git-dir=") || arg.startsWith("--work-tree=") || arg.startsWith("-C")) {
			i++;
			continue;
		}
		if (arg.startsWith("-")) {
			// Reject unknown global flags such as -c (which can override hooks/fsmonitor/pager)
			return false;
		}
		break;
	}

	if (i >= args.length) {
		return false;
	}

	const subcommand = args[i];
	const subArgs = args.slice(i + 1);

	if (GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
		return true;
	}

	if (subcommand === "branch") {
		return isSafeGitBranch(subArgs);
	}
	if (subcommand === "tag") {
		return isSafeGitTag(subArgs);
	}
	if (subcommand === "remote") {
		return subArgs.length === 0 || subArgs[0] === "-v" || subArgs[0] === "--verbose" || subArgs[0] === "show" || subArgs[0] === "get-url";
	}
	if (subcommand === "stash") {
		return subArgs[0] === "list" || subArgs[0] === "show";
	}
	if (subcommand === "reflog") {
		return subArgs.length === 0 || subArgs[0] === "show" || subArgs[0] === "exists";
	}
	if (subcommand === "worktree") {
		return subArgs[0] === "list";
	}
	if (subcommand === "config") {
		return isSafeGitConfig(subArgs);
	}

	return false;
}

const GIT_BRANCH_FORBIDDEN_FLAGS = new Set<string>([
	"-d",
	"-D",
	"-m",
	"-M",
	"-c",
	"-C",
	"-u",
	"-f",
	"--delete",
	"--move",
	"--copy",
	"--set-upstream-to",
	"--unset-upstream",
	"--force",
	"--edit-description",
]);

const GIT_BRANCH_VALUE_FLAGS = new Set<string>([
	"--contains",
	"--no-contains",
	"--merged",
	"--no-merged",
	"--points-at",
	"--sort",
	"--format",
	"--abbrev",
]);

function isSafeGitBranch(subArgs: readonly string[]): boolean {
	let explicitList = false;
	let hasPositional = false;

	for (let i = 0; i < subArgs.length; i++) {
		const arg = subArgs[i];
		if (GIT_BRANCH_FORBIDDEN_FLAGS.has(arg) || arg.startsWith("--set-upstream-to=")) {
			return false;
		}
		if (arg === "-l" || arg === "--list") {
			explicitList = true;
			continue;
		}
		if (GIT_BRANCH_VALUE_FLAGS.has(arg)) {
			i++; // skip flag's value
			continue;
		}
		if (arg.startsWith("-")) {
			// Check bundled short flags like -Dv
			if (!arg.startsWith("--") && /[dDmMcCuf]/.test(arg)) {
				return false;
			}
			continue;
		}
		hasPositional = true;
	}

	// Without --list/-l, a positional argument creates a branch
	return !hasPositional || explicitList;
}

const GIT_TAG_FORBIDDEN_FLAGS = new Set<string>(["-d", "--delete", "-a", "--annotate", "-s", "--sign", "-u", "-f", "--force", "-m", "-F"]);

function isSafeGitTag(subArgs: readonly string[]): boolean {
	let explicitRead = subArgs.length === 0;
	let hasPositional = false;

	for (let i = 0; i < subArgs.length; i++) {
		const arg = subArgs[i];
		if (GIT_TAG_FORBIDDEN_FLAGS.has(arg)) {
			return false;
		}
		if (arg === "-l" || arg === "--list" || arg === "-v" || arg === "--verify") {
			explicitRead = true;
			continue;
		}
		if (arg === "--contains" || arg === "--no-contains" || arg === "--merged" || arg === "--no-merged" || arg === "--points-at" || arg === "--sort" || arg === "--format") {
			i++;
			continue;
		}
		if (arg.startsWith("-")) {
			if (!arg.startsWith("--") && /[dasufmF]/.test(arg)) {
				return false;
			}
			continue;
		}
		hasPositional = true;
	}

	return explicitRead || !hasPositional;
}

function isSafeGitConfig(subArgs: readonly string[]): boolean {
	const readFlags = new Set(["--get", "--get-all", "--get-regexp", "--list", "-l"]);
	const writeFlags = new Set([
		"--unset",
		"--unset-all",
		"--add",
		"--replace-all",
		"--rename-section",
		"--remove-section",
		"-e",
		"--edit",
	]);
	let hasReadFlag = false;
	for (const arg of subArgs) {
		if (writeFlags.has(arg)) return false;
		if (readFlags.has(arg)) hasReadFlag = true;
	}
	return hasReadFlag;
}

const NPM_READ_ONLY_SUBCOMMANDS = new Set([
	"list",
	"ls",
	"view",
	"info",
	"search",
	"outdated",
	"why",
	"explain",
	"root",
	"prefix",
	"--version",
	"-v",
]);

function isSafePackageManager(cmd: string, args: readonly string[]): boolean {
	const sub = args[0];
	if (!sub) return false;

	if (cmd === "npm") {
		if (sub === "audit") {
			return !args.includes("fix");
		}
		return NPM_READ_ONLY_SUBCOMMANDS.has(sub);
	}

	if (cmd === "pnpm") {
		if (sub === "audit") {
			return !args.includes("--fix");
		}
		return new Set(["list", "ls", "why", "view", "info", "outdated", "--version", "-v"]).has(sub);
	}

	if (cmd === "yarn") {
		return new Set(["list", "info", "why", "audit", "--version", "-v"]).has(sub);
	}

	if (cmd === "pip" || cmd === "pip3") {
		return new Set(["list", "show", "freeze", "check", "--version", "-V"]).has(sub);
	}

	if (cmd === "cargo") {
		return new Set(["metadata", "tree", "pkgid", "--version", "-V"]).has(sub);
	}

	if (cmd === "go") {
		if (sub === "env") {
			return !args.slice(1).some((arg) => arg === "-w" || arg === "-u");
		}
		return new Set(["list", "doc", "version"]).has(sub);
	}

	return false;
}

const VERSION_ONLY_COMMANDS = new Set([
	"node",
	"python",
	"python3",
	"rustc",
	"java",
	"javac",
	"docker",
	"pi",
]);

function isSafeSegment(segment: string): boolean {
	const rawTokens = tokenizeSegment(segment);
	if (!rawTokens || rawTokens.length === 0) {
		return false;
	}

	// Strip leading VAR=val assignments
	let idx = 0;
	while (idx < rawTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rawTokens[idx])) {
		idx++;
	}
	if (idx >= rawTokens.length) {
		return false;
	}

	const cmd = rawTokens[idx];
	const args = rawTokens.slice(idx + 1);

	// Allow directory changes inside compound read-only pipelines (e.g. cd sub && git status)
	if (cmd === "cd") {
		return args.length <= 1;
	}

	if (SIMPLE_READ_ONLY_COMMANDS.has(cmd)) {
		return true;
	}

	if (cmd === "env") {
		return args.every((arg) => arg === "-0" || arg === "--null");
	}

	if (cmd === "find") {
		return isSafeFind(args);
	}

	if (cmd === "sort") {
		return isSafeSort(args);
	}

	if (cmd === "sed") {
		return isSafeSed(args);
	}

	if (cmd === "awk" || cmd === "gawk" || cmd === "mawk") {
		return isSafeAwk(args);
	}

	if (cmd === "git") {
		return isSafeGit(args);
	}

	if (cmd === "npm" || cmd === "pnpm" || cmd === "yarn" || cmd === "pip" || cmd === "pip3" || cmd === "cargo" || cmd === "go") {
		return isSafePackageManager(cmd, args);
	}

	if (VERSION_ONLY_COMMANDS.has(cmd)) {
		return args.length === 1 && (args[0] === "--version" || args[0] === "-v" || args[0] === "-V");
	}

	return false;
}

/**
 * Validate whether a bash command is strictly read-only.
 * Every segment separated by `&&`, `||`, `|`, `;`, or newlines must pass allowlist checks.
 */
export function isSafeReadOnlyCommand(command: string): boolean {
	const segments = splitShellSegments(command);
	if (!segments) {
		return false;
	}
	return segments.every((segment) => isSafeSegment(segment));
}
