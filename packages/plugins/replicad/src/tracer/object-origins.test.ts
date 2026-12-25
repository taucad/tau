/** The origin of a library object is decided once, and an unknown one stays unknown (charter W33, D27). */
import * as replicad from 'replicad';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createScalarTracer, observeKernelAnswers } from '@taucad/scalar-core/tracer';
import type { Scalar } from '@taucad/scalar-core/tracer';
import { reachOf } from '#parametric/lift-operations.js';
import type { TracedOperation } from '#parametric/lift-operations.js';
import { createOriginLedger, partsOf } from '#tracer/object-origins.js';
import type { OriginEvent } from '#tracer/object-origins.js';
import { recordAnswers } from '#tracer/trace.js';

const count = 4;
const tracer = createScalarTracer();
const traced = tracer.parameters({ a: 1, b: 2, c: 3, d: 4 }) as unknown as Record<string, Scalar>;
const scalars = Object.values(traced);
/** An object of a class of the library, by identity: nothing here calls it. */
const libraryObject = (): WeakKey => Object.create(replicad.Vector.prototype) as WeakKey;
// Tells the boundary which classes are the library's, as a trace does.
observeKernelAnswers(replicad, () => undefined)();

/** One thing a script does. Numbers choose among the objects made so far and among the parameters. */
type Action = Readonly<{
  does: 'construct' | 'operate' | 'take' | 'derive' | 'returnThis' | 'change' | 'operateInPlace' | 'read' | 'write';
  on: number;
  with: number;
  parameter: number;
}>;
const action: fc.Arbitrary<Action> = fc.record({
  does: fc.constantFrom(
    'construct',
    'operate',
    'take',
    'derive',
    'returnThis',
    'change',
    'operateInPlace',
    'read',
    'write',
  ),
  on: fc.nat(20),
  with: fc.nat(20),
  parameter: fc.nat(count - 1),
});

/**
 * Report actions to the trace's own observer, beside what is true: the objects that shaped each one, and the
 * parameters given on the way. `take` is a pattern: it gives a part of an object, and nobody is told.
 */
const run = (actions: readonly Action[]) => {
  const ledger = createOriginLedger();
  const { origins, recordOrigin } = ledger;
  const operations: TracedOperation[] = [];
  /** The operation that ran in the call reported next. */
  let recorded: unknown;
  const { observe } = recordAnswers(tracer, ledger, {
    operations,
    running: [],
    isListed: () => false,
    takeRecorded: (answer) => {
      const isRecorded = answer === recorded;
      recorded = undefined;
      return isRecorded;
    },
  });
  const objects: WeakKey[] = [];
  /** What is true of an object: its parameters, and the objects whose later changes reach it. */
  const truth = new Map<WeakKey, { readonly own: Set<number>; readonly from: Set<WeakKey> }>();
  const taken = new Set<WeakKey>();
  const add = (own: readonly number[], from: readonly WeakKey[]): WeakKey => {
    const object = libraryObject();
    objects.push(object);
    truth.set(object, { own: new Set(own), from: new Set(from) });
    return object;
  };
  for (const { does, on, with: other, parameter } of actions) {
    const receiver = objects[on % Math.max(objects.length, 1)];
    const argument = objects[other % Math.max(objects.length, 1)];
    const scalar = scalars[parameter]!;
    if (receiver === undefined || argument === undefined || does === 'construct') {
      const answer = add([parameter], []);
      observe({ member: 'new Vector', receiver: undefined, values: [[scalar, 0]], kind: 'call', answer });
      continue;
    }
    const values = [{ at: argument, by: [scalar] }];
    const { own, from } = truth.get(receiver)!;
    switch (does) {
      case 'take': {
        taken.add(add([], [receiver]));
        break;
      }
      case 'operate': {
        const result = add([parameter], [receiver, argument]);
        operations.push({ op: 'Shape.cut', receiver, args: values, clauses: [], result });
        recorded = result;
        recordOrigin(result, 'given', [receiver, values]);
        observe({ member: 'cut', receiver, values, kind: 'call', answer: result });
        break;
      }
      case 'operateInPlace': {
        operations.push({ op: 'Pen.line', receiver, args: values, clauses: [], result: receiver });
        recorded = receiver;
        recordOrigin(receiver, 'used', values);
        observe({ member: 'line', receiver, values, kind: 'call', answer: receiver });
        own.add(parameter);
        from.add(argument);
        break;
      }
      case 'read': {
        const answer = add([], [receiver]);
        observe({ member: 'origin', receiver, values: [], kind: 'read', answer });
        from.add(answer);
        break;
      }
      case 'derive': {
        const answer = add([parameter], [receiver, argument]);
        observe({ member: 'add', receiver, values, kind: 'call', answer: { held: [answer] } });
        break;
      }
      case 'returnThis':
      case 'change':
      case 'write': {
        const kind = does === 'write' ? 'write' : 'call';
        const answer = does === 'returnThis' ? receiver : undefined;
        observe({ member: 'rotate', receiver, values: does === 'write' ? [argument] : values, kind, answer });
        from.add(argument);
        if (does !== 'write') {
          own.add(parameter);
        }
        break;
      }
      default: {
        throw new Error(`No such action: ${String(does)}`);
      }
    }
  }
  const trueOf = (object: WeakKey): Set<number> => {
    const seen = new Set([object]);
    const parameters = new Set<number>();
    for (const item of seen) {
      const { own, from } = truth.get(item)!;
      for (const index of own) {
        parameters.add(index);
      }
      for (const source of from) {
        seen.add(source);
      }
    }
    return parameters;
  };
  return { origins, objects, taken, trueOf, reach: reachOf({ operations, origins, count }) };
};
const actions = fc.array(action, { minLength: 1, maxLength: 24 });

