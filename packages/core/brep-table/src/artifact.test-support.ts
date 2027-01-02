/**
 * Synthetic parametric artifacts for tests: a traced cube whose width slot drives two table words and an instance
 * translation, and the artifact corpus (one negative a new code, parametric-v0.md § 11) built from it.
 */

import { createScalarProgramBuilder } from '@taucad/scalar-core';
import type { ScalarName, ScalarProgram } from '@taucad/scalar-core';

import type { ParametricInput, ParametricIssueCode, TracedArtifact } from '#artifact.js';
import { encodeParametricArtifact } from '#artifact-write.js';
import { encode, tableInput, withHeader } from '#synthetic.test-support.js';

/** The traced cube's input, the table bytes included. */
export type TracedInput = ParametricInput<TracedArtifact>;

/**
 * A traced cube: slot 0 is `/width` (base 10); the program writes face 0's `u1` (faces word 8), face 1's origin `z`
 * (surfaces word 14, the second plane record's word 2) and instance 0's translation `x` (component 9, width − 10),
 * guarded by `width − 1 > 1e-4`.
 *
 * @returns The input.
 */
export function tracedCubeInput(): TracedInput {
  const builder = createScalarProgramBuilder();
  const width = builder.slot(0);
  const shift = builder.emit('sub', [width, builder.constant(10)]);
  const positive = builder.emit('sub', [width, builder.constant(1)]);
  return {
    format: 'tau.parametric/0',
    producer: { kernel: 'synthetic', kernelVersion: '1', tracer: 'tests', lift: 'tests' },
    capability: 'traced',
    table: encode(tableInput()),
    slots: [{ name: 'width', pointer: '/width', scale: 1, base: 10, level: 'exact', reason: 'lifted' }],
    structural: [{ pointer: '/label', reason: 'text' }],
    program: builder.build(),
    outputs: [
      { reg: width, part: 0, section: 'faces', word: 8 },
      { reg: width, part: 0, section: 'surfaces', word: 14 },
      { reg: shift, instance: 0, component: 9 },
    ],
    guards: [{ reg: positive, margin: 1e-4, source: 'rule', slots: [0], name: 'width-positive' }],
    names: [],
    checked: { base: { maxWordError: 0, words: 3 } },
    notLifted: { 'no-rule': 2 },
  };
}

/** The cube at capability `table`: `/width` structural with `no-trace`. */
export const tableCubeInput = (): ParametricInput => ({
  format: 'tau.parametric/0',
  producer: { kernel: 'synthetic', kernelVersion: '1' },
  capability: 'table',
  table: encode(tableInput()),
  slots: [{ name: 'width', pointer: '/width', scale: 1, base: 10, level: 'structural', reason: 'no-trace' }],
  structural: [],
});

/** The cube at capability `anchors`: `/width` first-order with `anchors`. */
export const anchorsCubeInput = (): ParametricInput => ({
  format: 'tau.parametric/0',
  producer: { kernel: 'synthetic', kernelVersion: '1' },
  capability: 'anchors',
  table: encode(tableInput()),
  slots: [{ name: 'width', pointer: '/width', scale: 1, base: 10, level: 'first-order', reason: 'anchors' }],
  structural: [],
});

/** A committed artifact fixture: its name, what it shows, its bytes and its first issue's code (none when valid). */
export type ArtifactCorpusEntry = Readonly<{
  name: string;
  description: string;
  bytes: () => Uint8Array<ArrayBuffer>;
  code: ParametricIssueCode | undefined;
}>;

const traced = (change: (input: Record<string, unknown>) => void): Uint8Array<ArrayBuffer> => {
  const input: Record<string, unknown> = { ...tracedCubeInput() };
  change(input);
  return encodeParametricArtifact(input as TracedInput);
};

/** A program of `count` `const 0` instructions, which hash-consing would have folded into one. */
const constants = (count: number): ScalarProgram => ({
  ops: new Uint8Array(count),
  args: new Uint32Array(count),
  constants: Float64Array.of(0),
});

/** One name of each kind, over the registers of a program of ten. */
const oneOfEach = (input: Record<string, unknown>): void => {
  input['program'] = constants(10);
  input['names'] = [
    { name: 'given', reg: 0 },
    { name: 'turn', reg: 3, angle: 1, branch: 4 },
    { name: 'solved', point: [5, 6, 7], limit: 2, residual: 8, isolation: 9, equations: 4 },
  ] satisfies ScalarName[];
};

