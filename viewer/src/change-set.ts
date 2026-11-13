/** What an edit, or a run of edits, did to one element. */
export type ChangeKind = 'added' | 'modified' | 'removed';
/** `previous`: the revision on screen against the one before it. `root`: against the original. */
export type ChangeMode = 'previous' | 'root';
export type EditDiff = { added: number[]; modified: number[]; removed: number[] };
export type ChangeMark = { previous: ChangeKind | null; root: ChangeKind | null };

/** One step's effect on an element, folded onto what earlier steps did to it. */
function fold(before: ChangeKind | undefined, step: ChangeKind): ChangeKind | undefined {
  if (step === 'added') return before === 'removed' ? 'modified' : 'added';
  if (step === 'modified') return before === 'added' ? 'added' : 'modified';
  return before === 'added' ? undefined : 'removed';
}

/**
 * Marks for the revision at `cursor`, from the diffs of the edits that led to it (entries without one count as no change).
 * An id that comes back after being removed is taken as modified: it can only mean a reused STEP id.
 */
export function marksFor(diffs: ReadonlyArray<EditDiff | undefined>, cursor: number): Map<number, ChangeMark> {
  const root = new Map<number, ChangeKind>();
  for (const diff of diffs.slice(0, cursor)) {
    if (!diff) continue;
    for (const kind of ['added', 'modified', 'removed'] as const) {
      for (const id of diff[kind]) {
        const next = fold(root.get(id), kind);
        if (next) root.set(id, next);
        else root.delete(id);
      }
    }
  }
  const marks = new Map<number, ChangeMark>([...root].map(([id, kind]) => [id, { previous: null, root: kind }]));
  const last = cursor > 0 ? diffs[cursor - 1] : undefined;
  for (const kind of ['added', 'modified', 'removed'] as const) {
    for (const id of last?.[kind] ?? []) {
      const mark = marks.get(id) ?? { previous: null, root: null };
      mark.previous = kind;
      marks.set(id, mark);
    }
  }
  return marks;
}

/** The ids that `mode` shows as `kind`. */
export function idsMarked(marks: Map<number, ChangeMark>, mode: ChangeMode, kind: ChangeKind): number[] {
  return [...marks].filter(([, mark]) => mark[mode] === kind).map(([id]) => id);
}
