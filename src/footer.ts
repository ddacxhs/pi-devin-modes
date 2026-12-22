/**
 * Custom inline footer for pi-devin-modes.
 *
 * Renders the active mode badge (`⚡ normal`, `🔍 ask`, `📝 plan`) directly next
 * to the model name and thinking level on line 2 of Pi's footer instead of
 * taking an extra 3rd line via `setStatus`.
 *
 * Zero required external runtime dependencies: pure-Node ANSI/width helpers
 * are used by default so `node --test` and CI run cleanly without `npm install`,
 * while Pi's native `@earendil-works/pi-tui` helpers are adopted opportunistically
 * at runtime when available.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";
import type { AgentMode } from "./utils.ts";

export interface FooterThemeLike {
	fg: (color: string, text: string) => string;
}

export interface FooterModelLike {
	id?: string;
	provider?: string;
	reasoning?: boolean;
	contextWindow?: number;
}

export interface FooterUsageLike {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: number | { total?: number };
}

export interface FooterEntryLike {
	type: string;
	usage?: FooterUsageLike;
	message?: {
		role?: string;
		usage?: FooterUsageLike;
	};
}

export interface FooterContextUsageLike {
	contextWindow?: number;
	percent?: number | null;
}

export interface RenderFooterParams {
	width: number;
	mode: AgentMode;
	theme: FooterThemeLike;
	cwd: string;
	home?: string;
	gitBranch?: string | null;
	sessionName?: string;
	model?: FooterModelLike;
	thinkingLevel?: string;
	availableProviderCount?: number;
	entries?: readonly FooterEntryLike[];
	contextUsage?: FooterContextUsageLike;
	extensionStatuses?: ReadonlyMap<string, string>;
	statusKey?: string;
}

export interface DevinModesFooterOptions {
	getMode: () => AgentMode;
	getCtx: () => ExtensionContext | undefined;
	getThinkingLevel: () => string | undefined;
	getSessionName: () => string | undefined;
	statusKey: string;
	onMount?: (tui: { requestRender: () => void }) => void;
	onDispose?: () => void;
}

// ============================================================================
// ANSI-aware width & truncation helpers (zero runtime dependency + pi-tui upgrade)
// ============================================================================

const ANSI_REGEX = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x07\x1b]*(?:\x07|\x1b\\))/g;
const ANSI_AT_START_REGEX = /^(?:\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|_[^\x07\x1b]*(?:\x07|\x1b\\)))/;
const EXTENDED_PICTOGRAPHIC_REGEX = /\p{Extended_Pictographic}/u;
const ZERO_WIDTH_REGEX = /^(?:\p{Mark}|\p{Format}|[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F])+$/u;

const graphemeSegmenter =
	typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
		? new Intl.Segmenter(undefined, { granularity: "grapheme" })
		: null;

function splitGraphemes(text: string): string[] {
	if (graphemeSegmenter) {
		return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
	}
	return Array.from(text);
}

function isFullwidthCodePoint(cp: number): boolean {
	return (
		cp >= 0x1100 &&
		(cp <= 0x115f ||
			cp === 0x2329 ||
			cp === 0x232a ||
			(cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
			(cp >= 0x3250 && cp <= 0x4dbf) ||
			(cp >= 0x4e00 && cp <= 0xa4c6) ||
			(cp >= 0xa960 && cp <= 0xa97c) ||
			(cp >= 0xac00 && cp <= 0xd7a3) ||
			(cp >= 0xf900 && cp <= 0xfaff) ||
			(cp >= 0xfe10 && cp <= 0xfe19) ||
			(cp >= 0xfe30 && cp <= 0xfe6b) ||
			(cp >= 0xff01 && cp <= 0xff60) ||
			(cp >= 0xffe0 && cp <= 0xffe6) ||
			(cp >= 0x1b000 && cp <= 0x1b001) ||
			(cp >= 0x1f200 && cp <= 0x1f251) ||
			(cp >= 0x20000 && cp <= 0x3fffd))
	);
}

function graphemeWidth(segment: string): number {
	if (!segment || ZERO_WIDTH_REGEX.test(segment)) {
		return 0;
	}
	if (EXTENDED_PICTOGRAPHIC_REGEX.test(segment)) {
		return segment.includes("\uFE0E") ? 1 : 2;
	}
	const cp = segment.codePointAt(0);
	if (cp === undefined || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
		return 0;
	}
	return isFullwidthCodePoint(cp) ? 2 : 1;
}

function fallbackVisibleWidth(str: string): number {
	const stripped = str.replace(ANSI_REGEX, "");
	let width = 0;
	for (const segment of splitGraphemes(stripped)) {
		width += graphemeWidth(segment);
	}
	return width;
}

function fallbackTruncateToWidth(text: string, maxWidth: number, ellipsis = "..."): string {
	if (maxWidth <= 0) {
		return "";
	}
	if (fallbackVisibleWidth(text) <= maxWidth) {
		return text;
	}

	const ellipsisWidth = ellipsis ? fallbackVisibleWidth(ellipsis) : 0;
	const budget = maxWidth - ellipsisWidth;
	if (budget <= 0) {
		return ellipsis ? fallbackTruncateToWidth(ellipsis, maxWidth, "") : "";
	}

	let result = "";
	let width = 0;
	let sawAnsi = false;
	let i = 0;

	while (i < text.length) {
		const rest = text.slice(i);
		const ansiMatch = rest.match(ANSI_AT_START_REGEX);
		if (ansiMatch) {
			result += ansiMatch[0];
			sawAnsi = true;
			i += ansiMatch[0].length;
			continue;
		}

		let nextAnsiIndex = text.indexOf("\x1b", i);
		if (nextAnsiIndex === -1) {
			nextAnsiIndex = text.length;
		}
		const chunk = text.slice(i, nextAnsiIndex);
		let stopped = false;

		for (const segment of splitGraphemes(chunk)) {
			const w = graphemeWidth(segment);
			if (width + w > budget) {
				stopped = true;
				break;
			}
			result += segment;
			width += w;
		}

		if (stopped) {
			break;
		}
		i = nextAnsiIndex;
	}

	return sawAnsi ? `${result}${ellipsis}\x1b[0m` : `${result}${ellipsis}`;
}

let tuiVisibleWidth: ((str: string) => number) | undefined;
let tuiTruncateToWidth: ((text: string, maxWidth: number, ellipsis?: string, pad?: boolean) => string) | undefined;

// Opportunistically upgrade to Pi's native TUI helpers at runtime when running inside Pi.
// Guarded with .catch(() => {}) so environments without node_modules (node --test, CI) stay clean.
const piTuiSpecifier = "@earendil-works/pi-tui";
void import(piTuiSpecifier)
	.then((mod: Record<string, unknown>) => {
		if (typeof mod.visibleWidth === "function") {
			tuiVisibleWidth = mod.visibleWidth as (str: string) => number;
		}
		if (typeof mod.truncateToWidth === "function") {
			tuiTruncateToWidth = mod.truncateToWidth as (
				text: string,
				maxWidth: number,
				ellipsis?: string,
				pad?: boolean,
			) => string;
		}
	})
	.catch(() => {});

export function visibleWidth(str: string): number {
	return tuiVisibleWidth ? tuiVisibleWidth(str) : fallbackVisibleWidth(str);
}

export function truncateToWidth(text: string, maxWidth: number, ellipsis = "..."): string {
	return tuiTruncateToWidth ? tuiTruncateToWidth(text, maxWidth, ellipsis) : fallbackTruncateToWidth(text, maxWidth, ellipsis);
}

// ============================================================================
// Formatting helpers matching Pi's built-in FooterComponent
// ============================================================================

function sanitizeStatusText(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

export function formatCwdForFooter(cwd: string, home?: string): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));
	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

export function formatModeBadge(mode: AgentMode, theme: FooterThemeLike): string {
	if (mode === "ask") {
		return theme.fg("warning", "🔍 ask");
	}
	if (mode === "plan") {
		return theme.fg("warning", "📝 plan");
	}
	return theme.fg("muted", "⚡ normal");
}

function readCostTotal(usage: FooterUsageLike): number {
	if (typeof usage.cost === "number") return usage.cost;
	if (usage.cost && typeof usage.cost.total === "number") return usage.cost.total;
	return 0;
}

function aggregateUsage(entries: readonly FooterEntryLike[]) {
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let cost = 0;
	let latestCacheHitRate: number | undefined;

	const add = (usage: FooterUsageLike | undefined) => {
		if (!usage) return;
		input += usage.input ?? 0;
		output += usage.output ?? 0;
		cacheRead += usage.cacheRead ?? 0;
		cacheWrite += usage.cacheWrite ?? 0;
		cost += readCostTotal(usage);
	};

	for (const entry of entries) {
		if (entry.type === "usage" && entry.usage) {
			add(entry.usage);
		} else if (entry.type === "message" && entry.message?.role === "assistant" && entry.message.usage) {
			add(entry.message.usage);
			const promptTokens =
				(entry.message.usage.input ?? 0) +
				(entry.message.usage.cacheRead ?? 0) +
				(entry.message.usage.cacheWrite ?? 0);
			latestCacheHitRate = promptTokens > 0 ? ((entry.message.usage.cacheRead ?? 0) / promptTokens) * 100 : undefined;
		} else if (entry.type === "message" && entry.message?.role === "toolResult" && entry.message.usage) {
			add(entry.message.usage);
		} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
			add(entry.usage);
		}
	}

	return { input, output, cacheRead, cacheWrite, cost, latestCacheHitRate };
}

function buildRightSide(
	modelText: string,
	badge: string,
	theme: FooterThemeLike,
): { rendered: string; width: number } {
	const sepText = " • ";
	const rendered = `${theme.fg("dim", modelText)}${theme.fg("dim", sepText)}${badge}`;
	return { rendered, width: visibleWidth(rendered) };
}

/**
 * Render Pi's footer lines with the active `pi-devin-modes` badge placed inline
 * right next to the model name and thinking level on line 2.
 * Returns strictly 2 lines when no *other* extension sets a status.
 */
