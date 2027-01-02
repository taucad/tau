/* eslint-disable @typescript-eslint/naming-convention -- object keys here are WGSL slot names and JSON pointers. */
import { planFieldPreview } from '@taucad/field-core';
import type { FieldPreviewPlan, FieldProgram, FieldUniformValue } from '@taucad/field-core';
import { describe, expect, it } from 'vitest';
import { scalarReasons } from '#contract.js';
import type { ScalarGuard, ScalarPreviewSubject, ScalarSlot } from '#contract.js';
import { evaluateScalarProgram } from '#evaluate.js';
import {
  failedScalarGuards,
  passesScalarGuard,
  scalarGuardMargins,
  solveResidualLimit,
  validateScalarGuards,
} from '#guard.js';
import { planPreview, scalarSlotValue } from '#plan.js';
import { createScalarProgramBuilder, scalarProgramLimits } from '#program.js';

const slot = (input: Partial<ScalarSlot> & Pick<ScalarSlot, 'name' | 'base'>): ScalarSlot => ({
  pointer: `/${input.name}`,
  scale: 1,
  level: 'exact',
  reason: 'lifted',
  ...input,
});

/**
 * A plate of `width` with a rounded corner of `radius`: words are width / 2 and width - 2 radius, guarded by the
 * corner fitting (rule, width - 2 radius stays above the margin) and a script test (`width > 10`).
 */
const plate = (): ScalarPreviewSubject => {
  const builder = createScalarProgramBuilder();
  const width = builder.slot(0);
  const radius = builder.slot(1);
  const half = builder.emit('div', [width, builder.constant(2)]);
  const flat = builder.emit('sub', [width, builder.emit('mul', [builder.constant(2), radius])]);
  const script = builder.emit('sub', [width, builder.constant(10)]);
  const guards: ScalarGuard[] = [
    {
      reg: flat,
      margin: scalarGuardMargins.rule,
      source: 'rule',
      slots: [0, 1],
      name: 'corner fits',
    },
    {
      reg: script,
      margin: scalarGuardMargins.script,
      source: 'script',
      slots: [0],
      name: 'width > 10',
    },
  ];
  return {
    slots: [
      slot({ name: 'width', base: 40 }),
      slot({ name: 'radius', base: 5 }),
      slot({ name: 'angle', base: 0, level: 'first-order', reason: 'no-rule' }),
      slot({ name: 'count', base: 3, level: 'structural', reason: 'count' }),
    ],
    structural: [{ pointer: '/label', reason: 'text' }],
    program: builder.build(),
    outputs: [{ reg: half }, { reg: flat }],
    guards,
    names: [],
  };
};

describe('reasons', () => {
  it('should be the closed list of twenty, in append order', () => {
    expect(scalarReasons).toEqual([
      'transform-only',
      'lifted',
      'no-rule',
      'anchors',
      'count',
      'equality',
      'rounding',
      'toggle',
      'text',
      'escape',
      'geometry-read',
      'unstable-structure',
      'program-too-large',
      'trace-diverged',
      'check-failed',
      'unused-at-base',
      'opted-out',
      'no-trace',
      'no-guard',
      'parity-unavailable',
      'at-base',
    ]);
  });
});

