import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import {
	areAllTodosDone,
	buildAskModePrompt,
	buildNormalModeExitNotice,
	buildPlanExecutionPrompt,
	buildPlanModePrompt,
	buildPlanRelativePath,
	detectPromptToolAvailability,
	formatPlanMarkdown,
	formatTodoSummary,
	formatTodoWidgetLines,
	getNextMode,
	isSafeReadOnlyCommand,
	isToolAllowedInAskMode,
	isToolAllowedInPlanMode,
	parseAgentMode,
	resolveSafePlanPath,
	slugifyPlanTitle,
	splitShellSegments,
	type ToolMetaLike,
} from "../src/utils.ts";

describe("tool filtering helpers", () => {
	const allTools: ToolMetaLike[] = [
		{ name: "read" },
		{ name: "bash" },
		{ name: "edit" },
		{ name: "write" },
		{ name: "grep" },
		{ name: "find" },
		{ name: "ls" },
		{ name: "powershell" },
		{ name: "ask_user_question", annotations: { readOnlyHint: true } },
		{ name: "todo_write", annotations: { readOnlyHint: true } },
		{ name: "write_plan" },
		{ name: "exit_plan_mode" },
		{ name: "mcp__docs__search", annotations: { readOnlyHint: true } },
		{ name: "mcp__github__create_issue", annotations: { readOnlyHint: false } },
		{ name: "mcp__unknown__tool" },
		{ name: "codemode" },
	];

	it("allows read-only built-ins, helper tools, and readOnlyHint=true tools in Ask mode, blocks Plan-only & write tools", () => {
		assert.equal(isToolAllowedInAskMode("read", allTools), true);
		assert.equal(isToolAllowedInAskMode("grep", allTools), true);
		assert.equal(isToolAllowedInAskMode("find", allTools), true);
		assert.equal(isToolAllowedInAskMode("ls", allTools), true);
		assert.equal(isToolAllowedInAskMode("bash", allTools), true);
		assert.equal(isToolAllowedInAskMode("ask_user_question", allTools), true);
		assert.equal(isToolAllowedInAskMode("todo_write", allTools), true);
		assert.equal(isToolAllowedInAskMode("mcp__docs__search", allTools), true);

		assert.equal(isToolAllowedInAskMode("write_plan", allTools), false);
		assert.equal(isToolAllowedInAskMode("exit_plan_mode", allTools), false);
		assert.equal(isToolAllowedInAskMode("edit", allTools), false);
		assert.equal(isToolAllowedInAskMode("write", allTools), false);
		assert.equal(isToolAllowedInAskMode("powershell", allTools), false);
		assert.equal(isToolAllowedInAskMode("mcp__github__create_issue", allTools), false);
		assert.equal(isToolAllowedInAskMode("mcp__unknown__tool", allTools), false);
		assert.equal(isToolAllowedInAskMode("codemode", allTools), false);
	});

	it("allows write_plan and exit_plan_mode in Plan mode while still blocking edit/write/codemode", () => {
		assert.equal(isToolAllowedInPlanMode("write_plan", allTools), true);
		assert.equal(isToolAllowedInPlanMode("exit_plan_mode", allTools), true);
		assert.equal(isToolAllowedInPlanMode("read", allTools), true);
		assert.equal(isToolAllowedInPlanMode("mcp__docs__search", allTools), true);

		assert.equal(isToolAllowedInPlanMode("edit", allTools), false);
		assert.equal(isToolAllowedInPlanMode("write", allTools), false);
		assert.equal(isToolAllowedInPlanMode("powershell", allTools), false);
		assert.equal(isToolAllowedInPlanMode("mcp__github__create_issue", allTools), false);
		assert.equal(isToolAllowedInPlanMode("codemode", allTools), false);
	});

	it("detects grep/find/ls and optional Devin tools accurately from active tool list", () => {
		const defaultSet = detectPromptToolAvailability(["read", "bash", "edit", "write", "todo_write"]);
		assert.equal(defaultSet.hasGrep, false);
		assert.equal(defaultSet.hasFind, false);
		assert.equal(defaultSet.hasLs, false);
		assert.equal(defaultSet.hasTodoWrite, true);
		assert.equal(defaultSet.hasWritePlan, false);

		const fullSet = detectPromptToolAvailability([
			"read",
			"grep",
			"find",
			"ls",
			"bash",
			"ask_user_question",
			"todo_write",
			"write_plan",
			"exit_plan_mode",
			"mcp__web__web_search",
		]);
		assert.equal(fullSet.hasGrep, true);
		assert.equal(fullSet.hasFind, true);
		assert.equal(fullSet.hasLs, true);
		assert.equal(fullSet.hasWebSearch, true);
		assert.equal(fullSet.hasAskUserQuestion, true);
		assert.equal(fullSet.hasWritePlan, true);
		assert.equal(fullSet.hasExitPlanMode, true);
	});
});