export function renderDevinModesFooterLines(params: RenderFooterParams): string[] {
	const width = Math.max(0, Math.floor(params.width));
	const { theme, mode } = params;
	const entries = params.entries ?? [];
	const usage = aggregateUsage(entries);
	const contextWindow = params.contextUsage?.contextWindow ?? params.model?.contextWindow ?? 0;
	const contextPercentValue = params.contextUsage?.percent ?? 0;
	const contextPercent =
		params.contextUsage?.percent !== null && params.contextUsage?.percent !== undefined
			? contextPercentValue.toFixed(1)
			: "?";

	// Line 1: cwd (branch) • sessionName
	let pwd = formatCwdForFooter(params.cwd, params.home);
	if (params.gitBranch) {
		pwd = `${pwd} (${params.gitBranch})`;
	}
	if (params.sessionName) {
		pwd = `${pwd} • ${params.sessionName}`;
	}
	const pwdLine = truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "..."));

	// Line 2 left: token stats, cache hit rate, cost, context usage
	const plainStatsParts: string[] = [];
	if (usage.input) plainStatsParts.push(`↑${formatTokens(usage.input)}`);
	if (usage.output) plainStatsParts.push(`↓${formatTokens(usage.output)}`);
	if (usage.cacheRead) plainStatsParts.push(`R${formatTokens(usage.cacheRead)}`);
	if (usage.cacheWrite) plainStatsParts.push(`W${formatTokens(usage.cacheWrite)}`);
	if ((usage.cacheRead > 0 || usage.cacheWrite > 0) && usage.latestCacheHitRate !== undefined) {
		plainStatsParts.push(`CH${usage.latestCacheHitRate.toFixed(1)}%`);
	}
	if (usage.cost) {
		plainStatsParts.push(`$${usage.cost.toFixed(3)}`);
	}

	const contextPercentDisplay =
		contextPercent === "?" ? `?/${formatTokens(contextWindow)}` : `${contextPercent}%/${formatTokens(contextWindow)}`;
	const contextPercentStr =
		contextPercentValue > 90
			? theme.fg("error", contextPercentDisplay)
			: contextPercentValue > 70
				? theme.fg("warning", contextPercentDisplay)
				: theme.fg("dim", contextPercentDisplay);

	let statsLeft =
		plainStatsParts.length > 0 ? `${theme.fg("dim", plainStatsParts.join(" "))} ${contextPercentStr}` : contextPercentStr;
	let statsLeftWidth = visibleWidth(statsLeft);

	if (statsLeftWidth > width) {
		statsLeft = truncateToWidth(statsLeft, width, "...");
		statsLeftWidth = visibleWidth(statsLeft);
	}

	// Line 2 right: [(provider) ]model[ • thinking] • <modeBadge>
	const modelName = params.model?.id || "no-model";
	let modelWithoutProvider = modelName;
	if (params.model?.reasoning) {
		const level = params.thinkingLevel || "off";
		modelWithoutProvider = level === "off" ? `${modelName} • thinking off` : `${modelName} • ${level}`;
	}

	const badge = formatModeBadge(mode, theme);
	const badgeWidth = visibleWidth(badge);
	const sepWidth = visibleWidth(" • ");
	const minPadding = 2;

	let candidateModelText = modelWithoutProvider;
	if ((params.availableProviderCount ?? 0) > 1 && params.model?.provider) {
		const withProvider = `(${params.model.provider}) ${modelWithoutProvider}`;
		const withProviderRight = buildRightSide(withProvider, badge, theme);
		if (statsLeftWidth + minPadding + withProviderRight.width <= width) {
			candidateModelText = withProvider;
		}
	}

	let right = buildRightSide(candidateModelText, badge, theme);
	let statsLine: string;

	if (statsLeftWidth + minPadding + right.width <= width) {
		const padding = " ".repeat(width - statsLeftWidth - right.width);
		statsLine = `${statsLeft}${padding}${right.rendered}`;
	} else {
		const availableForRight = width - statsLeftWidth - minPadding;
		if (availableForRight <= 0) {
			statsLine = statsLeft;
		} else if (availableForRight >= sepWidth + badgeWidth + 1) {
			// Truncate model/thinking portion first so the mode badge stays intact
			const availableForModel = availableForRight - sepWidth - badgeWidth;
			const truncatedModel = truncateToWidth(candidateModelText, availableForModel, "");
			right = buildRightSide(truncatedModel, badge, theme);
			const padding = " ".repeat(Math.max(0, width - statsLeftWidth - right.width));
			statsLine = `${statsLeft}${padding}${right.rendered}`;
		} else {
			// Very narrow terminal: fall back to badge alone (truncated if needed)
			const truncatedBadge = truncateToWidth(badge, availableForRight, "");
			const truncatedBadgeWidth = visibleWidth(truncatedBadge);
			const padding = " ".repeat(Math.max(0, width - statsLeftWidth - truncatedBadgeWidth));
			statsLine = `${statsLeft}${padding}${truncatedBadge}`;
		}
	}

	const lines = [pwdLine, statsLine];

	// Line 3: ONLY render when *other* extensions have statuses
	const statuses = params.extensionStatuses;
	if (statuses && statuses.size > 0) {
		const statusKey = params.statusKey ?? "devin-modes";
		const otherStatuses = Array.from(statuses.entries())
			.filter(([key]) => key !== statusKey)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([, text]) => sanitizeStatusText(text))
			.filter(Boolean);
		if (otherStatuses.length > 0) {
			lines.push(truncateToWidth(otherStatuses.join(" "), width, theme.fg("dim", "...")));
		}
	}

	return lines;
}