describe('guards', () => {
  it('should pass strictly above the margin and fail on a non-finite value', () => {
    expect(passesScalarGuard(1e-4 + 1e-9, 1e-4)).toBe(true);
    expect(passesScalarGuard(1e-4, 1e-4)).toBe(false);
    expect(passesScalarGuard(0, 0)).toBe(false);
    expect(passesScalarGuard(Number.NaN, 0)).toBe(false);
    expect(passesScalarGuard(Number.POSITIVE_INFINITY, 0)).toBe(false);
  });

  it('should carry the margins of D30', () => {
    expect(scalarGuardMargins).toEqual({
      rule: 1e-4,
      topology: 1e-4,
      solve: 0,
      script: 0,
    });
    expect(solveResidualLimit).toBe(1e-6);
  });

  it('should fail a solve guard once the residual reaches the limit', () => {
    const builder = createScalarProgramBuilder();
    const residual = builder.slot(0);
    const reg = builder.emit('sub', [builder.constant(solveResidualLimit), residual]);
    const guard: ScalarGuard = {
      reg,
      margin: scalarGuardMargins.solve,
      source: 'solve',
      slots: [0],
      name: 'residual',
    };
    const program = builder.build();
    const registers = (value: number): Float64Array => evaluateScalarProgram(program, [value]);
    expect(failedScalarGuards([guard], registers(9e-7))).toEqual([]);
    expect(failedScalarGuards([guard], registers(1e-6))).toEqual([0]);
  });

  it('should test a guard with at least its source margin: a producer may raise a margin, never lower it', () => {
    const registers = Float64Array.of(5e-5, 0.005, 0.02);
    const lowered: ScalarGuard = {
      reg: 0,
      margin: 0,
      source: 'rule',
      slots: [],
    };
    const raised: ScalarGuard = {
      reg: 1,
      margin: 0.01,
      source: 'topology',
      slots: [],
    };
    const clear: ScalarGuard = {
      reg: 2,
      margin: 0.01,
      source: 'topology',
      slots: [],
    };
    expect(failedScalarGuards([lowered, raised, clear], registers)).toEqual([0, 1]);
  });

  it('should fail a guard whose source is not one of the four, such as a hand guard', () => {
    const hand = {
      reg: 0,
      margin: 0,
      source: 'hand',
      slots: [],
    } as unknown as ScalarGuard;
    expect(failedScalarGuards([hand], Float64Array.of(1))).toEqual([0]);
  });

  it('should report malformed guards as GUARD_INVALID does', () => {
    const guards = [
      { reg: 0, margin: 1e-4, source: 'rule', slots: [0] },
      { reg: 0, margin: 0.01, source: 'topology', slots: [0], name: 'raised' },
      { reg: 0, margin: 1e-5, source: 'rule', slots: [0] },
      { reg: 0, margin: 0, source: 'hand', slots: [0] },
      { reg: 3, margin: Number.NaN, source: 'script', slots: [1] },
    ] as unknown as ScalarGuard[];
    expect(validateScalarGuards(guards, 3, 1)).toEqual(
      [
        [
          2,
          'Guard 2 has margin 0.00001, below the rule default of 0.0001; a producer may raise a margin, never lower it.',
        ],
        [3, 'Guard 3 has source "hand"; the sources are script, rule, topology and solve.'],
        [4, 'Guard 4 has margin NaN, below the script default of 0; a producer may raise a margin, never lower it.'],
        [4, 'Guard 4 reads register 3 of 3.'],
        [4, 'Guard 4 names slot 1 of 1.'],
      ].map(([guard, message]) => ({ code: 'GUARD_INVALID', message, guard })),
    );
  });

  it('should report more guards than the cap as PROGRAM_TOO_LARGE', () => {
    const guard: ScalarGuard = { reg: 0, margin: 0, source: 'script', slots: [] };
    expect(
      validateScalarGuards(
        Array.from({ length: scalarProgramLimits.guards + 1 }, () => guard),
        1,
        0,
      ),
    ).toEqual([{ code: 'PROGRAM_TOO_LARGE', message: 'The program has 262145 guards; the limit is 262144.' }]);
  });
});

