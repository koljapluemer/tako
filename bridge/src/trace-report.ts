// Reads agent traces from real use (both backends, and older Claude-only traces).
//   trace-report [file]        one session, request by request: turns, tools, tokens, cost
//   trace-report all [days]    every session, aggregated: what is slow, costly, failing, or corrected by the user
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const TRACE_DIR = join(import.meta.dirname, '../../work/traces');
/** Tools whose use right after an edit suggests the user didn't get what they wanted. */
const CORRECTIONS = new Set(['undo', 'revise_edit']);

type Tokens = { input: number; cached: number; written: number; output: number; reasoning?: number };
type LegacyUsage = { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
type Event = {
  ts: string; session?: string; event: string; text?: string; record_ms?: number; transcribe_ms?: number; backend?: string; model?: string; effort?: string;
  tool?: string; ms?: number; ok?: boolean; error?: string; swap_ms?: number; publish_ms?: number; result_bytes?: number;
  revision_before?: number; revision_after?: number; phases?: Record<string, number>;
  turn?: number; gap_ms?: number; tokens?: Tokens; chars?: { prefix: number; earlier: number; current: number };
  cache?: { type: string; reason?: string };
  turns?: number; model_ms?: number; cost_usd?: number | null; reply?: string;
  data?: { type?: string; subtype?: string; result?: string; duration_ms?: number; duration_api_ms?: number; num_turns?: number; total_cost_usd?: number; usage?: LegacyUsage };
};

/** One user request and everything traced until the next one. */
type Request = {
  file: string; event: Event; rest: Event[];
  tools: Event[]; turns: Event[]; result?: Event; legacy?: Event['data'];
  ok: boolean | null; ms: number | null; modelMs: number | null; turnCount: number | null; cost: number | null; tokens: Tokens | null;
  edited: boolean; correctedNext: boolean;
};

const k = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n));
const quantile = (values: number[], q: number) => {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
};
const spread = (values: number[], format: (n: number) => string = String) =>
  values.length ? `median ${format(quantile(values, 0.5))}, p90 ${format(quantile(values, 0.9))}` : 'n/a';
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const dollars = (n: number) => `$${n.toFixed(3)}`;
const percent = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : 'n/a');

function readRequests(file: string): Request[] {
  const events = readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line) as Event]; } catch { return []; }
  });
  const starts = events.flatMap((event, index) => (event.event === 'request' ? [index] : []));
  const requests = starts.map((start, position): Request => {
    const event = events[start]!;
    const rest = events.slice(start + 1, starts[position + 1] ?? events.length);
    const tools = rest.filter((item) => item.event === 'tool');
    const turns = rest.filter((item) => item.event === 'turn');
    const result = rest.find((item) => item.event === 'result');
    const legacy = rest.find((item) => item.data?.type === 'result')?.data;
    const tokens = result?.tokens ?? null;
    return {
      file, event, rest, tools, turns, result, legacy,
      ok: result?.ok ?? (legacy ? legacy.subtype === 'success' : null),
      ms: result?.ms ?? legacy?.duration_ms ?? null,
      modelMs: result?.model_ms ?? null,
      turnCount: result?.turns ?? legacy?.num_turns ?? null,
      cost: result?.cost_usd ?? null,
      tokens,
      edited: tools.some((tool) => tool.revision_after != null && tool.revision_before != null && tool.revision_after > tool.revision_before),
      correctedNext: false,
    };
  });
  requests.forEach((request, index) => {
    const next = requests[index + 1];
    request.correctedNext = request.edited && !!next?.tools[0] && CORRECTIONS.has(next.tools.find((tool) => tool.tool !== 'get_focus')?.tool ?? '');
  });
  return requests;
}

