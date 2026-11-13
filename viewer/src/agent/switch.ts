// Sends requests to the agent chosen on the wrist panel. A choice that isn't available is skipped for one that is,
// and the panel always shows which agent is really answering.
import type { AgentName, AgentRow } from '../xr/controller-panel';
import { Listeners, type AgentBackend, type AgentMessage, type ClaudeCliBackend, type Speech } from './backend';
import type { OpenAIBackend } from './openai-backend';

const STORAGE_KEY = 'tako.agent';

function remembered(): AgentName {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'claude' ? 'claude' : 'openai';
  } catch {
    return 'openai';
  }
}

export class AgentSwitch implements AgentBackend {
  private listeners = new Listeners();
  private changeListeners = new Set<(row: AgentRow) => void>();
  private chosen = remembered();
  private busy = false;
  private backends: Record<AgentName, AgentBackend>;

  constructor(openai: OpenAIBackend, claude: ClaudeCliBackend) {
    this.backends = { openai, claude };
    for (const backend of [openai, claude]) backend.onMessage((message) => this.listeners.send(message));
    claude.onReadyChange = () => this.changed();
    void openai.probe().then(() => this.changed());
  }

  /** The chosen agent, or the other one when only that is available. */
  get name(): AgentName {
    const other: AgentName = this.chosen === 'openai' ? 'claude' : 'openai';
    return !this.backends[this.chosen].ready && this.backends[other].ready ? other : this.chosen;
  }

  get ready() {
    return this.backends[this.name].ready;
  }

  get row(): AgentRow {
    return { active: this.name, available: { openai: this.backends.openai.ready, claude: this.backends.claude.ready }, busy: this.busy };
  }

  choose(name: AgentName) {
    if (this.busy || !this.backends[name].ready) return;
    this.chosen = name;
    try {
      localStorage.setItem(STORAGE_KEY, name);
    } catch {
      // Only a convenience: the choice just isn't remembered.
    }
    this.changed();
  }

  async ask(text: string, extra?: { context?: string; speech?: Speech }): Promise<AgentMessage> {
    const backend = this.backends[this.name];
    this.busy = true;
    this.changed();
    try {
      return await backend.ask(text, extra);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  onMessage(listener: (message: AgentMessage) => void) {
    return this.listeners.add(listener);
  }

  onChange(listener: (row: AgentRow) => void) {
    this.changeListeners.add(listener);
    listener(this.row);
  }

  private changed() {
    const row = this.row;
    this.changeListeners.forEach((listener) => listener(row));
  }
}
