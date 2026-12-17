/* eslint-disable @typescript-eslint/naming-convention -- object keys here are WGSL slot names and JSON pointers. */
import { planFieldPreview } from '@taucad/field-core';
import type { FieldPreviewPlan, FieldProgram, FieldUniformValue } from '@taucad/field-core';
import { describe, expect, it } from 'vitest';
import type { ScalarGuard, ScalarPreviewSubject, ScalarSlot } from '#contract.js';
import { evaluateScalarProgram } from '#evaluate.js';
import { failedScalarGuards, passesScalarGuard, scalarGuardMargins, solveResidualLimit } from '#guard.js';
import { planPreview, scalarSlotValue } from '#plan.js';
import { createScalarProgramBuilder } from '#program.js';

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
  };
};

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
    ['an unknown pointer', { '/holes': 3 }, [{ cause: 'structural', pointer: '/holes', reason: 'no-trace' }]],
    ['unit-bearing text', { '/width': '20 in' }, [{ cause: 'value', pointer: '/width' }]],
    ['a non-finite number', { '/width': Number.NaN }, [{ cause: 'value', pointer: '/width' }]],
  ])('should take the kernel lane for %s', (_name, changed, causes) => {
    expect(planPreview(plate(), changed)).toEqual({ lane: 'kernel', causes });
  });

  it('should take the kernel lane when an output is not finite', () => {
    const builder = createScalarProgramBuilder();
    const reg = builder.emit('sqrt', [builder.slot(0)]);
    const subject: ScalarPreviewSubject = {
      slots: [slot({ name: 'r', base: 4 })],
      program: builder.build(),
      outputs: [{ reg }],
    };
    expect(planPreview(subject, { '/r': -1 })).toEqual({
      lane: 'kernel',
      causes: [{ cause: 'non-finite', output: 0 }],
    });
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
  it('should scale, check domains and read array components', () => {
    expect(scalarSlotValue(slot({ name: 'w', base: 0, scale: 25.4 }), 2)).toBeCloseTo(50.8);
    expect(scalarSlotValue(slot({ name: 'n', base: 0, domain: 'natural' }), -1)).toBeUndefined();
    expect(scalarSlotValue(slot({ name: 'n', base: 0, domain: 'integer' }), -1)).toBe(-1);
    expect(scalarSlotValue(slot({ name: 'n', base: 0, domain: 'integer' }), 1.5)).toBeUndefined();
    expect(scalarSlotValue(slot({ name: 'b', base: 0, domain: 'boolean' }), true)).toBe(1);
    expect(scalarSlotValue(slot({ name: 'b', base: 0, domain: 'boolean' }), 1)).toBeUndefined();
    const y = slot({ name: 'o', base: 0, component: { index: 1, count: 3 } });
    expect(scalarSlotValue(y, [1, 2, 3])).toBe(2);
    expect(scalarSlotValue(y, [1, 2])).toBeUndefined();
    expect(scalarSlotValue(y, [1, 2, Number.NaN])).toBeUndefined();
  });
});

/**
 * `planFieldPreview` as a case of `planPreview`: each uniform member becomes one slot per component, `exact`, with no
 * program. Kept here, not in field-core, until the field program agrees (G2).
 */
const fieldSubject = (program: FieldProgram): ScalarPreviewSubject => ({
  slots: program.uniforms.members.flatMap((member) => {
    const base = program.uniforms.values[member.name]!;
    const domain = {
      f32: 'real',
      i32: 'integer',
      u32: 'natural',
      bool: 'boolean',
    } as const;
    const count = /^vec(\d)/.exec(member.type)?.[1];
    if (count) {
      return (base as readonly number[]).map((value, index) =>
        slot({
          name: `${member.name}[${String(index)}]`,
          pointer: member.pointer,
          scale: member.scale,
          base: value,
          component: { index, count: Number(count) },
        }),
      );
    }
    const kind = member.type as keyof typeof domain;
    return [
      slot({
        name: member.name,
        pointer: member.pointer,
        scale: member.scale,
        base: Number(base),
        domain: domain[kind],
      }),
    ];
  }),
});

const viaScalar = (program: FieldProgram, parameters: Record<string, unknown>): FieldPreviewPlan => {
  const plan = planPreview(fieldSubject(program), parameters);
  if (plan.lane === 'kernel') {
    return {
      lane: 'evaluate',
      structural: plan.causes.flatMap((cause) => ('pointer' in cause ? [cause.pointer] : [])),
    };
  }
  const values: Record<string, FieldUniformValue> = {};
  let index = 0;
  for (const member of program.uniforms.members) {
    const count = Number(/^vec(\d)/.exec(member.type)?.[1] ?? 1);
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