describe('planPreview', () => {
  it('should take the program lane and report the outputs that moved', () => {
    const plan = planPreview(plate(), { '/radius': 6 });
    expect(plan).toEqual({
      lane: 'program',
      slots: Float64Array.of(40, 6, 0, 3),
      outputs: Float64Array.of(20, 28),
      moved: [1],
    });
  });

  it('should take the program lane at the base with nothing moved', () => {
    expect(planPreview(plate(), {})).toEqual({
      lane: 'program',
      slots: Float64Array.of(40, 5, 0, 3),
      outputs: Float64Array.of(20, 30),
      moved: [],
    });
  });

  it('should take the anchors lane when a first-order slot moves', () => {
    const plan = planPreview(plate(), { '/angle': 15, '/width': 50 });
    expect(plan).toMatchObject({
      lane: 'anchors',
      approximate: ['/angle'],
      moved: [0, 1],
    });
  });

  it('should take the kernel lane inside a rule guard margin', () => {
    const subject = plate();
    // Width - 2 radius = 5e-5: above zero, below the 1e-4 margin.
    expect(planPreview(subject, { '/width': 20, '/radius': 10 - 2.5e-5 })).toEqual({
      lane: 'kernel',
      causes: [{ cause: 'guard', guard: 0, name: 'corner fits', source: 'rule' }],
    });
    expect(planPreview(subject, { '/width': 20, '/radius': 10 - 2e-4 }).lane).toBe('program');
  });

  it('should report a failed guard with no name by its index and source', () => {
    const subject = plate();
    const guards = subject.guards!.map(({ name: _name, ...guard }) => guard);
    expect(planPreview({ ...subject, guards }, { '/width': 20, '/radius': 10 - 2.5e-5 })).toEqual({
      lane: 'kernel',
      causes: [{ cause: 'guard', guard: 0, source: 'rule' }],
    });
  });

  it('should take the kernel lane when a lowered margin would let a guard pass', () => {
    const subject = plate();
    const guards = subject.guards!.map((guard) => ({ ...guard, margin: 0 }));
    expect(planPreview({ ...subject, guards }, { '/width': 20, '/radius': 10 - 2.5e-5 }).lane).toBe('kernel');
  });

  it('should fail a script guard at equality', () => {
    const subject = plate();
    expect(planPreview(subject, { '/width': 10, '/radius': 1 })).toMatchObject({
      lane: 'kernel',
      causes: [{ cause: 'guard', guard: 1, source: 'script' }],
    });
    expect(planPreview(subject, { '/width': 10 + 1e-6, '/radius': 1 }).lane).toBe('program');
  });

  it('should select the kernel lane when the move returns inside the guards after leaving them', () => {
    const subject = plate();
    expect(planPreview(subject, { '/radius': 30 }).lane).toBe('kernel');
    expect(planPreview(subject, { '/radius': 4 })).toMatchObject({
      lane: 'program',
      outputs: Float64Array.of(20, 32),
    });
  });

  it.each([
    ['a structural slot', { '/count': 4 }, [{ cause: 'structural', pointer: '/count', reason: 'count' }]],
    [
      'a structural parameter with no slot',
      { '/label': 'A' },
      [{ cause: 'structural', pointer: '/label', reason: 'text' }],
    ],
    [
      'a pointer with no slot that is not listed as structural',
      { '/holes': 3 },
      [{ cause: 'no-slot', pointer: '/holes' }],
    ],
    ['unit-bearing text', { '/width': '20 in' }, [{ cause: 'value', pointer: '/width' }]],
    ['a non-finite number', { '/width': Number.NaN }, [{ cause: 'value', pointer: '/width' }]],
  ])('should take the kernel lane for %s', (_name, changed, causes) => {
    expect(planPreview(plate(), changed)).toEqual({ lane: 'kernel', causes });
  });

  it('should throw for a subject with outputs but no program, rather than draw zeroed outputs', () => {
    const subject: ScalarPreviewSubject = { slots: [slot({ name: 'r', base: 4 })], outputs: [{ reg: 0 }] };
    expect(() => planPreview(subject, { '/r': 5 })).toThrow(TypeError);
  });

  it('should take the kernel lane when an output is not finite', () => {
    const builder = createScalarProgramBuilder();
    const reg = builder.emit('sqrt', [builder.slot(0)]);
    const subject: ScalarPreviewSubject = {
      slots: [slot({ name: 'r', base: 4 })],
      program: builder.build(),
      outputs: [{ reg }],
      names: [],
    };
    expect(planPreview(subject, { '/r': -1 })).toEqual({
      lane: 'kernel',
      causes: [{ cause: 'non-finite', output: 0 }],
    });
  });

  it('should take the kernel lane for a program whose producer wrote no names', () => {
    const { names: _names, ...subject } = plate();
    expect(planPreview(subject, { '/radius': 6 })).toEqual({ lane: 'kernel', causes: [{ cause: 'rounding' }] });
  });

  /** `width + large - large`, which keeps the digits that `large` leaves: a word, or what a guard reads. */
  const lossy = (large: number, source?: ScalarGuard['source']): ScalarPreviewSubject => {
    const builder = createScalarProgramBuilder();
    const width = builder.slot(0);
    const far = builder.constant(large);
    const reg = builder.emit('sub', [builder.emit('add', [width, far]), far]);
    return {
      slots: [slot({ name: 'width', base: 1 })],
      program: builder.build(),
      outputs: [{ reg: source ? width : reg }],
      guards: source ? [{ reg, margin: scalarGuardMargins[source], source, slots: [0], name: 'apart' }] : [],
      names: [],
    };
  };

  it.each([
    // A bound of 2^-52 of `large`, and of the sum: 1e-6 is allowed of a width of 1, and 1e-5 of any.
    { large: 2 ** 31, width: 1, lane: 'program' },
    { large: 2 ** 33, width: 1, lane: 'kernel' },
    { large: 2 ** 33, width: 8, lane: 'program' },
    { large: 2 ** 36, width: 1000, lane: 'kernel' },
  ])('should draw a word that lost the digits of $large at $width by the $lane lane', ({ large, width, lane }) => {
    const plan = planPreview(lossy(large), { '/width': width });
    expect(plan.lane).toBe(lane);
    if (plan.lane === 'kernel') {
      expect(plan.causes).toEqual([{ cause: 'rounding', output: 0 }]);
    }
  });

  it('should take the kernel lane when rounding may bring a guard of a rule or the topology to zero', () => {
    for (const source of ['rule', 'topology'] as const) {
      expect(planPreview(lossy(2 ** 45, source), { '/width': 0.0078125 })).toEqual({
        lane: 'kernel',
        causes: [{ cause: 'rounding', guard: 0, name: 'apart' }],
      });
      expect(planPreview(lossy(2 ** 45, source), { '/width': 0.5 }).lane).toBe('program');
    }
  });

  it('should leave the guards of a script and of a solve to their margins', () => {
    for (const source of ['script', 'solve'] as const) {
      expect(planPreview(lossy(2 ** 45, source), { '/width': 0.0078125 }).lane).toBe('program');
    }
  });

  it('should evaluate the same registers whatever the order of calls', () => {
    const subject = plate();
    const fresh = (changed: Record<string, number>) => planPreview(plate(), changed);
    const moves: Array<Record<string, number>> = [
      { '/width': 44 },
      { '/radius': 2 },
      { '/width': 60, '/radius': 7 },
      {},
    ];
    for (const changed of moves) {
      expect(planPreview(subject, changed)).toEqual(fresh(changed));
    }
  });
});

