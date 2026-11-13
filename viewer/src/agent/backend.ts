// What runs the agent: the in-page OpenAI loop, or Claude CLI behind `just vr-agent`. Chosen on the wrist panel (switch.ts).

export type AgentMessage = { type: 'status' | 'reply' | 'error'; text: string };
export type Speech = { record_ms: number; transcribe_ms: number };

export interface AgentBackend {
  readonly name: 'openai' | 'claude';
  /** Whether a request can be sent now: OpenAI needs the server's key proxy, Claude its local process. */
  readonly ready: boolean;
  /** Resolves once the request has finished, with the reply or error also sent to listeners. */
  ask(text: string, extra?: { context?: string; speech?: Speech }): Promise<AgentMessage>;
  onMessage(listener: (message: AgentMessage) => void): () => void;
}

export class Listeners {
  private listeners = new Set<(message: AgentMessage) => void>();
  add(listener: (message: AgentMessage) => void) {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  send(message: AgentMessage) {
    this.listeners.forEach((listener) => listener(message));
  }
}

/** Claude CLI runs the loop on the PC (`just vr-agent`, port 47832) and reaches this tab through its MCP bridge. */
export class ClaudeCliBackend implements AgentBackend {
  readonly name = 'claude';
  private socket: WebSocket | null = null;
  private listeners = new Listeners();
  private waiting: ((message: AgentMessage) => void) | null = null;
  /** Called when the local process connects or goes away. */
  onReadyChange: () => void = () => {};

  constructor(private url = 'ws://127.0.0.1:47832') {
    this.connect();
  }

  get ready() {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private connect() {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.addEventListener('open', () => this.onReadyChange());
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as AgentMessage;
      this.listeners.send(message);
      this.waiting?.(message);
    });
    socket.addEventListener('close', () => {
      this.onReadyChange();
      window.setTimeout(() => this.connect(), 2000);
    });
    socket.addEventListener('error', () => socket.close());
  }

  private next(done: (message: AgentMessage) => boolean): Promise<AgentMessage> {
    return new Promise((resolve) => {
      this.waiting = (message) => {
        if (!done(message)) return;
        this.waiting = null;
        resolve(message);
      };
    });
  }

  ask(text: string, extra: { context?: string; speech?: Speech } = {}) {
    if (!this.ready) {
      const message: AgentMessage = { type: 'error', text: 'The Claude agent is not running on the PC (just vr-agent)' };
      this.listeners.send(message);
      return Promise.resolve(message);
    }
    const finished = this.next((message) => message.type !== 'status');
    this.socket!.send(JSON.stringify({ text, ...extra }));
    return finished;
  }

  onMessage(listener: (message: AgentMessage) => void) {
    return this.listeners.add(listener);
  }
}
