// The agent loop, run in this tab: OpenAI's Responses API decides, the tool runner acts on the open document.
// Requests go to /api/openai, a proxy that adds the key (Vite's in dev), so the key never reaches the browser.
import OpenAI from 'openai';
import type { ResponseInputItem, ResponseUsage } from 'openai/resources/responses/responses';
import spec from './agent-spec.json';
import { Listeners, type AgentBackend, type AgentMessage, type Speech } from './backend';
import { historyInput, type Exchange, type Item } from './history';
import { chooseModel, PRICES, type Choice } from './model-policy';
import type { ToolRunner } from './tool-runner';
import type { Trace } from './trace';

const MAX_TURNS = 25;
const REQUEST_TIMEOUT_MS = 10 * 60_000;
/** About 3k tokens. Larger outputs are cut with a note; kit_help's worked examples are needed whole. */
const MAX_OUTPUT_CHARS = 12_000;
const UNCAPPED_TOOLS = new Set(['kit_help']);

// Built once and never reordered, so every request shares a cacheable prefix.
const INSTRUCTIONS = `${spec.instructions}\n\n${spec.vr_prompt}`;
const TOOLS = spec.tools.map(({ name, description, parameters }) => ({
  type: 'function' as const, name, description, parameters, strict: false,
}));
const PREFIX_CHARS = INSTRUCTIONS.length + JSON.stringify(TOOLS).length;
const TOOL_STATUS: Record<string, string> = spec.tool_status;

type Tokens = { input: number; cached: number; written: number; output: number; reasoning: number };

const tokensOf = (usage: ResponseUsage | undefined): Tokens => ({
  input: usage?.input_tokens ?? 0,
  cached: usage?.input_tokens_details?.cached_tokens ?? 0,
  written: usage?.input_tokens_details?.cache_write_tokens ?? 0,
  output: usage?.output_tokens ?? 0,
  reasoning: usage?.output_tokens_details?.reasoning_tokens ?? 0,
});

function costOf(model: string, tokens: Tokens): number | null {
  const price = PRICES[model];
  if (!price) return null;
  const fresh = Math.max(0, tokens.input - tokens.cached - tokens.written);
  return (fresh * price.input + tokens.cached * price.cached + tokens.written * price.write + tokens.output * price.output) / 1e6;
}