describe("plan file and todo helpers", () => {
	it("builds safe relative paths under .pi/plans and rejects traversal", () => {
		const rel = buildPlanRelativePath("Add Auth Middleware & Tests!", new Date("2026-12-18T10:20:30Z"));
		assert.match(rel, /^\.pi\/plans\/2026-12-18-add-auth-middleware-tests\.md$/);

		const chineseRel = buildPlanRelativePath("认证模块改造方案", new Date("2026-12-18T08:09:10"));
		assert.equal(chineseRel, ".pi/plans/2026-12-18-plan-080910.md");

		assert.equal(slugifyPlanTitle("  Hello   World  "), "hello-world");
		assert.equal(resolveSafePlanPath("/tmp/proj", rel), path.resolve("/tmp/proj", rel));
		assert.equal(resolveSafePlanPath("/tmp/proj", "../escape.md"), null);
		assert.equal(resolveSafePlanPath("/tmp/proj", ".pi/plans/../../escape.md"), null);
		assert.equal(resolveSafePlanPath("/tmp/proj", "/etc/passwd.md"), null);
		assert.equal(resolveSafePlanPath("/tmp/proj", ".pi/plans/not-markdown.txt"), null);
	});

	it("formats plan Markdown with # title and summary without duplicating headings", () => {
		const formatted = formatPlanMarkdown("Auth Plan", "Refactor auth tokens.", "## Steps\n1. Read code");
		assert.equal(formatted, "# Auth Plan\n\nRefactor auth tokens.\n\n## Steps\n1. Read code\n");

		const alreadyHeaded = formatPlanMarkdown("Auth Plan", "Ignored", "# Auth Plan\n\nSummary here\n\n## Steps");
		assert.equal(alreadyHeaded, "# Auth Plan\n\nSummary here\n\n## Steps\n");
	});

	it("formats todo summary and widget lines", () => {
		const todos = [
			{ id: "1", content: "Inspect codebase", status: "completed" as const },
			{ id: "2", content: "Write plan", status: "in_progress" as const },
			{ id: "3", content: "Run tests", status: "pending" as const },
		];
		assert.match(formatTodoSummary(todos), /1\. ☑ \[completed\] Inspect codebase \(1\)/);
		assert.deepEqual(formatTodoWidgetLines(todos), [
			"☑ Inspect codebase",
			"◐ Write plan",
			"☐ Run tests",
		]);
		assert.equal(formatTodoSummary([]), "No todos.");
	});

	it("detects when all todos are in a terminal state", () => {
		assert.equal(areAllTodosDone([]), false);
		assert.equal(
			areAllTodosDone([
				{ id: "1", content: "Done 1", status: "completed" },
				{ id: "2", content: "Done 2", status: "completed" },
			]),
			true,
		);
		assert.equal(
			areAllTodosDone([
				{ id: "1", content: "Done", status: "completed" },
				{ id: "2", content: "Dropped", status: "cancelled" },
			]),
			true,
		);
		assert.equal(
			areAllTodosDone([
				{ id: "1", content: "Done", status: "completed" },
				{ id: "2", content: "Todo", status: "pending" },
			]),
			false,
		);
		assert.equal(
			areAllTodosDone([
				{ id: "1", content: "Done", status: "completed" },
				{ id: "2", content: "Working", status: "in_progress" },
			]),
			false,
		);
	});
	it("parses agent mode names and cycles modes in order", () => {
		assert.equal(parseAgentMode("normal"), "normal");
		assert.equal(parseAgentMode(" CODE "), "normal");
		assert.equal(parseAgentMode("Default"), "normal");
		assert.equal(parseAgentMode("ask"), "ask");
		assert.equal(parseAgentMode("Plan"), "plan");
		assert.equal(parseAgentMode("invalid"), null);
		assert.equal(parseAgentMode(""), null);

		assert.equal(getNextMode("normal"), "ask");
		assert.equal(getNextMode("ask"), "plan");
		assert.equal(getNextMode("plan"), "normal");
	});
});