function printRequest(request: Request) {
  const { event, rest, tools, result, legacy } = request;
  const who = [event.backend, event.model, event.effort].filter(Boolean).join(' ');
  console.log(`\n"${event.text}"${who ? `  [${who}]` : ''}`);
  const toolMs = tools.reduce((sum, tool) => sum + (tool.ms ?? 0), 0);
  const speech = event.record_ms != null ? `, speech ${event.record_ms + (event.transcribe_ms ?? 0)} ms before this` : '';
  console.log(`  total ${request.ms ?? '?'} ms: tools ${toolMs} ms, model ${request.modelMs ?? legacy?.duration_api_ms ?? '?'} ms${speech}`);
  // Turns and tools interleave in time; print them in trace order.
  for (const item of rest) {
    if (item.event === 'turn' && item.tokens) {
      const t = item.tokens;
      const time = item.ms != null ? `${item.ms} ms` : `+${item.gap_ms} ms`;
      const size = item.chars ? `; chars prefix ${k(item.chars.prefix)} earlier ${k(item.chars.earlier)} current ${k(item.chars.current)}` : '';
      const miss = item.cache?.type === 'cache_miss' ? `; cache miss: ${item.cache.reason}` : '';
      console.log(`  turn ${item.turn} ${time}: in ${k(t.input)} (cached ${k(t.cached)}, written ${k(t.written)}), out ${k(t.output)}${t.reasoning ? ` (reasoning ${k(t.reasoning)})` : ''}${size}${miss}`);
    } else if (item.event === 'escalate') {
      const { to, reason } = item as { to?: string; reason?: string };
      console.log(`  escalated to ${to}: ${reason}`);
    } else if (item.event === 'tool') {
      const swap = item.swap_ms ?? item.publish_ms;
      const phases = Object.entries({ ...item.phases, ...(swap != null && { swap_ms: swap }) }).map(([name, ms]) => `${name} ${ms}`).join(', ');
      const bytes = item.result_bytes != null ? `, ${k(item.result_bytes)} B` : '';
      console.log(`    ${item.ok ? ' ' : '!'} ${item.tool} ${item.ms} ms${bytes}${phases ? ` (${phases})` : ''}${item.error ? `: ${item.error}` : ''}`);
    }
  }
  if (result?.tokens) {
    const t = result.tokens;
    console.log(`  ${result.ok ? 'ok' : 'FAILED'}, ${result.turns} turns; tokens in ${k(t.input)} (cached ${k(t.cached)}), out ${k(t.output)}; ${result.cost_usd != null ? dollars(result.cost_usd) : 'no price'} at list price`);
    if (!result.ok) console.log(`  reply: ${result.reply}`);
  } else if (legacy?.usage) {
    const { input_tokens: input = 0, cache_creation_input_tokens: written = 0, cache_read_input_tokens: read = 0, output_tokens: output = 0 } = legacy.usage;
    console.log(`  tokens: input ${input}, cache write ${written}, cache read ${read}, output ${output}; $${legacy.total_cost_usd?.toFixed(3) ?? '?'} session total at list price`);
  } else {
    console.log('  no result: the request did not finish in this trace');
  }
  if (request.correctedNext) console.log('  the next request undid or revised this edit');
}

