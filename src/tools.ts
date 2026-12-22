/**
 * Tool registrations for pi-devin-modes:
 * - write_plan (Plan-only)
 * - exit_plan_mode (Plan-only)
 * - ask_user_question (readOnlyHint: true)
 * - todo_write (readOnlyHint: true)
 *
 * All 4 tools default to `defaultActive: false` so Pi starts with zero plugin
 * overhead until the user manually switches mode or passes `--ask` / `--plan`.
 */

import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import {
	buildPlanRelativePath,
	formatPlanMarkdown,
	formatTodoSummary,
	resolveSafePlanPath,
	type AgentMode,
	type PlanMetadata,
	type TodoItem,
	type TodoStatus,
} from "./utils.ts";

export interface DevinModeToolsController {
	getEffectiveMode: () => AgentMode;
	getCurrentPlan: () => PlanMetadata | undefined;
	setCurrentPlan: (plan: PlanMetadata | undefined, ctx: ExtensionToolContext) => void;
	getTodos: () => TodoItem[];
	setTodos: (todos: TodoItem[], ctx: ExtensionToolContext) => void;
	approveAndExitPlan: (ctx: ExtensionToolContext, executeAfterExit: boolean, summary?: string) => void;
}

interface QuestionOptionInput {
	label: string;
	description?: string;
}

interface QuestionInput {
	header?: string;
	question: string;
	options: QuestionOptionInput[];
	multiSelect?: boolean;
}

interface AskAnswerRecord {
	header?: string;
	question: string;
	answers: string[];
	customAnswer?: string;
}

const VALID_TODO_STATUSES = new Set<TodoStatus>(["pending", "in_progress", "completed", "cancelled"]);

function textResult<T>(text: string, details?: T) {
	return {
		content: [{ type: "text" as const, text }],
		details,
	};
}

function errorResult<T>(text: string, details?: T) {
	return {
		content: [{ type: "text" as const, text }],
		details,
		isError: true,
	};
}

