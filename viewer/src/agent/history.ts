// Conversation memory for the in-page agent. The latest request stays complete, so follow-ups like "make it wider"
// see exactly what was done; older ones shrink to a digest built from their items, without a model call.
// The building itself is the real memory: the agent can query any fact again, so digests keep intent, not data.

/** The Responses API items this module reads; everything else passes through untouched. */
export type Item = { type?: string; role?: string; [key: string]: unknown };
/** `text` is what the user said; `input` is what was sent, which can add a state block that later requests don't need. */
export type Exchange = { text: string; input: string; items: Item[]; reply: string; ok: boolean };

const CODE_PREVIEW = 200;

function describeCall(name: string, rawArgs: string): string {
  let args: Record<string, unknown>;
  try { args = JSON.parse(rawArgs) as Record<string, unknown>; } catch { return `${name}(${rawArgs.slice(0, CODE_PREVIEW)})`; }
  if (typeof args.code === 'string' && args.code.length > CODE_PREVIEW) args = { ...args, code: `${args.code.slice(0, CODE_PREVIEW)}…` };
  return `${name}(${JSON.stringify(args)})`;
}

/** The parts of a tool result worth remembering: what changed and what went wrong. */
function describeOutput(output: string): string | null {
  let parsed: unknown;
  try { parsed = JSON.parse(output); } catch { return output.startsWith('Error') ? output.slice(0, 300) : null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const { commandId, changed, summary } = parsed as { commandId?: string; changed?: number[]; summary?: string };
  const parts = [
    summary && `summary: ${summary}`,
    commandId && `edit ${commandId}`,
    changed?.length && `changed ${changed.slice(0, 20).map((id) => `#${id}`).join(', ')}${changed.length > 20 ? ` (+${changed.length - 20})` : ''}`,
  ].filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

export function digest(exchange: Exchange): string {
  const lines = [`Earlier request: ${exchange.text}`];
  const outputs = new Map<string, string>();
  for (const item of exchange.items) {
    if (item.type === 'function_call_output') outputs.set(String(item.call_id), String(item.output));
  }
  for (const item of exchange.items) {
    if (item.type !== 'function_call') continue;
    const output = outputs.get(String(item.call_id));
    const outcome = output == null ? null : describeOutput(output);
    lines.push(`- ${describeCall(String(item.name), String(item.arguments))}${outcome ? ` → ${outcome}` : ''}`);
  }
  lines.push(`${exchange.ok ? 'Reply' : 'Failed'}: ${exchange.reply}`);
  return lines.join('\n');
}

/** What to send before a new request: digests of older exchanges, then the latest one in full. */
export function historyInput(exchanges: readonly Exchange[]): Item[] {
  if (!exchanges.length) return [];
  const older = exchanges.slice(0, -1);
  const latest = exchanges.at(-1)!;
  const items: Item[] = [];
  if (older.length) items.push({ role: 'user', content: older.map(digest).join('\n\n') });
  // Reasoning items only matter until the next user message, and digests dropped theirs already.
  items.push({ role: 'user', content: latest.input }, ...latest.items.filter((item) => item.type !== 'reasoning'));
  if (!latest.items.some((item) => item.type === 'message')) items.push({ role: 'assistant', content: latest.reply });
  return items;
}
