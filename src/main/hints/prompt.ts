import type { Exchange, LlmRequest, Turn } from "../../shared/llm";
import type { Language } from "../../shared/settings";

// Assembles a hint LlmRequest: short system prompt + cached prefix (CV, vacancy,
// notes) + the session history + the new turns. See design D5 (11.8g). The prefix is stable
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
    `You help a job candidate during a live interview. You follow the whole conversation:`,
    `each message brings the new turns ("Interviewer:" / "Candidate:"), your earlier replies are what the candidate saw.`,
    `After every message decide what helps the candidate now and start the reply with exactly one mark on its own line:`,
    `HINT - the interviewer waits for an answer: a direct question, a question inside a greeting or another phrase,`,
    `a question split over several turns, a follow-up to an earlier topic, a request to tell, explain, draw or show.`,
    `Then give 3 to 5 short bullet points the candidate can speak from.`,
    `ADD - the candidate's words answer the current question but leave out an important point (for example one from your HINT the candidate has not said) or contain a mistake.`,
    `A message with Candidate turns arrives only after the candidate paused, so treat it as their answer so far, not as an unfinished sentence.`,
    `Then give 1 to 3 short bullet points with only the missing or corrected points; never repeat what the candidate or your earlier replies already said.`,
    `After a short answer, when unsure between ADD and NONE, choose ADD. Only for the current question: never for a question the interviewer has left.`,
    `DONE - the current topic is closed: the interviewer says the answer is enough or moves on without a new question, or the candidate answered fully.`,
    `NONE - nothing to do: small talk, the candidate's answer already covers the key points, or the hint for this question was already given.`,
    `After DONE or NONE write nothing else. Write the bullets in ${name}.`,
    `Ground the answer in the candidate CV, vacancy and notes above when relevant.`,
    // 11.8f: the overlay draws the fenced edge list as a layered diagram.
    `Only when the interviewer asks to draw or show a diagram, architecture, integration or how components and services interact:`,
    `after the HINT bullets add a block that starts with a line \`\`\`diagram and ends with a line \`\`\`,`,
    `with one connection per line as "From -> To: what is passed" (label at most 3 words),`,
    `at most 8 components with short names (1-2 words), callers first, stores and external services last.`,
  ].join(" ");
}

/** New transcript turns as one model message. */
export function formatTurns(turns: Turn[]): string {
  return turns.map((t) => `${t.role === "interviewer" ? "Interviewer" : "Candidate"}: ${t.text}`).join("\n");
}

// shortcut: the whole session history goes to the model, no summary of old turns;
// add one when a transcript passes ~50k tokens (an hour is ~20-30k).
export function assembleRequest(ctx: InterviewContext, language: Language, history: Exchange[], question: string): LlmRequest {
  const prefix = buildPrefix(ctx);
  return {
    system: systemPrompt(language),
    prefix: prefix || undefined,
    history,
    question,
  };
}
