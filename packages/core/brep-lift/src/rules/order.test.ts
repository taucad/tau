import { describe, expect, it } from 'vitest';

import { createOrder } from '#rules/order.js';
import { createTape } from '#tape.js';

describe('createOrder', () => {
  const tape = createTape();
  const [a, b, c, d] = [0, 1, 2, 3].map((index) => tape.slot(index, index)) as [
    ReturnType<typeof tape.slot>,
    ReturnType<typeof tape.slot>,
    ReturnType<typeof tape.slot>,
    ReturnType<typeof tape.slot>,
  ];

  it('should follow what is noted, in whichever order it is noted', () => {
    const order = createOrder();
    order.note(c, d, true);
    order.note(a, b, true);
    expect(order.isUnder(a, d)).toBe(false);
    order.note(b, c, true);
    expect(order.isUnder(a, d)).toBe(true);
    expect(order.isUnder(d, a)).toBe(false);
  });

  it('should hold two numbers apart only where one step between them is strict', () => {
    const order = createOrder();
    order.note(a, b, false);
    order.note(b, c, false);
    expect(order.isUnder(a, c)).toBe(false);
    order.note(c, d, true);
    expect(order.isUnder(a, d)).toBe(true);
    expect(order.isUnder(a, c)).toBe(false);
    order.note(a, b, true);
    expect(order.isUnder(a, c)).toBe(true);
  });
});
