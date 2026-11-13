import * as THREE from 'three';
import type { ChangeKind, ChangeMark, ChangeMode } from './change-set';
import type { LoadedModel } from './model';

/** Which comparison is painted, or none. */
export type HighlightMode = ChangeMode | 'off';

const solid = (color: number, emissive: number) =>
  new THREE.MeshLambertMaterial({ color, emissive, side: THREE.DoubleSide });

// Shared by every highlighted mesh, and never disposed with a model.
export const addedMaterial = solid(0x22c55e, 0x0b4d22);
export const modifiedMaterial = solid(0xfacc15, 0x5c4a00);
const ghost = (opacity: number, depthTest: boolean) => new THREE.MeshLambertMaterial({
  color: 0xef4444, emissive: 0x5a0f0f, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false, depthTest,
});
/**
 * Removed elements are drawn twice, writing no depth: faint through whatever covers them, stronger where nothing does.
 * A removed window or door sits inside its wall, and the wall closes over it, so a depth-tested ghost alone never shows.
 */
export const removedMaterial = ghost(0.35, true);
export const removedHiddenMaterial = ghost(0.12, false);
export const isChangeMaterial = (material: THREE.Material) =>
  material === addedMaterial || material === modifiedMaterial || material === removedMaterial || material === removedHiddenMaterial;

const materialFor = (kind: ChangeKind | null | undefined) =>
  kind === 'added' ? addedMaterial : kind === 'modified' ? modifiedMaterial : null;

/** How `mesh` is marked in `mode`: batches carry their mark, individual meshes (doors) are looked up by id. */
function kindOf(mesh: THREE.Mesh, marks: Map<number, ChangeMark>, mode: ChangeMode): ChangeKind | null {
  const batch = mesh.userData.change as ChangeMark | undefined;
  if (batch) return batch[mode];
  const id = mesh.userData.expressID as number | undefined;
  return id == null ? null : (marks.get(id)?.[mode] ?? null);
}

/**
 * What the revision on screen added (green), modified (yellow) and removed (red ghosts), against the revision
 * before it or against the original. Switching mode or turning it off keeps the marks, so it can come back.
 */
export class ChangeHighlight {
  /** Holds the ghosts on show; add it to the scene once. */
  readonly ghosts = new THREE.Group();
  private model: LoadedModel | null = null;
  private hits: THREE.Mesh[] = [];
  private mode: HighlightMode = 'previous';

  show(model: LoadedModel) {
    this.clear();
    this.model = model;
    this.apply();
  }

  /** What the latest edit added, modified and removed, whatever the mode; null when none of it has geometry. */
  latestBounds(): THREE.Box3 | null {
    if (!this.model) return null;
    const { group, changes } = this.model;
    const box = new THREE.Box3();
    group.updateMatrixWorld(true);
    group.traverse((o) => {
      if (o instanceof THREE.Mesh && materialFor(kindOf(o, changes.marks, 'previous'))) box.expandByObject(o);
    });
    for (const { mode, mesh } of changes.ghosts) if (mode === 'previous') box.expandByObject(mesh);
    return box.isEmpty() ? null : box;
  }

  setMode(mode: HighlightMode) {
    if (mode === this.mode) return;
    this.restore();
    this.mode = mode;
    this.apply();
  }

  clear() {
    this.restore();
    this.model = null;
  }

  /** Call every frame. `current` is the model on screen; a highlight on any other is dropped. */
  update(current: LoadedModel | null) {
    if (this.model && this.model !== current) this.clear();
  }

  private apply() {
    const model = this.model;
    const mode = this.mode;
    if (!model || mode === 'off') return;
    model.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const material = materialFor(kindOf(o, model.changes.marks, mode));
      if (!material) return;
      o.userData.baseMaterial = o.material;
      o.material = material;
      this.hits.push(o);
    });
    for (const ghost of model.changes.ghosts) if (ghost.mode === mode) this.ghosts.add(ghost.mesh);
  }

  private restore() {
    for (const mesh of this.hits) {
      mesh.material = mesh.userData.baseMaterial;
      delete mesh.userData.baseMaterial;
    }
    this.hits = [];
    this.ghosts.clear();
  }
}