function toolOutput(name: string, outcome: { result?: unknown; error?: string }): string {
  const text = outcome.error ? `Error: ${outcome.error}` : JSON.stringify(outcome.result ?? null);
  if (UNCAPPED_TOOLS.has(name) || text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n[cut: ${text.length - MAX_OUTPUT_CHARS} more characters. Narrow the query, or print less.]`;
}

export class OpenAIBackend implements AgentBackend {
  readonly name = 'openai';
  /** Whether the server's key proxy is there; checked once by `probe`. */
  ready = false;
  private client = new OpenAI({
    baseURL: `${location.origin}/api/openai/v1`,
    // The proxy replaces this with the real key.
    apiKey: 'set-by-proxy',
    dangerouslyAllowBrowser: true,
    maxRetries: 3,
  });
  private listeners = new Listeners();
  private exchanges: Exchange[] = [];
  private busy = false;
  private readonly cacheKey = crypto.randomUUID();

  constructor(private runner: ToolRunner, private trace: Trace) {}

  /** Asks the server whether it holds an OpenAI key. A server without the proxy (a plain production build) answers 404. */
  async probe(): Promise<boolean> {
    try {
      const response = await fetch('/api/openai-status');
      this.ready = response.ok && ((await response.json()) as { available?: boolean }).available === true;
    } catch {
      this.ready = false;
    }
    return this.ready;
  }

  onMessage(listener: (message: AgentMessage) => void) {
    return this.listeners.add(listener);
  }

  private finish(message: AgentMessage): AgentMessage {
    this.listeners.send(message);
    return message;
  }

  async ask(text: string, extra: { context?: string; speech?: Speech } = {}): Promise<AgentMessage> {
    if (this.busy) return this.finish({ type: 'error', text: 'Still working on the last request' });
    this.busy = true;
    const input = extra.context ? `${extra.context}\n\nRequest: ${text}` : text;
    let choice: Choice = chooseModel(null);
    this.trace.write('request', { text, context: extra.context, ...extra.speech, backend: this.name, model: choice.model, effort: choice.effort });
    this.listeners.send({ type: 'status', text: `Heard: ${text}` });

    const started = performance.now();
    const total: Tokens = { input: 0, cached: 0, written: 0, output: 0, reasoning: 0 };
    let modelMs = 0;
    let toolMs = 0;
    let turns = 0;
    let failedScripts = 0;
    const cost = { usd: 0, priced: true };
    const items: Item[] = [];
    const history = historyInput(this.exchanges);
    const earlierChars = JSON.stringify(history).length;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);

    const done = (ok: boolean, reply: string): AgentMessage => {
      clearTimeout(timer);
      this.busy = false;
      this.exchanges.push({ text, input, items, reply, ok });
      this.trace.write('result', {
        ok, turns, ms: Math.round(performance.now() - started), model_ms: modelMs, tool_ms: toolMs,
        tokens: total, cost_usd: cost.priced ? cost.usd : null, model: choice.model, reply,
      });
      return this.finish({ type: ok ? 'reply' : 'error', text: reply });
    };

    try {
      while (turns < MAX_TURNS) {
        const next = chooseModel(turns ? { turns, failedScripts, current: choice } : null);
        if (next.model !== choice.model) {
          this.trace.write('escalate', { from: choice.model, to: next.model, effort: next.effort, reason: next.reason, turn: turns + 1 });
          this.listeners.send({ type: 'status', text: 'Thinking harder…' });
          // Encrypted reasoning belongs to the model that wrote it.
          items.splice(0, items.length, ...items.filter((item) => item.type !== 'reasoning'));
        }
        choice = next;
        turns += 1;
        const turnStarted = performance.now();
        const response = await this.client.responses.create({
          model: choice.model,
          instructions: INSTRUCTIONS,
          tools: TOOLS,
          input: [...history, { role: 'user', content: input }, ...items] as ResponseInputItem[],
          reasoning: { effort: choice.effort },
          store: false,
          include: ['reasoning.encrypted_content'],
          prompt_cache_key: this.cacheKey,
        }, { signal: abort.signal });
        const ms = Math.round(performance.now() - turnStarted);
        modelMs += ms;

        const tokens = tokensOf(response.usage);
        for (const key of Object.keys(total) as Array<keyof Tokens>) total[key] += tokens[key];
        const turnCost = costOf(choice.model, tokens);
        if (turnCost == null) cost.priced = false;
        else cost.usd += turnCost;
        const calls = response.output.filter((item) => item.type === 'function_call');
        this.trace.write('turn', {
          turn: turns, model: choice.model, effort: choice.effort, ms, tokens,
          tools: calls.map((call) => call.name),
          chars: { prefix: PREFIX_CHARS, earlier: earlierChars, current: input.length + JSON.stringify(items).length },
          cache: response.prompt_cache_diagnostics,
        });
        items.push(...(response.output as unknown as Item[]));
        if (!calls.length) return done(true, response.output_text.trim() || 'Done.');

        for (const call of calls) {
          let args: Record<string, unknown>;
          try {
            args = JSON.parse(call.arguments || '{}') as Record<string, unknown>;
          } catch {
            items.push({ type: 'function_call_output', call_id: call.call_id, output: 'Error: arguments were not valid JSON' });
            continue;
          }
          const readOnly = call.name === 'run_ifcopenshell' && args.commit === false;
          this.listeners.send({ type: 'status', text: readOnly ? 'Inspecting the model…' : TOOL_STATUS[call.name] ?? 'Working…' });
          const toolStarted = performance.now();
          const outcome = await this.runner.run(call.name, args);
          const ms = Math.round(performance.now() - toolStarted);
          toolMs += ms;
          const output = toolOutput(call.name, outcome);
          this.trace.write('tool', {
            tool: call.name, args, ms, ok: !outcome.error, error: outcome.error,
            result_bytes: output.length, ...outcome.trace,
          });
          items.push({ type: 'function_call_output', call_id: call.call_id, output });
          if (call.name === 'run_ifcopenshell' && args.commit !== false && outcome.error) failedScripts += 1;
        }
      }
      return done(false, `Stopped after ${MAX_TURNS} steps without finishing`);
    } catch (error) {
      console.error('agent request failed', error);
      const reason = abort.signal.aborted ? 'took too long' : error instanceof Error ? error.message : String(error);
      return done(false, `Could not finish: ${reason}`);
    }
  }
}
