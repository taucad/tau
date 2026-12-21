import { useSyncExternalStore } from 'react';
import type { Mesh, Object3D } from 'three';

/** Surface meshes currently emphasised in one root scene, grouped by state. */
export type ModelEmphasisSet = Readonly<{
  hover: readonly Mesh[];
  selected: readonly Mesh[];
}>;

export const emptyModelEmphasisSet: ModelEmphasisSet = { hover: [], selected: [] };

type Listener = () => void;

/** Who publishes a set: the model's own surfaces by default, or an overlay that adds its own (a board's copper). */
export type ModelEmphasisOwner = string;
const modelOwner: ModelEmphasisOwner = 'model';

const contributions = new WeakMap<Object3D, Map<ModelEmphasisOwner, ModelEmphasisSet>>();
const sets = new WeakMap<Object3D, ModelEmphasisSet>();
const listeners = new WeakMap<Object3D, Set<Listener>>();

const sameMeshes = (left: readonly Mesh[], right: readonly Mesh[]): boolean =>
  left.length === right.length && left.every((mesh, index) => mesh === right[index]);

const isEmpty = (set: ModelEmphasisSet): boolean => set.hover.length === 0 && set.selected.length === 0;

/**
 * The owners' sets as one.
 *
 * @param owned - Each owner's set.
 * @returns Their union; a lone owner's set as it was published, so its identity holds.
 */
const mergeContributions = (owned: ReadonlyMap<ModelEmphasisOwner, ModelEmphasisSet>): ModelEmphasisSet => {
  const present = [...owned.values()].filter((set) => !isEmpty(set));
  if (present.length === 0) {
    return emptyModelEmphasisSet;
  }
  if (present.length === 1) {
    return present[0]!;
  }
  return {
    hover: present.flatMap((set) => set.hover),
    selected: present.flatMap((set) => set.selected),
  };
};

/**
 * Publish the emphasised surface meshes of a root scene. Written once per visual-state
 * application by the model owner; read by the silhouette/wash overlay without traversing the
 * scene per frame. Equal sets are dropped so subscribers never rebuild proxies needlessly.
 *
 * Each owner publishes its own share and the overlay draws their union, so an overlay that emphasises something the
 * model's meshes do not hold (a board's pad, trace or pour) gets the same outline as a part, without either owner
 * clearing the other's.
 *
 * @param root - The root scene.
 * @param next - The owner's emphasised meshes.
 * @param owner - Who publishes them; the model's own surfaces when omitted.
 */
export function setModelEmphasisSet(
  root: Object3D,
  next: ModelEmphasisSet,
  owner: ModelEmphasisOwner = modelOwner,
): void {
  const owned = contributions.get(root) ?? new Map<ModelEmphasisOwner, ModelEmphasisSet>();
  const current = owned.get(owner) ?? emptyModelEmphasisSet;
  if (sameMeshes(current.hover, next.hover) && sameMeshes(current.selected, next.selected)) {
    return;
  }
  if (isEmpty(next)) {
    owned.delete(owner);
  } else {
    owned.set(owner, next);
  }
  contributions.set(root, owned);
  sets.set(root, mergeContributions(owned));
  for (const listener of listeners.get(root) ?? []) {
    listener();
  }
}

export function getModelEmphasisSet(root: Object3D): ModelEmphasisSet {
  return sets.get(root) ?? emptyModelEmphasisSet;
}

function subscribeModelEmphasis(root: Object3D, listener: Listener): () => void {
  const bucket = listeners.get(root) ?? new Set<Listener>();
  bucket.add(listener);
  listeners.set(root, bucket);
  return () => {
    bucket.delete(listener);
  };
}

/** React binding for the overlay owner: re-renders only when the emphasised mesh set changes. */
export function useModelEmphasisSet(root: Object3D): ModelEmphasisSet {
  return useSyncExternalStore(
    (listener) => subscribeModelEmphasis(root, listener),
    () => getModelEmphasisSet(root),
    () => emptyModelEmphasisSet,
  );
}
