import { describe, expect, it } from 'vitest';

import { axisRoom } from '#room.js';
import { arithmetic, createTape } from '#tape.js';

describe('axisRoom', () => {
  it.each([
    ['ends before its point nearest to the axis', 0.5, 2.9],
    ['ends there', Math.PI / 2, Math.PI],
    ['goes past it', 2, 4],
    ['goes past it the other way round', -4.5, -2],
    ['nearly goes round', -3, 3],
    ['goes past it twice', -3.2, 3.2],
    ['goes round', 1, 1 + 2 * Math.PI],
  ])('should give the least distance of an arc that %s, and while its ends move', (_, first, last) => {
    const tape = createTape();
    const math = arithmetic(tape);
    const base = [6, 4, first, last] as const;
    const [major, minor, from, to] = base.map((value, index) => tape.slot(index, value)) as [
      ReturnType<typeof tape.slot>,
      ReturnType<typeof tape.slot>,
      ReturnType<typeof tape.slot>,
      ReturnType<typeof tape.slot>,
    ];
    const room = axisRoom(math, { major, minor }, [from, to]);
    for (const [wide, low, high] of [
      [4, 0, 0],
      [7, 0, 0],
      [7, 0.9 * Math.PI, 0.9 * Math.PI],
      [7, -0.9 * Math.PI, -0.9 * Math.PI],
      [5, 0.3, -0.2],
      [5, -2, 2],
    ] as const) {
      const [start, end] = [first + low, last + high];
      const registers = tape.builder.follow([6, wide, start, end])();
      const count = 20_000;
      const sampled = Array.from(
        { length: count + 1 },
        (_, index) => 6 + wide * Math.cos(start + ((end - start) * index) / count),
      );
      let least = Number.POSITIVE_INFINITY;
      for (const distance of sampled) {
        least = Math.min(least, distance);
      }
      expect(registers[room.r]!).toBeCloseTo(least, 5);
    }
  });
});