describe('scalarSlotValue', () => {
  it('should scale a finite number and refuse everything else', () => {
    expect(scalarSlotValue(slot({ name: 'w', base: 0, scale: 25.4 }), 2)).toBeCloseTo(50.8);
    expect(scalarSlotValue(slot({ name: 'w', base: 0 }), -1.5)).toBe(-1.5);
    expect(scalarSlotValue(slot({ name: 'w', base: 0 }), true)).toBeUndefined();
    expect(scalarSlotValue(slot({ name: 'w', base: 0 }), [1, 2])).toBeUndefined();
    expect(scalarSlotValue(slot({ name: 'w', base: 0 }), '2 mm')).toBeUndefined();
    expect(scalarSlotValue(slot({ name: 'w', base: 0, scale: 1e300 }), 1e300)).toBeUndefined();
  });

  it('should bind a vector component by its own pointer', () => {
    const subject: ScalarPreviewSubject = {
      slots: [slot({ name: 'size[1]', pointer: '/size/1', base: 2 })],
    };
    expect(planPreview(subject, { '/size/1': 5 })).toMatchObject({
      lane: 'program',
      slots: Float64Array.of(5),
    });
    expect(planPreview(subject, { '/size/0': 5 })).toEqual({
      lane: 'kernel',
      causes: [{ cause: 'no-slot', pointer: '/size/0' }],
    });
  });
});

/**
 * `planFieldPreview` as a case of `planPreview`, through an adapter: each uniform member becomes one slot per
 * component, `exact`, with no program. A vector member's components get their own pointers (`/offset/0`); the adapter
 * checks the field's integer and Boolean types itself, since slots carry no `component` or `domain` on the wire (G2
 * ruling 8). Kept here, not in field-core: adoption is the field program's choice.
 */
const components = (member: FieldProgram['uniforms']['members'][number]): number =>
  Number(/^vec(\d)/.exec(member.type)?.[1] ?? 1);

const fieldSubject = (program: FieldProgram): ScalarPreviewSubject => ({
  slots: program.uniforms.members.flatMap((member) => {
    const base = program.uniforms.values[member.name]!;
    if (components(member) > 1) {
      return (base as readonly number[]).map((value, index) =>
        slot({
          name: `${member.name}[${String(index)}]`,
          pointer: `${member.pointer}/${String(index)}`,
          scale: member.scale,
          base: value,
        }),
      );
    }
    return [
      slot({
        name: member.name,
        pointer: member.pointer,
        scale: member.scale,
        base: Number(base),
      }),
    ];
  }),
});

