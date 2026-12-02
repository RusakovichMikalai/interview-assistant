import type { LlmRequest, Turn } from "../../shared/llm";
import type { Language } from "../../shared/settings";

// Assembles a hint LlmRequest: short system prompt + cached prefix (CV, vacancy,
// notes) + last N turns + the question. See design D5. The prefix is stable
// across a session so the router's backup profile can cache it.

export interface InterviewContext {
  cv?: string;
  vacancy?: string;
  notes?: string;
}

const LANG_NAME: Record<Language, string> = { ru: "Russian", en: "English" };

/** Cached context block. Empty string when nothing was loaded. */
export function buildPrefix(ctx: InterviewContext): string {
  const parts: string[] = [];
  if (ctx.cv?.trim()) parts.push(`# Candidate CV\n${ctx.cv.trim()}`);
  if (ctx.vacancy?.trim()) parts.push(`# Vacancy\n${ctx.vacancy.trim()}`);
  if (ctx.notes?.trim()) parts.push(`# Notes\n${ctx.notes.trim()}`);
  return parts.join("\n\n");
}

export function systemPrompt(language: Language): string {
  const name = LANG_NAME[language];
  return [
    `You help a job candidate answer interview questions.`,
    `Reply in ${name} as 3 to 5 short bullet points the candidate can speak from.`,
    `Ground the answer in the candidate CV, vacancy and notes above when relevant.`,
    `If the latest interviewer turn is neither a question nor a request (such as "draw" or "tell"), reply with exactly NONE.`,
    // 11.8f: the overlay draws the fenced edge list as a layered diagram.
    `Only when the interviewer asks to draw or show a diagram, architecture, integration or how components and services interact:`,
    `after the bullets add a block that starts with a line \`\`\`diagram and ends with a line \`\`\`,`,
    `with one connection per line as "From -> To: what is passed" (label at most 3 words),`,
    `at most 8 components with short names (1-2 words), callers first, stores and external services last.`,
  ].join(" ");
}

export interface AssembleOptions {
  /** How many recent turns to include as conversation context. */
  lastN?: number;
}

export function assembleRequest(
  ctx: InterviewContext,
  language: Language,
  turns: Turn[],
  question: string,
  opts: AssembleOptions = {},
): LlmRequest {
  const lastN = opts.lastN ?? 10;
  const prefix = buildPrefix(ctx);
  return {
    system: systemPrompt(language),
    prefix: prefix || undefined,
    turns: turns.slice(-lastN),
    question,
  };
}
