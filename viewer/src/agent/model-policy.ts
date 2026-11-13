// Which OpenAI model and reasoning effort each turn of a request uses. Decided here, not configured.
//
// Researched 2026-11-13 (developers.openai.com/api/docs/models, /pricing, /deprecations):
// - gpt-6.1-sol ($2 / $0.10 cached / $10 per 1M) is OpenAI's "balance intelligence and cost" model, and the
//   documented replacement for gpt-5 and o3. Its default effort is medium; OpenAI's agent cookbook recommends low or
//   medium for routine steps. Every request starts here: most tako requests are short lookups plus one edit.
// - gpt-6-astra ($10 / $1 / $50) is the flagship for complex reasoning and coding. At 5x the price it is used only
//   once a request shows it is hard: a scripted edit failed, or the request is taking many turns. Escalating on
//   evidence beats both a big model for everything and escalating blindly (Arize's routing study).
// - gpt-6.1-terra and gpt-6-luna are cheaper, but nothing yet shows they write correct IfcOpenShell scripts, and
//   a wrong edit costs the user more than the tokens saved. Use the traces from real use (undo or revise right
//   after an edit, failures, cost per request) to decide whether to route simple requests to them.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Choice = { model: string; effort: Effort; reason: string };

const START: Choice = { model: 'gpt-6.1-sol', effort: 'medium', reason: 'start' };
const HARD: Omit<Choice, 'reason'> = { model: 'gpt-6-astra', effort: 'high' };

/** A request is hard once this many scripted edits have failed in it… */
const FAILED_SCRIPTS_TO_ESCALATE = 2;
/** …or once it has run this many turns without finishing. */
const TURNS_TO_ESCALATE = 12;

/** USD per million tokens, from developers.openai.com/api/docs/pricing (2026-11-13), for the trace's estimate. */
export const PRICES: Record<string, { input: number; cached: number; write: number; output: number }> = {
  'gpt-6-astra': { input: 10, cached: 1, write: 12.5, output: 50 },
  'gpt-6.1-sol': { input: 2, cached: 0.1, write: 2.5, output: 10 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, write: 1.25, output: 5 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5 },
};

/** What the request has done so far. Escalation lasts for the rest of the request; the next one starts over. */
export type Progress = { turns: number; failedScripts: number; current: Choice };

export function chooseModel(progress: Progress | null): Choice {
  if (!progress) return START;
  if (progress.current.model === HARD.model) return progress.current;
  if (progress.failedScripts >= FAILED_SCRIPTS_TO_ESCALATE) return { ...HARD, reason: `${progress.failedScripts} scripted edits failed` };
  if (progress.turns >= TURNS_TO_ESCALATE) return { ...HARD, reason: `${progress.turns} turns without finishing` };
  return progress.current;
}
