// Pairs this tab with a local MCP bridge (Claude Code on 47831, the VR agent's Claude on 47833), which forwards tool calls here.
import type { ToolRunner, ToolTrace } from './agent/tool-runner';
import type { DocumentSummary, ModelEvent } from './worker-protocol';

type ToolRequest = { type: 'tool'; id: string; name: string; args: Record<string, unknown> };
type ToolReply = { type: 'result'; id: string; result?: unknown; error?: string; trace: ToolTrace };

/** How many past opens a newly connected bridge gets: enough to show what led up to a failure. */
const MODEL_EVENT_REPLAY = 20;

export function connectAgent(options: {
  port: number;
  runner: ToolRunner;
  document: () => DocumentSummary | null;
  modelEvents: readonly ModelEvent[];
  onModelEvent: (listener: (event: ModelEvent) => void) => () => void;
  status: (message: string) => void;
  /** Called on each connection, to get scripted edits ready before the first one. */
  warm: () => Promise<void>;
}): { disconnect: () => void } {
  let stopped = false;
  let socket: WebSocket | null = null;
  let retry: number | null = null;

  const reply = (message: ToolReply) => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));
  const sendModelEvent = (event: ModelEvent) => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: 'model', event }));
  const stopModelEvents = options.onModelEvent(sendModelEvent);

  const handle = async (request: ToolRequest) => {
    reply({ type: 'result', id: request.id, ...await options.runner.run(request.name, request.args) });
  };

  const open = () => {
    if (stopped) return;
    // A failed first load leaves no document, and is exactly what the trace needs to hear about.
    if (!options.document() && options.modelEvents.every((event) => event.ok)) {
      retry = window.setTimeout(open, 500);
      return;
    }
    socket = new WebSocket(`ws://127.0.0.1:${options.port}`);
    socket.addEventListener('open', () => {
      if (options.document()) options.status('Claude bridge connected');
      options.modelEvents.slice(-MODEL_EVENT_REPLAY).forEach(sendModelEvent);
      options.warm().catch((error) => console.warn('warming scripted edits failed', error));
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as ToolRequest;
      if (message.type === 'tool') void handle(message);
    });
    socket.addEventListener('close', () => {
      if (!stopped) retry = window.setTimeout(open, 1500);
    });
    socket.addEventListener('error', () => socket?.close());
  };
  open();
  return {
    disconnect: () => {
      stopped = true;
      stopModelEvents();
      if (retry != null) clearTimeout(retry);
      socket?.close();
    },
  };
}
