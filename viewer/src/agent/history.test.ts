import { describe, expect, it } from 'vitest';
import { digest, historyInput, type Exchange } from './history';

const edit = (text: string, code = 'x = 1'): Exchange => ({
  text,
  input: `[state block]\n\nRequest: ${text}`,
  ok: true,
  reply: `Did ${text}.`,
  items: [
    { type: 'reasoning', id: 'rs_1', encrypted_content: 'secret' },
    { type: 'function_call', call_id: 'c1', name: 'run_ifcopenshell', arguments: JSON.stringify({ code, summary: 's', params: { width: 0.9 } }) },
    { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ ok: true, commandId: 'e7', summary: 'added door', changed: [12, 13], warnings: [] }) },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Did ${text}.` }] },
  ],
});

describe('digest', () => {
  it('keeps intent, parameters and outcome, not state blocks or long code', () => {
    const text = digest(edit('add a door', 'y'.repeat(500)));
    expect(text).toContain('Earlier request: add a door');
    expect(text).not.toContain('[state block]');
    expect(text).toContain('"width":0.9');
    expect(text).toContain('edit e7');
    expect(text).toContain('changed #12, #13');
    expect(text).not.toContain('y'.repeat(201));
  });

  it('records errors', () => {
    const failed = edit('break it');
    failed.items[2] = { type: 'function_call_output', call_id: 'c1', output: 'Error: the script failed' };
    expect(digest(failed)).toContain('→ Error: the script failed');
  });
});

describe('historyInput', () => {
  it('is empty for a new conversation', () => {
    expect(historyInput([])).toEqual([]);
  });

  it('digests older exchanges, keeps the latest whole, and drops reasoning', () => {
    const items = historyInput([edit('first'), edit('second')]);
    expect(items[0]).toMatchObject({ role: 'user' });
    expect(String(items[0]!.content)).toContain('Earlier request: first');
    expect(items[1]).toEqual({ role: 'user', content: '[state block]\n\nRequest: second' });
    expect(items.some((item) => item.type === 'reasoning')).toBe(false);
    expect(items.filter((item) => item.type === 'function_call')).toHaveLength(1);
  });

  it('adds the reply when the latest exchange has no message item', () => {
    const failed: Exchange = { text: 'q', input: 'q', ok: false, reply: 'Could not finish: timeout', items: [] };
    expect(historyInput([failed]).at(-1)).toEqual({ role: 'assistant', content: 'Could not finish: timeout' });
  });
});
