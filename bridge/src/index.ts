import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { createTrace } from './trace.js';

type ToolOutcome = { result?: unknown; error?: string; trace?: Record<string, unknown> };
type BrowserReply = ToolOutcome & { type: 'result'; id: string };
type BrowserModelEvent = { type: 'model'; event: Record<string, unknown> };
type Pending = { settle: (outcome: ToolOutcome) => void; timer: NodeJS.Timeout };

let browser: WebSocket | null = null;
const pending = new Map<string, Pending>();
const trace = createTrace('bridge');

const port = Number(process.env.TAKO_BRIDGE_PORT ?? 47831);
const webSocketServer = new WebSocketServer({ host: '127.0.0.1', port });
webSocketServer.on('connection', (socket, request) => {
  const origin = request.headers.origin ?? '';
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    socket.close(1008, 'tako accepts only a local browser');
    return;
  }
  if (browser?.readyState === 1) {
    socket.close(1013, 'another tako tab is already paired');
    return;
  }
  browser = socket;
  socket.on('message', (data) => {
    let reply: BrowserReply | BrowserModelEvent;
    try { reply = JSON.parse(String(data)) as BrowserReply | BrowserModelEvent; } catch { return; }
    if (reply.type === 'model') {
      trace.write('model', reply.event);
      return;
    }
    if (reply.type !== 'result') return;
    const call = pending.get(reply.id);
    if (!call) return;
    clearTimeout(call.timer);
    pending.delete(reply.id);
    call.settle(reply);
  });
  socket.on('close', () => {
    if (browser === socket) browser = null;
    for (const [id, call] of pending) {
      clearTimeout(call.timer);
      call.settle({ error: 'the tako browser tab disconnected' });
      pending.delete(id);
    }
  });
});

function callBrowser(name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
  if (!browser || browser.readyState !== browser.OPEN) {
    return Promise.resolve({ error: 'No tako browser tab is connected. Open http://localhost:5173 and import or open an IFC project.' });
  }
  const id = randomUUID();
  return new Promise((settle) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      settle({ error: `browser tool ${name} timed out` });
    }, 300_000);
    pending.set(id, { settle, timer });
    browser!.send(JSON.stringify({ type: 'tool', id, name, args }));
  });
}

async function callTraced(name: string, args: Record<string, unknown>): Promise<unknown> {
  const started = performance.now();
  const { result, error, trace: browserTrace } = await callBrowser(name, args);
  trace.write('tool', {
    tool: name, args, ms: Math.round(performance.now() - started), ok: !error, error,
    result_bytes: JSON.stringify(result)?.length ?? 0, ...browserTrace,
  });
  if (error) throw new Error(error);
  return result;
}

type Spec = { instructions: string; tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }> };
/** The browser's in-page agent uses the same definitions, so both see identical tools. */
const spec = JSON.parse(readFileSync(join(import.meta.dirname, '../../viewer/src/agent/agent-spec.json'), 'utf8')) as Spec;
const toolNames = new Set(spec.tools.map((tool) => tool.name));

const server = new Server({ name: 'tako-ifc', version: '0.3.0' }, { capabilities: { tools: {} }, instructions: spec.instructions });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: spec.tools.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters as { type: 'object' } })),
}));
// The browser fills defaults and checks required arguments, for this bridge and the in-page agent alike.
server.setRequestHandler(CallToolRequestSchema, async ({ params }): Promise<CallToolResult> => {
  if (!toolNames.has(params.name)) return { content: [{ type: 'text', text: `unknown tool ${params.name}` }], isError: true };
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await callTraced(params.name, params.arguments ?? {})) }] };
  } catch (error) {
    return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`tako MCP bridge ready on ws://127.0.0.1:${port}`);
