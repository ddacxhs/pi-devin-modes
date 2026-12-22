import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	formatCwdForFooter,
	formatModeBadge,
	formatTokens,
	renderDevinModesFooterLines,
	truncateToWidth,
	visibleWidth,
} from "../src/footer.ts";

const mockTheme = {
	fg(color: string, text: string) {
		return `[${color}]${text}`;
	},
};

const plainTheme = {
	fg(_color: string, text: string) {
		return text;
	},
};

describe("footer width and formatting helpers", () => {
	it("computes visibleWidth and truncates ANSI, CJK, and emoji strings safely", () => {
		assert.equal(visibleWidth("hello"), 5);
		assert.equal(visibleWidth("\x1b[33m🔍 ask\x1b[0m"), 6);
		assert.equal(visibleWidth("⚡ normal"), 9);
		assert.equal(visibleWidth("中文abc"), 7);

		const truncated = truncateToWidth("\x1b[33mabcdefghi\x1b[0m", 6, "...");
		assert.equal(visibleWidth(truncated), 6);
		assert.match(truncated, /\.\.\./);
		assert.equal(truncateToWidth("abc", 0), "");
	});

	it("formats tokens and cwd matching Pi footer conventions", () => {
		assert.equal(formatTokens(42), "42");
		assert.equal(formatTokens(1540), "1.5k");
		assert.equal(formatTokens(12400), "12k");
		assert.equal(formatTokens(1540000), "1.5M");
		assert.equal(formatTokens(12400000), "12M");

		assert.equal(formatCwdForFooter("/home/user/proj", "/home/user"), "~/proj");
		assert.equal(formatCwdForFooter("/home/user", "/home/user"), "~");
		assert.equal(formatCwdForFooter("/opt/proj", "/home/user"), "/opt/proj");
	});

	it("formats mode badges with distinct theme colors", () => {
		assert.equal(formatModeBadge("normal", mockTheme), "[muted]⚡ normal");
		assert.equal(formatModeBadge("ask", mockTheme), "[warning]🔍 ask");
		assert.equal(formatModeBadge("plan", mockTheme), "[warning]📝 plan");
	});
});

describe("renderDevinModesFooterLines", () => {
	it("renders mode badge inline next to model and thinking level in strictly 2 lines", () => {
		const lines = renderDevinModesFooterLines({
			width: 100,
			mode: "ask",
			theme: plainTheme,
			cwd: "/home/user/app",
			home: "/home/user",
			gitBranch: "main",
			sessionName: "debug",
			model: { id: "deepseek-v4.1-flash", provider: "miao", reasoning: true, contextWindow: 128000 },
			thinkingLevel: "medium",
			availableProviderCount: 2,
			entries: [
				{
					type: "message",
					message: {
						role: "assistant",
						usage: {
							input: 1200,
							output: 300,
							cacheRead: 800,
							cacheWrite: 0,
							cost: { total: 0.012 },
						},
					},
				},
			],
			contextUsage: { contextWindow: 128000, percent: 12.5 },
			// Own status key must NOT create a 3rd line
			extensionStatuses: new Map([["devin-modes", "🔍 ask"]]),
			statusKey: "devin-modes",
		});

		assert.equal(lines.length, 2);
		assert.equal(lines[0], "~/app (main) • debug");
		assert.match(lines[1], /^↑1\.2k ↓300 R800 CH40\.0% \$0\.012 12\.5%\/128k/);
		assert.match(lines[1], /\(miao\) deepseek-v4\.1-flash • medium • 🔍 ask$/);
		assert.equal(visibleWidth(lines[1]), 100);
	});

	it("shows 'thinking off' when reasoning model thinkingLevel is off, and preserves other extension statuses on line 3", () => {
		const lines = renderDevinModesFooterLines({
			width: 100,
			mode: "plan",
			theme: mockTheme,
			cwd: "/opt/repo",
			model: { id: "model-x", provider: "p1", reasoning: true, contextWindow: 100000 },
			thinkingLevel: "off",
			availableProviderCount: 1,
			contextUsage: { contextWindow: 100000, percent: 75 },
			extensionStatuses: new Map([
				["devin-modes", "should-be-hidden"],
				["zeta", "z-status"],
				["alpha", "a\tstatus\nline"],
			]),
			statusKey: "devin-modes",
		});

		assert.equal(lines.length, 3);
		assert.match(lines[1], /\[warning\]75\.0%\/100k/);
		assert.match(lines[1], /\[dim\]model-x • thinking off\[dim\] • \[warning\]📝 plan$/);
		assert.equal(lines[2], "a status line z-status");
	});

	it("colors context usage above 90% as error and never exceeds narrow widths", () => {
		const lines = renderDevinModesFooterLines({
			width: 48,
			mode: "normal",
			theme: mockTheme,
			cwd: "/very/long/path/to/some/project/directory",
			model: { id: "very-long-model-name-for-narrow-terminal", provider: "provider", reasoning: true },
			thinkingLevel: "high",
			availableProviderCount: 2,
			contextUsage: { contextWindow: 64000, percent: 94.2 },
		});

		assert.equal(lines.length, 2);
		assert.match(lines[1], /\[error\]94\.2%\/64k/);
		for (const line of lines) {
			assert.ok(visibleWidth(line.replace(/\[[a-z]+\]/g, "")) <= 48, `Expected line width <= 48: ${line}`);
		}
		assert.match(lines[1], /⚡ normal/);

		const tinyLines = renderDevinModesFooterLines({
			width: 22,
			mode: "ask",
			theme: plainTheme,
			cwd: "/a/b",
			model: { id: "very-long-model", reasoning: true },
			thinkingLevel: "high",
			contextUsage: { contextWindow: 100000, percent: 50 },
		});
		assert.equal(tinyLines.length, 2);
		for (const line of tinyLines) {
			assert.ok(visibleWidth(line) <= 22, `Expected tiny line width <= 22: ${line}`);
		}
	});
});