export function registerDevinModeTools(pi: ExtensionAPI, controller: DevinModeToolsController): void {
	// 1. write_plan (Plan-only; inactive until plugin is activated, then kept frozen for prompt caching)
	pi.registerTool({
		name: "write_plan",
		label: "Write Plan",
		description:
			"[Plan mode only] Create or overwrite the full implementation plan Markdown file in `.pi/plans/`. Only callable while Plan mode is active.",
		promptSnippet: "[Plan mode only] Create or update the Markdown implementation plan in .pi/plans/",
		defaultActive: false,
		parameters: {
			type: "object",
			properties: {
				title: { type: "string", description: "Short title for the plan" },
				summary: { type: "string", description: "One-sentence summary of the plan" },
				plan: { type: "string", description: "Complete plan content in Markdown" },
			},
			required: ["title", "summary", "plan"],
		} as any,
		async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
			if (controller.getEffectiveMode() !== "plan") {
				return errorResult(
					"write_plan is only available in Plan mode. Enter Plan mode with /devin-plan, /devin-mode plan, or Ctrl+Alt+P first.",
				);
			}

			const params = (rawParams ?? {}) as { title?: unknown; summary?: unknown; plan?: unknown };
			const title = typeof params.title === "string" ? params.title.trim() : "";
			const summary = typeof params.summary === "string" ? params.summary.trim() : "";
			const planBody = typeof params.plan === "string" ? params.plan.trim() : "";

			if (!title || !summary || !planBody) {
				return errorResult("write_plan requires non-empty `title`, `summary`, and `plan` strings.");
			}

			const existingPlan = controller.getCurrentPlan();
			const existingSafePath = existingPlan?.relativePath
				? resolveSafePlanPath(ctx.cwd, existingPlan.relativePath)
				: null;
			const relativePath = existingSafePath && existingPlan ? existingPlan.relativePath : buildPlanRelativePath(title);
			const absPath = resolveSafePlanPath(ctx.cwd, relativePath);

			if (!absPath) {
				return errorResult(`Refusing to write plan outside \`.pi/plans/\`: ${relativePath}`);
			}

			const markdown = formatPlanMarkdown(title, summary, planBody);
			fs.mkdirSync(path.dirname(absPath), { recursive: true });
			fs.writeFileSync(absPath, markdown, "utf8");

			const planMeta: PlanMetadata = { title, summary, relativePath };
			controller.setCurrentPlan(planMeta, ctx);

			const lineCount = markdown.split("\n").length - 1;
			return textResult(`Saved plan "${title}" to \`${relativePath}\` (${lineCount} lines).`, planMeta);
		},
	});

	// 2. exit_plan_mode (Plan-only; inactive until plugin is activated, then kept frozen for prompt caching)
	pi.registerTool({
		name: "exit_plan_mode",
		label: "Exit Plan Mode",
		description:
			"[Plan mode only] Signal that planning is complete and ask the user to approve, refine, or stay in Plan mode. Only callable while Plan mode is active.",
		promptSnippet: "[Plan mode only] Finish planning and request user approval to exit Plan mode",
		defaultActive: false,
		parameters: {
			type: "object",
			properties: {
				summary: {
					type: "string",
					description: "Optional brief summary of the final plan for the approval prompt",
				},
			},
		} as any,
		async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
			if (controller.getEffectiveMode() !== "plan") {
				return errorResult("exit_plan_mode can only be called while in Plan mode.");
			}

			const params = (rawParams ?? {}) as { summary?: unknown };
			const summary = typeof params.summary === "string" ? params.summary.trim() : undefined;
			const currentPlan = controller.getCurrentPlan();

			if (!ctx.hasUI) {
				return textResult(
					"No interactive UI available to request approval. Present your plan in text and let the user exit Plan mode with /devin-mode normal or /devin-plan.",
					{ approved: false, action: "no_ui", plan: currentPlan },
				);
			}

			const titleParts = ["Plan ready for approval"];
			if (currentPlan?.title) {
				titleParts.push(currentPlan.title);
			}
			if (currentPlan?.relativePath) {
				titleParts.push(`(${currentPlan.relativePath})`);
			}

			const optionExecute = "Approve and execute plan";
			const optionExitOnly = "Approve and exit Plan mode (execute later)";
			const optionRefine = "Refine plan (provide feedback)";
			const optionStay = "Stay in Plan mode";

			const choice = await ctx.ui.select(titleParts.join(" — "), [
				optionExecute,
				optionExitOnly,
				optionRefine,
				optionStay,
			]);

			if (choice === optionExecute) {
				controller.approveAndExitPlan(ctx, true, summary);
				return textResult(
					"User approved the plan and chose to execute it immediately. Plan mode is exited and full tools are restored. Briefly acknowledge and wait for the follow-up implementation prompt.",
					{ approved: true, execute: true, plan: currentPlan },
				);
			}

			if (choice === optionExitOnly) {
				controller.approveAndExitPlan(ctx, false, summary);
				return textResult(
					"User approved the plan and exited Plan mode (deferred execution). Full tools are restored; wait for the user's next instruction.",
					{ approved: true, execute: false, plan: currentPlan },
				);
			}

			if (choice === optionRefine) {
				const feedback =
					typeof ctx.ui.editor === "function"
						? await ctx.ui.editor("Feedback to refine the plan:", "")
						: typeof ctx.ui.input === "function"
							? await ctx.ui.input("Feedback to refine the plan:", "Describe what to change...")
							: undefined;

				if (feedback?.trim()) {
					return textResult(
						`User requested revisions to the plan (staying in Plan mode):\n\n${feedback.trim()}\n\nPlease revise the plan using \`write_plan\` and call \`exit_plan_mode\` again when ready.`,
						{ approved: false, action: "refine", feedback: feedback.trim(), plan: currentPlan },
					);
				}
			}

			return textResult("User chose to stay in Plan mode. Wait for further instructions or questions.", {
				approved: false,
				action: "stay",
				plan: currentPlan,
			});
		},
	});

	// 3. ask_user_question (read-only; inactive until plugin is activated, then kept frozen for prompt caching)
	pi.registerTool({
		name: "ask_user_question",
		label: "Ask User Question",
		description:
			"Ask the user 1 to 4 structured multiple-choice questions to clarify requirements, scope, or design decisions.",
		promptSnippet: "Ask the user 1-4 structured multiple-choice questions to clarify requirements or decisions",
		defaultActive: false,
		annotations: { readOnlyHint: true },
		parameters: {
			type: "object",
			properties: {
				questions: {
					type: "array",
					minItems: 1,
					maxItems: 4,
					description: "1 to 4 focused questions to ask the user",
					items: {
						type: "object",
						properties: {
							header: { type: "string", description: "Short contextual label (e.g. Scope, Storage)" },
							question: { type: "string", description: "The full question text" },
							options: {
								type: "array",
								minItems: 2,
								items: {
									type: "object",
									properties: {
										label: { type: "string", description: "Short option label" },
										description: { type: "string", description: "Optional option explanation" },
									},
									required: ["label"],
								},
							},
							multiSelect: { type: "boolean", description: "Allow selecting multiple options" },
						},
						required: ["question", "options"],
					},
				},
			},
			required: ["questions"],
		} as any,
		async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
			const params = (rawParams ?? {}) as { questions?: unknown };
			const rawQuestions = Array.isArray(params.questions) ? (params.questions as QuestionInput[]) : [];

			if (rawQuestions.length === 0) {
				return errorResult("ask_user_question requires at least 1 question.", { answers: [], cancelled: true });
			}

			if (!ctx.hasUI) {
				return textResult(
					"No interactive UI available. Ask these clarifying questions directly in plain text in your response.",
					{ answers: [], cancelled: true },
				);
			}

			const questions = rawQuestions.slice(0, 4);
			const answers: AskAnswerRecord[] = [];
			let cancelled = false;

			for (let idx = 0; idx < questions.length; idx++) {
				const q = questions[idx];
				const prefix = q.header?.trim() ? `[${q.header.trim()}] ` : `Q${idx + 1}: `;
				const promptTitle = `${prefix}${q.question}`;
				const validOptions = Array.isArray(q.options) ? q.options.filter((opt) => opt?.label?.trim()) : [];

				if (q.multiSelect) {
					const selectedLabels = new Set<string>();
					const customAnswers: string[] = [];
					const doneLabel = "✓ Done";
					const otherLabel = "Other (add custom answer)";

					while (true) {
						const choiceList = [
							...validOptions.map((opt) => {
								const mark = selectedLabels.has(opt.label) ? "[x]" : "[ ]";
								return opt.description ? `${mark} ${opt.label} — ${opt.description}` : `${mark} ${opt.label}`;
							}),
							otherLabel,
							doneLabel,
						];

						const picked = await ctx.ui.select(promptTitle, choiceList);
						if (picked === undefined) {
							cancelled = true;
							break;
						}
						if (picked === doneLabel) {
							break;
						}
						if (picked === otherLabel) {
							const custom = await ctx.ui.input(q.question, "Enter custom answer...");
							if (custom === undefined) {
								cancelled = true;
								break;
							}
							if (custom.trim()) {
								customAnswers.push(custom.trim());
							}
							continue;
						}

						const chosenIndex = choiceList.indexOf(picked);
						const chosenOption = validOptions[chosenIndex];
						if (chosenOption) {
							if (selectedLabels.has(chosenOption.label)) {
								selectedLabels.delete(chosenOption.label);
							} else {
								selectedLabels.add(chosenOption.label);
							}
						}
					}

					if (cancelled) {
						break;
					}

					const combined = [...selectedLabels, ...customAnswers];
					answers.push({
						header: q.header,
						question: q.question,
						answers: combined,
						...(customAnswers.length > 0 ? { customAnswer: customAnswers.join("; ") } : {}),
					});
					continue;
				}

				const otherSingle = "Other (type custom answer)";
				const displayOptions = validOptions.map((opt) =>
					opt.description ? `${opt.label} — ${opt.description}` : opt.label,
				);
				const picked = await ctx.ui.select(promptTitle, [...displayOptions, otherSingle]);

				if (picked === undefined) {
					cancelled = true;
					break;
				}

				if (picked === otherSingle) {
					const custom = await ctx.ui.input(q.question, "Enter your answer...");
					if (custom === undefined) {
						cancelled = true;
						break;
					}
					const clean = custom.trim();
					answers.push({
						header: q.header,
						question: q.question,
						answers: clean ? [clean] : [],
						customAnswer: clean,
					});
				} else {
					const chosenIndex = displayOptions.indexOf(picked);
					const chosenLabel = validOptions[chosenIndex]?.label ?? picked;
					answers.push({
						header: q.header,
						question: q.question,
						answers: [chosenLabel],
					});
				}
			}

			if (cancelled && answers.length === 0) {
				return textResult("User cancelled the clarification questions.", { answers, cancelled: true });
			}

			const formatted = answers
				.map((item, i) => {
					const tag = item.header?.trim() ? `[${item.header.trim()}] ` : `${i + 1}. `;
					const reply = item.answers.length > 0 ? item.answers.join(", ") : "(no selection)";
					return `${tag}${item.question}\n   Answer: ${reply}`;
				})
				.join("\n");

			const suffix = cancelled ? "\n\n(Remaining questions were cancelled by the user.)" : "";
			return textResult(`User answers:\n${formatted}${suffix}`, { answers, cancelled });
		},
	});

	// 4. todo_write (read-only; inactive until plugin is activated, then kept frozen for prompt caching)
	pi.registerTool({
		name: "todo_write",
		label: "Todo Write",
		description:
			"Replace the session todo list to track open questions, exploration findings, or implementation steps.",
		promptSnippet: "Create or update the structured todo list to track open questions, research findings, or plan steps",
		defaultActive: false,
		annotations: { readOnlyHint: true },
		parameters: {
			type: "object",
			properties: {
				todos: {
					type: "array",
					description: "Complete replacement list of todo items",
					items: {
						type: "object",
						properties: {
							id: { type: "string", description: "Unique todo ID" },
							content: { type: "string", description: "Todo description" },
							status: {
								type: "string",
								enum: ["pending", "in_progress", "completed", "cancelled"],
								description: "Current todo status",
							},
						},
						required: ["id", "content", "status"],
					},
				},
			},
			required: ["todos"],
		} as any,
		async execute(_toolCallId, rawParams, _signal, _onUpdate, ctx) {
			const params = (rawParams ?? {}) as { todos?: unknown };
			if (!Array.isArray(params.todos)) {
				return errorResult("todo_write requires a `todos` array.");
			}

			const normalized: TodoItem[] = [];
			for (let i = 0; i < params.todos.length; i++) {
				const raw = params.todos[i] as { id?: unknown; content?: unknown; status?: unknown } | null;
				if (!raw || typeof raw !== "object") continue;
				const content = typeof raw.content === "string" ? raw.content.trim() : "";
				if (!content) continue;
				const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `todo-${i + 1}`;
				const status: TodoStatus =
					typeof raw.status === "string" && VALID_TODO_STATUSES.has(raw.status as TodoStatus)
						? (raw.status as TodoStatus)
						: "pending";
				normalized.push({ id, content, status });
			}

			controller.setTodos(normalized, ctx);

			const completedCount = normalized.filter((item) => item.status === "completed").length;
			const summary = formatTodoSummary(normalized);
			return textResult(`Updated todo list (${completedCount}/${normalized.length} completed):\n${summary}`, {
				todos: normalized,
			});
		},
	});
}
