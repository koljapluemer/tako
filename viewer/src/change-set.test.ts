import { describe, expect, it } from 'vitest';
import { idsMarked, marksFor, type EditDiff } from './change-set';

const diff = (part: Partial<EditDiff>): EditDiff => ({ added: [], modified: [], removed: [], ...part });

describe('marksFor', () => {
  it('shows nothing on the original', () => {
    expect(marksFor([diff({ added: [1] })], 0).size).toBe(0);
  });

  it('marks the last edit for previous and the whole run for root', () => {
    const diffs = [diff({ added: [1] }), diff({ modified: [2], removed: [3] })];
    const marks = marksFor(diffs, 2);
    expect(marks.get(1)).toEqual({ previous: null, root: 'added' });
    expect(marks.get(2)).toEqual({ previous: 'modified', root: 'modified' });
    expect(marks.get(3)).toEqual({ previous: 'removed', root: 'removed' });
  });

  it('keeps an added element added when a later edit changes it', () => {
    const marks = marksFor([diff({ added: [1] }), diff({ modified: [1] })], 2);
    expect(marks.get(1)).toEqual({ previous: 'modified', root: 'added' });
  });

  it('drops an element added and removed again from root, but shows the removal for previous', () => {
    const marks = marksFor([diff({ added: [1] }), diff({ removed: [1] })], 2);
    expect(marks.get(1)).toEqual({ previous: 'removed', root: null });
  });

  it('turns modified then removed into removed', () => {
    expect(marksFor([diff({ modified: [1] }), diff({ removed: [1] })], 2).get(1)?.root).toBe('removed');
  });

  it('takes a reused id as modified', () => {
    expect(marksFor([diff({ removed: [1] }), diff({ added: [1] })], 2).get(1)?.root).toBe('modified');
  });

  it('ignores edits after the cursor and entries without a diff', () => {
    const marks = marksFor([undefined, diff({ added: [1] }), diff({ added: [2] })], 2);
    expect([...marks.keys()]).toEqual([1]);
  });

  it('lists ids by mode and kind', () => {
    const marks = marksFor([diff({ added: [1] }), diff({ removed: [2] })], 2);
    expect(idsMarked(marks, 'root', 'added')).toEqual([1]);
    expect(idsMarked(marks, 'previous', 'added')).toEqual([]);
    expect(idsMarked(marks, 'previous', 'removed')).toEqual([2]);
  });
});
