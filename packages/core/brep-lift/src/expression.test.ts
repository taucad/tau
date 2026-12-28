import { describe, expect, it } from 'vitest';

import { pointersOf } from '#expression.js';
import type { LiftNode } from '#types.js';

describe('pointersOf', () => {
  it('visits a shared node once', () => {
    // Sixty doublings: 2^60 paths to one parameter.
    let node: LiftNode = { op: 'parameter', value: 1, operands: [], label: 0 };
    for (let doubling = 0; doubling < 60; doubling += 1) {
      node = { op: 'add', value: 2 * node.value, operands: [node, node] };
    }
    const pointers = new Set<string>();
    pointersOf([node, { by: node }], { parameters: ['/width'] }, pointers);
    expect([...pointers]).toEqual(['/width']);
  });
});
