import { describe, expect, it } from 'vitest';
import { isKernelObject, observeKernelAnswers, observeScalarLeaks } from '#tracer/boundary.js';
import type { KernelAnswer } from '#tracer/boundary.js';
import { scalarRuntime } from '#tracer/runtime.js';
import { createScalarTracer } from '#tracer/tracer.js';

class Solid {
  public holes = 0;
  public has(): boolean {
    return true;
  }
  public fail(): never {
    throw new Error('no such face');
  }
}
class Box extends Solid {}
// eslint-disable-next-line @typescript-eslint/naming-convention -- a library exports its classes by name.
const library = { Solid, makeSolid: (): Solid => new Solid(), version: '1' };

/** Everything the library is seen to answer, and every leak, while a script runs. */
const observe = (script: (runtime: typeof scalarRuntime) => void): { answers: KernelAnswer[]; leaks: string[] } => {
  const answers: KernelAnswer[] = [];
  const leaks: string[] = [];
  const stop = observeKernelAnswers(library, (answer) => {
    answers.push(answer);
  });
  const stopLeaks = observeScalarLeaks((detail) => {
    leaks.push(detail);
  });
  try {
    script(scalarRuntime);
  } finally {
    stopLeaks();
    stop();
  }
  return { answers, leaks };
};

describe('observeKernelAnswers', () => {
  it('should tell the objects of the library, and of classes that extend its own, from any other', () => {
    observe(() => undefined);
    expect(
      [new Solid(), new Box(), {}, Object.create(null), null, undefined, 1, Solid].map((v) => isKernelObject(v)),
    ).toEqual([true, true, false, false, false, false, false, false]);
  });

  it('should report what a function, a constructor, a method and a member answer', () => {
    const { answers, leaks } = observe((runtime) => {
      const solid = runtime.call(library.makeSolid, []);
      runtime.make(library.Solid, []);
      runtime.method(runtime.ref(solid, 'has'), []);
      runtime.get(solid, 'holes');
      runtime.get({ holes: 1 }, 'holes');
    });
    expect(answers.map(({ member, kind }) => [member, kind])).toEqual([
      ['makeSolid', 'call'],
      ['new Solid', 'call'],
      ['has', 'call'],
      ['holes', 'read'],
    ]);
    expect(answers[2]).toMatchObject({ answer: true, receiver: answers[0]!.answer });
    expect(leaks).toEqual([]);
  });

  it('should report a call that throws, and let the error reach the script', () => {
    const { answers } = observe((runtime) => {
      expect(() => runtime.method(runtime.ref(new Solid(), 'fail'), [])).toThrow('no such face');
    });
    expect(answers).toMatchObject([{ member: 'fail', kind: 'call', hasThrown: true }]);
  });

  it('should report a member a script assigns, however it does, and an assignment that throws', () => {
    const solid = new Solid();
    const locked = Object.freeze(new Solid());
    const { answers, leaks } = observe((runtime) => {
      runtime.set(solid, 'holes', 1);
      runtime.put(runtime.ref(solid, 'holes'), runtime.add, 2);
      runtime.at(solid, 'holes').v = 5;
      runtime.set({ holes: 0 }, 'holes', 1);
      expect(() => runtime.set(locked, 'holes', 1)).toThrow(TypeError);
    });
    expect(solid.holes).toBe(5);
    expect(answers.filter(({ kind }) => kind === 'write')).toEqual([
      { member: 'holes', receiver: solid, values: [1], kind: 'write', answer: undefined },
      { member: 'holes', receiver: solid, values: [3], kind: 'write', answer: undefined },
      { member: 'holes', receiver: solid, values: [5], kind: 'write', answer: undefined },
      { member: 'holes', receiver: locked, values: [1], kind: 'write', hasThrown: true },
    ]);
    expect(leaks).toEqual([]);
  });

  it('should report what a script learns from the identity or the class of an object', () => {
    const solid = new Solid();
    const { answers } = observe((runtime) => {
      expect(runtime.eq(solid, new Solid(), 0)).toBe(false);
      expect(runtime.inst(solid, Box)).toBe(false);
      const seen = runtime.make(Set, []);
      runtime.method(runtime.ref(seen, 'has'), [solid]);
    });
    expect(answers.map(({ member, kind }) => [member, kind])).toEqual([
      ['identity', 'test'],
      ['instanceof', 'test'],
      ['has', 'test'],
    ]);
  });

  it('should report a function of the library that is bound, or handed to a built-in', () => {
    const { answers } = observe((runtime) => {
      const bound = runtime.method(runtime.ref(library.makeSolid, 'bind'), [undefined]);
      runtime.call(bound, []);
      runtime.method(runtime.ref([1, 2], 'map'), [library.makeSolid]);
    });
    expect(answers.map(({ member }) => member)).toEqual(['makeSolid', 'makeSolid', 'makeSolid']);
  });

  it('should leak where an object of the library is taken apart', () => {
    const { leaks } = observe((runtime) => {
      runtime.open([new Solid()]);
      runtime.open(new Solid());
      runtime.method(runtime.ref(Object, 'keys'), [new Solid()]);
    });
    expect(leaks).toEqual([
      'an object of the kernel library is taken apart',
      'an object of the kernel library is taken apart',
    ]);
  });
});

describe('createScalarTracer and the kernel library', () => {
  it('should escape only the parameters a leak names, and all of them once one names none', () => {
    const tracer = createScalarTracer();
    tracer.resolve(tracer.parameters({ a: 1, b: 2, c: 3 }));
    const reasons = (): unknown => tracer.report().parameters.map((parameter) => parameter.reasons);
    tracer.leak('has', [0]);
    tracer.leak('has', [1]);
    expect(reasons()).toEqual([['escape'], ['escape'], []]);
    expect(tracer.report().escapes).toMatchObject([{ detail: 'has', pointers: ['/a', '/b'] }]);
    tracer.leak('has');
    tracer.leak('has', [0]);
    expect(reasons()).toEqual([['escape'], ['escape'], ['escape']]);
  });

  it('should say which parameters a callback returned to the library, also when it calls another', () => {
    const returned: number[][] = [];
    const seen: unknown[] = [];
    const tracer = createScalarTracer({
      onCall: (values) => {
        seen.push(['given', ...values]);
      },
      onReturn: (parameters, value) => {
        returned.push([...parameters]);
        seen.push(['gave', value]);
      },
    });
    const { a, b } = tracer.parameters({ a: 1, b: 2 });
    const inner = tracer.resolve(() => a) as () => number;
    const outer = tracer.resolve(() => [b, inner()]) as () => number[];
    expect(outer()).toEqual([2, 1]);
    expect(returned).toEqual([[0], [1]]);
    const solid = new Solid();
    seen.length = 0;
    (tracer.resolve((given: unknown) => [given]) as (value: unknown) => unknown)(solid);
    expect(seen).toEqual([
      ['given', solid],
      ['gave', [solid]],
    ]);
  });

  it('should give the objects behind what `read` wrapped', () => {
    const tracer = createScalarTracer();
    const face = new Solid();
    const read = tracer.read(face, 'face');
    expect(tracer.unwrap(read)).toBe(face);
    expect(tracer.unwrap([read, 1])).toEqual([face, 1]);
  });
});