describe('recordOrigin', () => {
  it('never gives an object taken unseen an origin, whatever is recorded after', () => {
    fc.assert(
      fc.property(actions, (list) => {
        const { origins, taken, reach } = run(list);
        for (const object of taken) {
          expect(origins.get(object) ?? 'unknown').toBe('unknown');
          expect(reach.reaching([object]).size).toBe(count);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('never leaves out a parameter that shaped an object', () => {
    fc.assert(
      fc.property(actions, (list) => {
        const { objects, trueOf, reach } = run(list);
        for (const object of objects) {
          const reached = reach.reaching([object]);
          expect([...trueOf(object)].filter((index) => !reached.has(index))).toEqual([]);
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('is decided by the first event, and only grows after it', () => {
    const event = fc.record({
      event: fc.constantFrom<OriginEvent[]>('given', 'used'),
      from: fc.subarray([0, 1, 2, 3]),
      isItself: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(event, { minLength: 1 }), (events) => {
        const { origins, recordOrigin } = createOriginLedger();
        const object = libraryObject();
        const from = new Set<unknown>();
        for (const [index, { event: kind, from: given, isItself }] of events.entries()) {
          const values = [...given.map((item) => scalars[item]!), ...(isItself ? [object] : [])];
          recordOrigin(object, kind, [values]);
          for (const value of values) {
            from.add(value);
          }
          const [first] = events;
          const isKnown = first!.event === 'given' && !first!.isItself;
          expect([index, origins.get(object)]).toEqual([index, isKnown ? from : 'unknown']);
        }
      }),
    );
  });

  it('keeps the parts a list had when it was given', () => {
    const [first, second] = scalars;
    const list: unknown[] = [first, { at: [second] }];
    const { origins, recordOrigin } = createOriginLedger();
    const object = libraryObject();
    recordOrigin(object, 'given', [list]);
    list.length = 0;
    expect(origins.get(object)).toEqual(new Set([first, second]));
    const cyclic: unknown[] = [first];
    cyclic.push(cyclic);
    expect(partsOf(cyclic)).toEqual([first]);
  });
});