function printSummary(requests: Request[], sessions: number) {
  const finished = requests.filter((request) => request.ok != null);
  const failed = finished.filter((request) => request.ok === false);
  const edits = requests.filter((request) => request.edited);
  const corrected = edits.filter((request) => request.correctedNext);
  const withTokens = requests.flatMap((request) => (request.tokens ? [request.tokens] : []));
  const input = withTokens.reduce((sum, t) => sum + t.input, 0);
  const cached = withTokens.reduce((sum, t) => sum + t.cached, 0);
  const costs = requests.flatMap((request) => (request.cost != null ? [request.cost] : []));
  const ms = requests.flatMap((request) => (request.ms != null ? [request.ms] : []));
  const modelShare = requests.flatMap((request) => (request.ms && request.modelMs != null ? [request.modelMs / request.ms] : []));

  console.log(`${sessions} sessions, ${requests.length} requests (${finished.length} finished)`);
  const backends = new Map<string, number>();
  for (const request of requests) {
    const key = [request.event.backend ?? 'claude (old trace)', request.event.model, request.event.effort].filter(Boolean).join(' ');
    backends.set(key, (backends.get(key) ?? 0) + 1);
  }
  for (const [key, count] of backends) console.log(`  ${count} × ${key}`);

  console.log('\noutcome');
  console.log(`  failed: ${failed.length} (${percent(failed.length, finished.length)} of finished)`);
  console.log(`  edits: ${edits.length}; undone or revised by the next request: ${corrected.length} (${percent(corrected.length, edits.length)})`);

  const escalations = requests.flatMap((request) => request.rest.filter((item) => item.event === 'escalate'));
  if (escalations.length) {
    const reasons = new Map<string, number>();
    for (const item of escalations) {
      const reason = String((item as { reason?: string }).reason ?? '?').replace(/^\d+ /, 'n ');
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
    console.log(`  escalated to a stronger model: ${escalations.length} (${percent(escalations.length, requests.length)}): ${[...reasons].map(([reason, count]) => `${reason} ${count}`).join(', ')}`);
  }

  console.log('\nspeed');
  console.log(`  total per request: ${spread(ms, seconds)}`);
  if (modelShare.length) console.log(`  share spent waiting for the model: ${spread(modelShare, (n) => `${Math.round(n * 100)}%`)}`);
  console.log(`  turns per request: ${spread(requests.flatMap((request) => (request.turnCount != null ? [request.turnCount] : [])))}`);

  console.log('\ncost');
  if (costs.length) console.log(`  per request: ${spread(costs, dollars)}; total ${dollars(costs.reduce((a, b) => a + b, 0))}`);
  if (input) console.log(`  input tokens served from cache: ${percent(cached, input)}`);
  const misses = new Map<string, number>();
  for (const request of requests) for (const turn of request.turns) if (turn.cache?.type === 'cache_miss') misses.set(turn.cache.reason ?? '?', (misses.get(turn.cache.reason ?? '?') ?? 0) + 1);
  if (misses.size) console.log(`  cache misses: ${[...misses].map(([reason, count]) => `${reason} ${count}`).join(', ')}`);

  console.log('\ntools (calls, errors, time)');
  const byTool = new Map<string, Event[]>();
  for (const request of requests) for (const tool of request.tools) byTool.set(tool.tool ?? '?', [...(byTool.get(tool.tool ?? '?') ?? []), tool]);
  const rows = [...byTool].sort((a, b) => b[1].reduce((s, t) => s + (t.ms ?? 0), 0) - a[1].reduce((s, t) => s + (t.ms ?? 0), 0));
  for (const [name, calls] of rows) {
    const errors = calls.filter((call) => call.ok === false).length;
    console.log(`  ${name}: ${calls.length} calls, ${errors} errors, ${spread(calls.map((call) => call.ms ?? 0), (n) => `${n} ms`)}`);
  }
  const phases = new Map<string, number[]>();
  for (const request of requests) for (const tool of request.tools) for (const [phase, value] of Object.entries(tool.phases ?? {})) phases.set(phase, [...(phases.get(phase) ?? []), value]);
  const slowPhases = [...phases].map(([phase, values]) => [phase, quantile(values, 0.9)] as const).filter(([, p90]) => p90 >= 500).sort((a, b) => b[1] - a[1]);
  if (slowPhases.length) console.log(`  slowest edit phases (p90): ${slowPhases.map(([phase, p90]) => `${phase} ${p90} ms`).join(', ')}`);

  const errors = new Map<string, number>();
  for (const request of requests) for (const tool of request.tools) if (tool.error) {
    const key = `${tool.tool}: ${tool.error.split('\n')[0]!.slice(0, 100)}`;
    errors.set(key, (errors.get(key) ?? 0) + 1);
  }
  if (errors.size) {
    console.log('\nmost common tool errors');
    for (const [message, count] of [...errors].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${count} × ${message}`);
  }
  if (failed.length) {
    console.log('\nfailed requests');
    for (const request of failed.slice(-8)) console.log(`  "${request.event.text}" → ${request.result?.reply ?? request.legacy?.result ?? '?'}  (${request.file})`);
  }
}

const traceFiles = () => readdirSync(TRACE_DIR).filter((file) => file.endsWith('.jsonl')).sort().map((file) => join(TRACE_DIR, file));

if (process.argv[2] === 'all') {
  const days = Number(process.argv[3] ?? 0);
  const since = days > 0 ? Date.now() - days * 86_400_000 : 0;
  const files = traceFiles().filter((file) => statSync(file).mtimeMs >= since);
  const requests = files.flatMap(readRequests);
  if (!requests.length) throw new Error(`no requests in ${TRACE_DIR}${days ? ` from the last ${days} days` : ''}`);
  printSummary(requests, new Set(requests.map((request) => request.file)).size);
} else {
  const file = process.argv[2] || traceFiles().at(-1);
  if (!file) throw new Error(`no traces in ${TRACE_DIR}`);
  console.log(file);
  readRequests(file).forEach(printRequest);
}
