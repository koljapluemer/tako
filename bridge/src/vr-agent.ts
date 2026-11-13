// Lets a headset talk to Claude: requests come in over a WebSocket, Claude edits through its own tako bridge.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocketServer, type WebSocket } from 'ws';
import { createTrace } from './trace.js';

const AGENT_PORT = 47832;
/** The viewer also connects here, so this agent doesn't collide with a desktop Claude session on 47831. */
const BRIDGE_PORT = 47833;
/** Sent once a reset has given Claude a fresh context. */
const RESET_DONE = 'Agent restarted';
const ROOT = join(import.meta.dirname, '../..');

type Spec = { vr_prompt: string; tool_status: Record<string, string> };
/** Shared with the in-page OpenAI agent, so both backends get the same prompt. */
const spec = JSON.parse(readFileSync(join(ROOT, 'viewer/src/agent/agent-spec.json'), 'utf8')) as Spec;
const TOOL_STATUS = spec.tool_status;
/** USD per million tokens (input, cache write, cache read, output), for the trace's estimate. */
const PRICE = { input: 4, write: 5, read: 0.2, output: 20 };

type Outgoing = { type: 'status' | 'reply' | 'error'; text: string };
type Speech = { record_ms: number; transcribe_ms: number };

const trace = createTrace('vr-agent');
let client: WebSocket | null = null;
let busy = false;
const send = (message: Outgoing) => {
  console.log(`[${message.type}] ${message.text}`);
  if (client?.readyState === 1) client.send(JSON.stringify(message));
};

// --- Claude --------------------------------------------------------------------
let claude: ChildProcessWithoutNullStreams | null = null;

function startClaude() {
  const mcpConfig = JSON.stringify({
    mcpServers: { 'tako-ifc': { command: 'node', args: [join(ROOT, 'bridge/dist/index.js')], env: { TAKO_BRIDGE_PORT: String(BRIDGE_PORT), TAKO_TRACE_FILE: trace.file } } },
  });
  const started = spawn('claude', [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    // Nobody can answer a permission prompt from inside the headset, so Claude gets the tako tools and nothing else.
    '--tools', '', '--allowedTools', 'mcp__tako-ifc__*',
    // The focus is the desktop selection; in the headset it would be stale.
    '--disallowedTools', 'mcp__tako-ifc__get_focus',
    '--append-system-prompt', spec.vr_prompt,
  ], { cwd: ROOT });
  started.stderr.on('data', (data) => process.stderr.write(data));
  createInterface({ input: started.stdout }).on('line', handleClaudeLine);
  started.on('exit', (code) => {
    trace.write('exit', { code });
    if (claude === started) claude = null;
    if (busy) send({ type: 'error', text: `Claude stopped (exit ${code})` });
    busy = false;
  });
  claude = started;
}

type Usage = { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };

/** The same token fields as the in-page agent's trace: input counts cached and written tokens too. */
const tokensOf = (usage: Usage = {}) => {
  const written = usage.cache_creation_input_tokens ?? 0;
  const cached = usage.cache_read_input_tokens ?? 0;
  return { input: (usage.input_tokens ?? 0) + written + cached, cached, written, output: usage.output_tokens ?? 0 };
};
const costOf = (tokens: ReturnType<typeof tokensOf>) => ((tokens.input - tokens.cached - tokens.written) * PRICE.input
  + tokens.written * PRICE.write + tokens.cached * PRICE.read + tokens.output * PRICE.output) / 1e6;

/** Claude streams one assistant event per content block, all sharing the message id and usage; trace each message once. */
let lastMessageId: string | undefined;
let turn = 0;
let turnStarted = performance.now();
function traceTurn(message: { id?: string; model?: string; usage?: Usage; content?: Array<{ type: string; name?: string }> }) {
  const tools = (message.content ?? []).filter((block) => block.type === 'tool_use').map((block) => (block.name ?? '').replace('mcp__tako-ifc__', ''));
  if (message.id === lastMessageId) {
    if (tools.length) trace.write('turn_tools', { turn, tools });
    return;
  }
  lastMessageId = message.id;
  turn += 1;
  const now = performance.now();
  // Claude CLI reports no per-call timing; gap_ms is the time since the previous message, tool calls included.
  trace.write('turn', { turn, model: message.model, gap_ms: Math.round(now - turnStarted), tokens: tokensOf(message.usage), tools });
  turnStarted = now;
}

function handleClaudeLine(line: string) {
  let event: {
    type?: string; subtype?: string; result?: string; duration_ms?: number; duration_api_ms?: number; num_turns?: number;
    usage?: Usage; total_cost_usd?: number;
    message?: { id?: string; model?: string; usage?: Usage; content?: Array<{ type: string; name?: string; input?: { commit?: boolean } }> };
  };
  try { event = JSON.parse(line); } catch { return; }
  trace.write('claude', { data: event });
  if (event.type === 'assistant') {
    traceTurn(event.message ?? {});
    for (const block of event.message?.content ?? []) {
      if (block.type !== 'tool_use') continue;
      const name = (block.name ?? '').replace('mcp__tako-ifc__', '');
      const readOnly = name === 'run_ifcopenshell' && block.input?.commit === false;
      send({ type: 'status', text: readOnly ? 'Inspecting the model…' : TOOL_STATUS[name] ?? 'Working…' });
    }
  } else if (event.type === 'result') {
    busy = false;
    const tokens = tokensOf(event.usage);
    trace.write('result', {
      ok: event.subtype === 'success', turns: event.num_turns, ms: event.duration_ms, model_ms: event.duration_api_ms,
      tokens, cost_usd: costOf(tokens), reply: event.result,
    });
    if (event.subtype === 'success') send({ type: 'reply', text: event.result?.trim() || 'Done.' });
    else send({ type: 'error', text: `Claude could not finish (${event.subtype})` });
  }
}

function prompt(text: string, speech?: Speech, context?: string) {
  if (!claude) startClaude();
  busy = true;
  trace.write('request', { text, context, ...speech, backend: 'claude' });
  turn = 0;
  turnStarted = performance.now();
  send({ type: 'status', text: `Heard: ${text}` });
  claude!.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: context ? `${context}\n\nRequest: ${text}` : text } })}\n`);
}

/** Gives the next request a fresh context. The old bridge must exit first, or the new one can't take its port. */
function reset() {
  trace.write('reset', {});
  const restart = () => {
    startClaude();
    send({ type: 'status', text: RESET_DONE });
  };
  if (claude) {
    claude.once('exit', restart);
    claude.kill();
  } else {
    restart();
  }
}

// --- headset connection ------------------------------------------------------------
const server = new WebSocketServer({ host: '127.0.0.1', port: AGENT_PORT });
server.on('connection', (socket, request) => {
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.origin ?? '')) {
    socket.close(1008, 'tako accepts only a local browser');
    return;
  }
  client = socket;
  console.log('viewer connected');
  socket.on('message', (data) => {
    if (busy) return send({ type: 'error', text: 'Still working on the last request' });
    const message = JSON.parse(String(data)) as { text: string; speech?: Speech; context?: string } | { reset: true };
    if ('reset' in message) reset();
    else prompt(message.text, message.speech, message.context);
  });
});

startClaude();
console.log(`tako VR agent listening on ws://127.0.0.1:${AGENT_PORT}`);

const stop = () => {
  claude?.kill();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
