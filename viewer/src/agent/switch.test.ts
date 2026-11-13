import { describe, expect, it } from 'vitest';
import type { AgentMessage } from './backend';
import { AgentSwitch } from './switch';
import type { ClaudeCliBackend } from './backend';
import type { OpenAIBackend } from './openai-backend';

function fake(name: 'openai' | 'claude', ready: boolean) {
  const backend = {
    name, ready, onReadyChange: () => {},
    asked: [] as string[],
    probe: async () => backend.ready,
    onMessage: () => () => {},
    ask: async (text: string): Promise<AgentMessage> => {
      backend.asked.push(text);
      return { type: 'reply', text: `${name}: ${text}` };
    },
  };
  return backend;
}

const make = (openaiReady: boolean, claudeReady: boolean) => {
  const openai = fake('openai', openaiReady);
  const claude = fake('claude', claudeReady);
  return { openai, claude, agents: new AgentSwitch(openai as unknown as OpenAIBackend, claude as unknown as ClaudeCliBackend) };
};

describe('AgentSwitch', () => {
  it('uses OpenAI by default, and Claude when it is the only one available', () => {
    expect(make(true, true).agents.name).toBe('openai');
    expect(make(false, true).agents.name).toBe('claude');
  });

  it('switches only to an available agent', () => {
    const { agents } = make(true, false);
    agents.choose('claude');
    expect(agents.name).toBe('openai');
  });

  it('sends requests to the active agent and reports the row', async () => {
    const { agents, claude } = make(true, true);
    agents.choose('claude');
    const rows: unknown[] = [];
    agents.onChange((row) => rows.push(row));
    await agents.ask('hello');
    expect(claude.asked).toEqual(['hello']);
    expect(rows).toContainEqual({ active: 'claude', available: { openai: true, claude: true }, busy: true });
    expect(agents.row.busy).toBe(false);
  });

  it('does not switch mid-request', async () => {
    const { agents } = make(true, true);
    const pending = agents.ask('slow');
    agents.choose('claude');
    await pending;
    expect(agents.name).toBe('openai');
  });
});
