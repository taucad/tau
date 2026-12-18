/* oxlint-disable no-bitwise -- Node word 7 packs a leaf's count and first reference. */
/**
 * Face and instance hierarchies, built on demand from derived boxes (face-table-v1.md § 5.10, G2 ruling 16, O4).
 * Version 1 ships neither; the layout here is the draft's candidate (S2's skip-linked nodes) and is not wire-visible.
 */

import { instanceFlag, recordWords } from '#constants.js';
import type { Box3 } from '#header.js';
import type { Transform } from '#input.js';
import type { FaceTable } from '#table.js';
import { transformBox } from '#writer.js';
import { bitsOfFloat } from '#words.js';

/**
 * A skip-linked bounding-volume hierarchy. Node `n` is 8 words at `8n`: `min x, y, z` (f32), `skip` (u32, the
 * depth-first index after the subtree), `max x, y, z` (f32), and `(count << 24) | first` (u32; a leaf when `count > 0`,
 * `first` indexing `refs`). Walk: test node `i`; on a miss or after a leaf go to `skip`, else to `i + 1`.
 *
 * @public
 */
export type Hierarchy = Readonly<{
  /** 8 words a node; read float words through a `Float32Array` over the same buffer. */
  nodes: Uint32Array<ArrayBuffer>;
  /** Element indices (face ordinals or instance indices) in leaf order. */
  refs: Uint32Array<ArrayBuffer>;
}>;

/**
 * Options of the hierarchy builders.
 *
 * @public
 */
export type HierarchyOptions = Readonly<{
  /** Most elements a leaf, 1 to 255. Default 4. */
  leafSize?: number;
}>;

type Item = { index: number; box: Box3; centre: [number, number, number] };

const centreOf = (box: Box3): [number, number, number] => [
  (box[0] + box[3]) / 2,
  (box[1] + box[4]) / 2,
  (box[2] + box[5]) / 2,
];

/**
 * Builds a hierarchy over boxes by median split on the longest axis of the centres.
 *
 * @param boxes - One box an element; element `k` is index `k`.
 * @param options - Leaf size.
 * @returns The hierarchy.
 * @public
 */
export function buildHierarchy(boxes: readonly Box3[], options: HierarchyOptions = {}): Hierarchy {
  const leafSize = Math.min(255, Math.max(1, Math.floor(options.leafSize ?? 4)));
  const items: Item[] = boxes.map((box, index) => ({ index, box, centre: centreOf(box) }));
  const nodes: number[] = [];
  const references: number[] = [];
  const build = (list: Item[]): void => {
    const at = nodes.length / 8;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const item of list) {
      for (let axis = 0; axis < 3; axis++) {
        box[axis] = Math.min(box[axis]!, item.box[axis]!);
        box[axis + 3] = Math.max(box[axis + 3]!, item.box[axis + 3]!);
      }
    }
    nodes.push(
      bitsOfFloat(box[0]!),
      bitsOfFloat(box[1]!),
      bitsOfFloat(box[2]!),
      0,
      bitsOfFloat(box[3]!),
      bitsOfFloat(box[4]!),
      bitsOfFloat(box[5]!),
      0,
    );
    if (list.length <= leafSize) {
      nodes[at * 8 + 7] = ((list.length << 24) | references.length) >>> 0;
      references.push(...list.map((item) => item.index));
    } else {
      const spans = [0, 1, 2].map((axis) => {
        const values = list.map((item) => item.centre[axis]!);
        return Math.max(...values) - Math.min(...values);
      });
      const axis = spans.indexOf(Math.max(...spans));
      const sorted = list.toSorted((a, b) => a.centre[axis]! - b.centre[axis]! || a.index - b.index);
      const half = Math.ceil(sorted.length / 2);
      build(sorted.slice(0, half));
      build(sorted.slice(half));
    }
    nodes[at * 8 + 3] = nodes.length / 8;
  };
  if (items.length > 0) {
    build(items);
  }
  return { nodes: Uint32Array.from(nodes), refs: Uint32Array.from(references) };
}

/**
 * Builds the face hierarchy of one part from its face boxes.
 *
 * @param table - The table.
 * @param part - The part index.
 * @param options - Leaf size.
 * @returns The hierarchy; `refs` are face ordinals.
 * @public
 */
export function buildFaceHierarchy(table: FaceTable, part: number, options: HierarchyOptions = {}): Hierarchy {
  const boxes = table.floats(part, 'faceBoxes');
  const list: Box3[] = [];
  for (let face = 0; face * recordWords.faceBox < boxes.length; face++) {
    list.push([...boxes.subarray(face * 6, face * 6 + 6)] as unknown as Box3);
  }
  return buildHierarchy(list, options);
}

/**
 * The transform of an instance.
 *
 * @param table - The table.
 * @param instance - The instance index.
 * @returns Its 12 components.
 * @public
 */
export function instanceTransform(table: FaceTable, instance: number): Transform {
  const floats = table.floats(-1, 'instances');
  const base = instance * recordWords.instance + 4;
  return [...floats.subarray(base, base + 12)] as unknown as Transform;
}

/**
 * Builds the instance hierarchy from each drawn instance's world box (part bounds through its transform). Hidden and
 * operand instances are left out.
 *
 * @param table - The table.
 * @param options - Leaf size.
 * @returns The hierarchy; `refs` are instance indices.
 * @public
 */
export function buildInstanceHierarchy(table: FaceTable, options: HierarchyOptions = {}): Hierarchy {
  const words = table.words(-1, 'instances');
  const drawn: number[] = [];
  const boxes: Box3[] = [];
  for (const [instance, entry] of table.header.instances.entries()) {
    const flags = words[instance * recordWords.instance + 1]!;
    if ((flags & (instanceFlag.hidden | instanceFlag.operand)) !== 0) {
      continue;
    }
    drawn.push(instance);
    boxes.push(transformBox(table.header.parts[entry.part]!.bounds, instanceTransform(table, instance)));
  }
  const hierarchy = buildHierarchy(boxes, options);
  return { nodes: hierarchy.nodes, refs: Uint32Array.from(hierarchy.refs, (index) => drawn[index]!) };
}
