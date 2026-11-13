import { describe, expect, it } from 'vitest';
import { chooseModel, PRICES } from './model-policy';

describe('chooseModel', () => {
  const start = chooseModel(null);

  it('starts every request on the balanced model, and every model it picks is priced', () => {
    expect(start).toMatchObject({ model: 'gpt-6.1-sol', effort: 'medium' });
    expect(PRICES[start.model]).toBeDefined();
  });

  it('stays put while the request goes well', () => {
    expect(chooseModel({ turns: 5, failedScripts: 1, current: start })).toBe(start);
  });

  it('escalates on repeated failed scripts or many turns, and stays escalated', () => {
    const failed = chooseModel({ turns: 3, failedScripts: 2, current: start });
    expect(failed.model).toBe('gpt-6-astra');
    expect(PRICES[failed.model]).toBeDefined();
    expect(chooseModel({ turns: 12, failedScripts: 0, current: start }).model).toBe('gpt-6-astra');
    expect(chooseModel({ turns: 13, failedScripts: 0, current: failed })).toBe(failed);
  });
});