describe("Devin-aligned prompt builders", () => {
	it("builds Ask mode prompt with conditional tool bullets and persistent mode guidance", () => {
		const tools = detectPromptToolAvailability(["read", "grep", "find", "ls", "bash", "ask_user_question", "todo_write", "mcp__web__web_search"]);
		const persistentPrompt = buildAskModePrompt({ tools });
		const oneShotPrompt = buildAskModePrompt({ isOneShot: true, tools });
		const minimalPrompt = buildAskModePrompt();

		for (const prompt of [persistentPrompt, oneShotPrompt]) {
			assert.match(prompt, /^## Mode: Ask/m);
			assert.match(prompt, /^### Constraints/m);
			assert.match(prompt, /^### What You Can Do/m);
			assert.match(prompt, /^### Guidelines/m);
			assert.match(prompt, /\*\*Be thorough\*\*/);
			assert.match(prompt, /\*\*Cite your sources\*\*/);
			assert.match(prompt, /\*\*Stay focused\*\*/);
			assert.match(prompt, /\*\*Be direct\*\*/);
			assert.match(prompt, /`web_search`/);
			assert.match(prompt, /`todo_write`/);
			assert.match(prompt, /`ask_user_question`/);
		}

		assert.doesNotMatch(minimalPrompt, /`web_search`/);
		assert.doesNotMatch(minimalPrompt, /`todo_write`/);
		assert.doesNotMatch(minimalPrompt, /`ask_user_question`/);
		assert.match(minimalPrompt, /Use `read` to explore and understand the codebase/);
		assert.doesNotMatch(minimalPrompt, /Use `grep`/);

		assert.match(persistentPrompt, /`\/devin-mode`/);
		assert.match(persistentPrompt, /`\/devin-ask`/);
		assert.match(persistentPrompt, /Ctrl\+Alt\+A/);
		assert.match(persistentPrompt, /Ctrl\+Alt\+M/);
		assert.match(oneShotPrompt, /one-shot `\/devin-ask` query in \*\*ask mode\*\*/);
		assert.match(oneShotPrompt, /without `\/devin-ask`/);
	});

	it("builds Plan mode prompt matching Devin workflow and conditional tool degradation", () => {
		const fullTools = detectPromptToolAvailability([
			"read",
			"grep",
			"find",
			"ls",
			"bash",
			"ask_user_question",
			"todo_write",
			"write_plan",
			"exit_plan_mode",
			"web_search",
		]);
		const fullPrompt = buildPlanModePrompt({
			tools: fullTools,
			planFilePath: ".pi/plans/2026-12-18-demo.md",
		});

		assert.match(fullPrompt, /^## Mode: Plan/m);
		assert.match(fullPrompt, /^### Constraints/m);
		assert.match(fullPrompt, /^### Plan File/m);
		assert.match(fullPrompt, /^## Plan Workflow/m);
		assert.match(fullPrompt, /^### Phase 1: Understand/m);
		assert.match(fullPrompt, /^### Phase 2: Design/m);
		assert.match(fullPrompt, /^### Phase 3: Verification Planning/m);
		assert.match(fullPrompt, /^### Phase 4: Present Plan/m);
		assert.match(fullPrompt, /^### Phase 5: Call ExitPlanMode/m);
		assert.match(fullPrompt, /\.pi\/plans\/2026-12-18-demo\.md/);
		assert.match(fullPrompt, /`write_plan`/);
		assert.match(fullPrompt, /`exit_plan_mode`/);
		assert.match(fullPrompt, /`ask_user_question`/);
		assert.match(fullPrompt, /`todo_write`/);
		assert.match(fullPrompt, /`web_search`/);
		assert.match(fullPrompt, /strictly blocked until the user approves the plan/i);

		const degradedPrompt = buildPlanModePrompt({
			tools: {
				hasGrep: false,
				hasFind: false,
				hasLs: false,
				hasWebSearch: false,
				hasTodoWrite: false,
				hasAskUserQuestion: false,
				hasWritePlan: false,
				hasExitPlanMode: false,
			},
		});
		assert.doesNotMatch(degradedPrompt, /`todo_write`/);
		assert.doesNotMatch(degradedPrompt, /`ask_user_question`/);
		assert.doesNotMatch(degradedPrompt, /`exit_plan_mode`/);
		assert.doesNotMatch(degradedPrompt, /Use `grep`/);
		assert.match(degradedPrompt, /read-only `bash` commands/);
		assert.match(degradedPrompt, /present your complete Markdown plan directly/i);
		assert.match(degradedPrompt, /Ask concise clarifying questions directly/i);
		assert.match(degradedPrompt, /### Phase 5: Ready for Review/);
		assert.match(degradedPrompt, /`\/devin-plan`/);

		const execPrompt = buildPlanExecutionPrompt(
			{ title: "Demo", summary: "Do work", relativePath: ".pi/plans/2026-12-18-demo.md" },
			"Proceed carefully",
		);
		assert.match(execPrompt, /\.pi\/plans\/2026-12-18-demo\.md/);
		assert.match(execPrompt, /Proceed carefully/);

		const askExit = buildNormalModeExitNotice("ask");
		const planExit = buildNormalModeExitNotice("plan");
		assert.match(askExit, /^## Mode: Normal/m);
		assert.match(askExit, /exited Ask mode/i);
		assert.match(planExit, /exited Plan mode/i);
		assert.match(planExit, /write_plan.*exit_plan_mode.*Plan-mode-only/i);
	});
});

describe("splitShellSegments", () => {
	it("splits pipelines and chains while preserving quoted special characters", () => {
		assert.deepEqual(splitShellSegments('grep "a > b" file.txt | wc -l'), [
			'grep "a > b" file.txt',
			"wc -l",
		]);
		assert.deepEqual(splitShellSegments("cd sub && git status; ls -la"), [
			"cd sub",
			"git status",
			"ls -la",
		]);
		assert.deepEqual(splitShellSegments("rg foo 2>/dev/null | head -n 10"), [
			"rg foo",
			"head -n 10",
		]);
	});

	it("rejects unclosed quotes, redirections, command substitutions, and background jobs", () => {
		assert.equal(splitShellSegments('grep "unclosed'), null);
		assert.equal(splitShellSegments("echo hi > out.txt"), null);
		assert.equal(splitShellSegments("echo hi >> out.txt"), null);
		assert.equal(splitShellSegments("echo hi >/dev/null.txt"), null);
		assert.equal(splitShellSegments("ls $(touch x)"), null);
		assert.equal(splitShellSegments('ls "hello $(touch x)"'), null);
		assert.equal(splitShellSegments("ls `touch x`"), null);
		assert.equal(splitShellSegments("diff <(ls a) <(ls b)"), null);
		assert.equal(splitShellSegments("ls &"), null);
	});
});

describe("isSafeReadOnlyCommand", () => {
	it("allows safe read-only inspection commands", () => {
		const safeCommands = [
			"ls -la",
			"rg -n foo src/",
			"fd .ts src",
			"cat package.json | jq .name",
			"git status",
			"git -C /tmp/repo --no-pager log -n 5 --oneline",
			"git diff HEAD~1",
			"git branch",
			"git branch -a --contains main",
			"git branch --list 'feat/*'",
			"git tag -l",
			"git remote -v",
			"git stash list",
			"git worktree list",
			"git config --get user.name",
			"cd src && git status",
			'grep "a > b; c | d" README.md',
			"rg foo 2>/dev/null | wc -l",
			"LC_ALL=C sort src/index.ts | uniq",
			"sed -n '1,20p' src/index.ts",
			"awk '{ if ($1 > 5) print $1 }' data.txt",
			"find . -maxdepth 2 -name '*.ts'",
			"npm list --depth=0",
			"npm audit",
			"node --version",
			"python3 -V",
			"pwd",
		];

		for (const cmd of safeCommands) {
			assert.equal(isSafeReadOnlyCommand(cmd), true, `Expected safe: ${cmd}`);
		}
	});

	it("blocks destructive, mutating, or arbitrary execution commands", () => {
		const unsafeCommands = [
			"",
			"   ",
			"rm -rf /tmp/foo",
			"touch newfile.txt",
			"mkdir newdir",
			"mv a b",
			"cp a b",
			"echo hi > a.txt",
			"cat a >> b",
			"ls && rm a",
			"ls; python3 -c \"open('x','w')\"",
			"node -e \"require('fs').writeFileSync('x','1')\"",
			"ls $(touch x)",
			"ls `touch x`",
			"find . -delete",
			"find . -exec rm {} \\;",
			"sort -o out.txt in.txt",
			"sed -i 's/a/b/g' file.txt",
			"sed -e '1,5w out.txt' file.txt",
			"sed -f evil.sed file.txt",
			"awk '{print > \"out.txt\"}' file.txt",
			"awk 'BEGIN{system(\"rm x\")}'",
			"git commit -m test",
			"git add .",
			"git push origin main",
			"git checkout -b new-branch",
			"git branch new-branch",
			"git branch -D old-branch",
			"git tag v1.0.0",
			"git tag -d v1.0.0",
			"git remote add origin https://example.com/repo.git",
			"git stash",
			"git stash pop",
			"git config user.name evil",
			"git -c core.fsmonitor=evil status",
			"npm install lodash",
			"npm audit fix",
			"curl -X POST https://example.com",
			"wget https://example.com/file",
			"env rm -rf /tmp/foo",
			"cat file | tee out.txt",
			'echo "unclosed',
		];

		for (const cmd of unsafeCommands) {
			assert.equal(isSafeReadOnlyCommand(cmd), false, `Expected blocked: ${cmd}`);
		}
	});
});