/** The field's parameters as slot pointers and numbers; a value its member's type refuses becomes `NaN`. */
const fieldChanges = (program: FieldProgram, parameters: Record<string, unknown>): Record<string, unknown> => {
  const changed: Record<string, unknown> = {};
  for (const [pointer, value] of Object.entries(parameters)) {
    const member = program.uniforms.members.find((entry) => entry.pointer === pointer);
    const count = member ? components(member) : 1;
    if (!member) {
      changed[pointer] = value;
    } else if (count > 1) {
      const fits =
        Array.isArray(value) &&
        value.length === count &&
        value.every((entry) => typeof entry === 'number' && Number.isFinite(entry));
      if (fits) {
        for (const [index, entry] of (value as number[]).entries()) {
          changed[`${pointer}/${String(index)}`] = entry;
        }
      } else {
        changed[pointer] = Number.NaN;
      }
    } else if (member.type === 'bool') {
      changed[pointer] = typeof value === 'boolean' ? Number(value) : Number.NaN;
    } else if (member.type === 'i32' || member.type === 'u32') {
      const scaled = typeof value === 'number' ? value * member.scale : Number.NaN;
      changed[pointer] = Number.isInteger(scaled) && (member.type === 'i32' || scaled >= 0) ? value : Number.NaN;
    } else {
      changed[pointer] = value;
    }
  }
  return changed;
};

const viaScalar = (program: FieldProgram, parameters: Record<string, unknown>): FieldPreviewPlan => {
  const plan = planPreview(fieldSubject(program), fieldChanges(program, parameters));
  if (plan.lane === 'kernel') {
    const pointers = new Set(program.uniforms.members.map((member) => member.pointer));
    return {
      lane: 'evaluate',
      structural: [
        ...new Set(
          plan.causes.flatMap((cause) =>
            'pointer' in cause
              ? [pointers.has(cause.pointer) ? cause.pointer : cause.pointer.replace(/\/\d+$/, '')]
              : [],
          ),
        ),
      ],
    };
  }
  const values: Record<string, FieldUniformValue> = {};
  let index = 0;
  for (const member of program.uniforms.members) {
    const count = components(member);
    const read = [...plan.slots.subarray(index, index + count)];
    index += count;
    values[member.name] = member.type === 'bool' ? read[0] === 1 : count > 1 ? read : read[0]!;
  }
  return { lane: 'uniforms', values };
};

const fieldProgram = (
  members: ReadonlyArray<Record<string, unknown>>,
  values: Record<string, FieldUniformValue>,
): FieldProgram =>
  ({
    version: 0,
    requires: [],
    module: { code: '', entries: { field: 'm_field' }, hash: '' },
    uniforms: { members, byteLength: 32, values, hash: '' },
  }) as unknown as FieldProgram;

describe('planFieldPreview as a case of planPreview', () => {
  const mixed = fieldProgram(
    [
      {
        name: 'm_scale',
        type: 'f32',
        offset: 0,
        size: 4,
        pointer: '/scale',
        scale: 10,
      },
      {
        name: 'm_count',
        type: 'u32',
        offset: 4,
        size: 4,
        pointer: '/count',
        scale: 1,
      },
      {
        name: 'm_round',
        type: 'bool',
        offset: 8,
        size: 4,
        pointer: '/round',
        scale: 1,
      },
      {
        name: 'm_offset',
        type: 'vec3f',
        offset: 16,
        size: 12,
        pointer: '/offset',
        scale: 1,
      },
    ],
    { m_scale: 20, m_count: 3, m_round: true, m_offset: [1, 2, 3] },
  );

  it.each([
    ['every slot written', { '/scale': 2.5, '/count': 4, '/round': false, '/offset': [0, 0, 1] }],
    ['nothing changed', {}],
    ['a parameter with no slot', { '/holes': 3 }],
    ['unit-bearing text', { '/scale': '20 in' }],
    ['a fraction for a u32 slot', { '/count': 2.5 }],
    ['a negative value for a u32 slot', { '/count': -1 }],
    ['a number for a bool slot', { '/round': 1 }],
    ['a non-finite number', { '/scale': Number.NaN }],
    ['a short vector', { '/offset': [0, 1] }],
  ])('should answer as planFieldPreview for %s', (_name, parameters) => {
    expect(viaScalar(mixed, parameters)).toEqual(planFieldPreview(mixed, parameters));
  });
});