/** Valid artifacts, one a capability, and a traced one with names. */
export const artifactPositiveCorpus: readonly ArtifactCorpusEntry[] = [
  {
    name: 'traced-cube',
    description: 'A traced cube: one slot, three outputs (face box word, frame word, instance translation), one guard',
    bytes: () => encodeParametricArtifact(tracedCubeInput()),
    code: undefined,
  },
  {
    name: 'traced-names',
    description: 'A traced cube with the optional names section: a given number, an angle and a solved point',
    bytes: () => traced(oneOfEach),
    code: undefined,
  },
  {
    name: 'table-cube',
    description: 'The cube at capability table: the width slot structural with no-trace, no program sections',
    bytes: () => encodeParametricArtifact(tableCubeInput()),
    code: undefined,
  },
  {
    name: 'anchors-cube',
    description: 'The cube at capability anchors: the width slot first-order with anchors',
    bytes: () => encodeParametricArtifact(anchorsCubeInput()),
    code: undefined,
  },
];

/** One negative a code parametric-v0.md § 11 adds to the table's. */
export const artifactNegativeCorpus: readonly ArtifactCorpusEntry[] = [
  {
    name: 'format-unsupported',
    description: 'The traced cube with format tau.parametric/1',
    code: 'ARTIFACT_FORMAT_UNSUPPORTED',
    bytes: () =>
      withHeader(encodeParametricArtifact(tracedCubeInput()), (header) => {
        (header as Record<string, unknown>)['format'] = 'tau.parametric/1';
      }),
  },
  {
    name: 'capability-invalid',
    description: 'The traced cube labelled capability anchors, which must not carry a program',
    code: 'ARTIFACT_CAPABILITY_INVALID',
    bytes: () =>
      traced((input) => {
        input['capability'] = 'anchors';
        input['slots'] = [
          { name: 'width', pointer: '/width', scale: 1, base: 10, level: 'first-order', reason: 'anchors' },
        ];
      }),
  },
  {
    name: 'structure-mismatch',
    description: 'An output addresses part 1 of a one-part table',
    code: 'ARTIFACT_STRUCTURE_MISMATCH',
    bytes: () =>
      traced((input) => {
        input['outputs'] = [{ reg: 0, part: 1, section: 'faces', word: 8 }];
      }),
  },
  {
    name: 'output-target-invalid',
    description: "An output writes faces word 3, face 0's loop count",
    code: 'OUTPUT_TARGET_INVALID',
    bytes: () =>
      traced((input) => {
        input['outputs'] = [{ reg: 0, part: 0, section: 'faces', word: 3 }];
      }),
  },
  {
    name: 'output-duplicate',
    description: 'Two outputs write faces word 8 of part 0',
    code: 'OUTPUT_DUPLICATE',
    bytes: () =>
      traced((input) => {
        input['outputs'] = [
          { reg: 0, part: 0, section: 'faces', word: 8 },
          { reg: 1, part: 0, section: 'faces', word: 8 },
        ];
      }),
  },
  {
    name: 'slot-reason-unknown',
    description: "The width slot's reason is guessed",
    code: 'SLOT_REASON_UNKNOWN',
    bytes: () =>
      traced((input) => {
        input['slots'] = [{ name: 'width', pointer: '/width', scale: 1, base: 10, level: 'exact', reason: 'guessed' }];
      }),
  },
  {
    name: 'slot-invalid',
    description: 'The structural entry repeats the slot pointer /width',
    code: 'SLOT_INVALID',
    bytes: () =>
      traced((input) => {
        input['structural'] = [{ pointer: '/width', reason: 'text' }];
      }),
  },
  {
    name: 'program-invalid',
    description: 'Instruction 1 (add) reads register 1, which it writes',
    code: 'PROGRAM_INVALID',
    bytes: () =>
      traced((input) => {
        input['program'] = { ops: Uint8Array.of(1, 2), args: Uint32Array.of(0, 0, 1), constants: new Float64Array(0) };
        input['outputs'] = [{ reg: 0, part: 0, section: 'faces', word: 8 }];
        input['guards'] = [];
      }),
  },
  {
    name: 'names-invalid',
    description: 'A name of register 10 of 10',
    code: 'PROGRAM_INVALID',
    bytes: () =>
      traced((input) => {
        oneOfEach(input);
        input['names'] = [{ name: 'given', reg: 10 }];
      }),
  },
  {
    name: 'program-too-large',
    description: '262,145 instructions, one over scalarProgramLimits.instructions',
    code: 'PROGRAM_TOO_LARGE',
    bytes: () =>
      traced((input) => {
        input['program'] = constants(262_145);
        input['outputs'] = [{ reg: 0, part: 0, section: 'faces', word: 8 }];
        input['guards'] = [{ reg: 0, margin: 1e-4, source: 'rule', slots: [0] }];
      }),
  },
  {
    name: 'guard-invalid',
    description: 'A rule guard with margin 1e-5, below its source default of 1e-4',
    code: 'GUARD_INVALID',
    bytes: () =>
      traced((input) => {
        input['guards'] = [{ reg: 2, margin: 1e-5, source: 'rule', slots: [0] }];
      }),
  },
];
