import { describe, expect, it } from 'vitest';

import { posedTransform } from '#corpus.test-support.js';
import type { Box3 } from '#header.js';
import { buildFaceHierarchy, buildHierarchy, buildInstanceHierarchy } from '#hierarchy.js';
import type { Hierarchy } from '#hierarchy.js';
import { identityTransform } from '#input.js';
import { cubePart, encode, spherePart, tableInput } from '#synthetic.test-support.js';
import type { FaceTable } from '#table.js';
import { readFaceTable } from '#validate.js';
import { transformBox } from '#writer.js';

const tableOf = (input: Parameters<typeof encode>[0]): FaceTable => {
  const read = readFaceTable(encode(input), { strict: true });
  if (!read.ok) {
    throw new Error(read.issues.map((issue) => issue.code).join(', '));
  }
  return read.value;
};

type Node = { box: number[]; skip: number; count: number; first: number };

const nodesOf = (hierarchy: Hierarchy): Node[] => {
  const floats = new Float32Array(hierarchy.nodes.buffer);
  return Array.from({ length: hierarchy.nodes.length / 8 }, (_, index) => ({
    box: [0, 1, 2, 4, 5, 6].map((word) => floats[index * 8 + word]!),
    skip: hierarchy.nodes[index * 8 + 3]!,
    count: Math.floor(hierarchy.nodes[index * 8 + 7]! / 2 ** 24),
    first: hierarchy.nodes[index * 8 + 7]! % 2 ** 24,
  }));
};

/** Walks the skip links and returns, for each leaf element, the chain of node boxes above it. */
const walk = (hierarchy: Hierarchy): Map<number, number[][]> => {
  const nodes = nodesOf(hierarchy);
  const chains = new Map<number, number[][]>();
  const stack: Array<{ end: number; box: number[] }> = [];
  for (let index = 0; index < nodes.length; index++) {
    while (stack.length > 0 && stack.at(-1)!.end <= index) {
      stack.pop();
    }
    const node = nodes[index]!;
    expect(node.skip).toBeGreaterThan(index);
    expect(node.skip).toBeLessThanOrEqual(nodes.length);
    if (node.count > 0) {
      expect(node.skip).toBe(index + 1);
      for (const ref of hierarchy.refs.subarray(node.first, node.first + node.count)) {
        chains.set(ref, [...stack.map((entry) => entry.box), node.box]);
      }
    } else {
      stack.push({ end: node.skip, box: node.box });
    }
  }
  return chains;
};

const contains = (outer: readonly number[], inner: readonly number[]): boolean =>
  [0, 1, 2].every((axis) => outer[axis]! <= inner[axis]! && outer[axis + 3]! >= inner[axis + 3]!);

describe('buildHierarchy', () => {
  const boxes: Box3[] = Array.from({ length: 37 }, (_, index) => {
    const x = (index * 7) % 13;
    const y = (index * 5) % 11;
    const z = index % 3;
    return [x, y, z, x + 1 + (index % 4), y + 2, z + 0.5] as unknown as Box3;
  });

  it('lists every element once, in leaves no larger than the leaf size, under boxes that contain it', () => {
    for (const leafSize of [1, 4, 8]) {
      const hierarchy = buildHierarchy(boxes, { leafSize });
      expect([...hierarchy.refs].toSorted((a, b) => a - b)).toEqual(boxes.map((_, index) => index));
      expect(nodesOf(hierarchy).every((node) => node.count <= leafSize)).toBe(true);
      const chains = walk(hierarchy);
      expect(chains.size).toBe(boxes.length);
      for (const [ref, chain] of chains) {
        expect(chain.every((box) => contains(box, boxes[ref]!))).toBe(true);
      }
    }
  });

  it('is empty for no boxes and deterministic otherwise', () => {
    expect(buildHierarchy([]).nodes.length).toBe(0);
    expect(buildHierarchy(boxes)).toEqual(buildHierarchy(boxes));
  });
});

describe('face and instance hierarchies', () => {
  it('builds the face hierarchy over a part’s face boxes', () => {
    const table = tableOf(tableInput());
    const hierarchy = buildFaceHierarchy(table, 0, { leafSize: 2 });
    expect([...hierarchy.refs].toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    const root = nodesOf(hierarchy)[0]!.box;
    expect(root).toEqual([0, 0, 0, 10, 10, 10]);
  });

  it('builds the instance hierarchy from posed world boxes, leaving hidden and operand instances out', () => {
    const table = tableOf(
      tableInput([cubePart(), spherePart()], {
        instances: [
          { part: 0, transform: identityTransform },
          { part: 0, transform: posedTransform },
          { part: 1, transform: identityTransform, hidden: true },
        ],
      }),
    );
    const hierarchy = buildInstanceHierarchy(table, { leafSize: 1 });
    expect([...hierarchy.refs].toSorted((a, b) => a - b)).toEqual([0, 1]);
    const chains = walk(hierarchy);
    const posed = transformBox(table.header.parts[0]!.bounds, posedTransform);
    expect(posed.map((value) => Math.round(value * 1e4) / 1e4)).toEqual([20, 0, 0, 30, 10, 10]);
    const leaf = chains.get(1)!.at(-1)!;
    for (const [index, value] of leaf.entries()) {
      expect(value).toBeCloseTo(posed[index]!, 4);
    }
  });
});