/**
 * Create a `ctx.ui.setFooter(...)` factory that displays the active mode inline
 * next to the model & thinking level.
 */
export function createDevinModesFooter(options: DevinModesFooterOptions) {
	return (
		tui: { requestRender: () => void },
		theme: FooterThemeLike,
		footerData: ReadonlyFooterDataProvider,
	) => {
		const unsubBranch = footerData.onBranchChange(() => tui.requestRender());
		options.onMount?.(tui);

		return {
			dispose() {
				unsubBranch();
				options.onDispose?.();
			},
			invalidate() {},
			render(width: number): string[] {
				const ctx = options.getCtx();
				const sessionManager = ctx?.sessionManager as
					| { getEntries?: () => FooterEntryLike[]; getBranch?: () => FooterEntryLike[] }
					| undefined;
				const entries =
					typeof sessionManager?.getEntries === "function"
						? sessionManager.getEntries()
						: typeof sessionManager?.getBranch === "function"
							? sessionManager.getBranch()
							: [];
				const contextUsage =
					typeof ctx?.getContextUsage === "function" ? ctx.getContextUsage() : undefined;

				return renderDevinModesFooterLines({
					width,
					mode: options.getMode(),
					theme,
					cwd: ctx?.cwd ?? process.cwd(),
					home: process.env.HOME || process.env.USERPROFILE,
					gitBranch: footerData.getGitBranch(),
					sessionName: options.getSessionName(),
					model: ctx?.model,
					thinkingLevel: options.getThinkingLevel(),
					availableProviderCount: footerData.getAvailableProviderCount(),
					entries,
					contextUsage,
					extensionStatuses: footerData.getExtensionStatuses(),
					statusKey: options.statusKey,
				});
			},
		};
	};
}
