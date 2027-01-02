import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import type { ScalarGuard, ScalarName, ScalarProgram, ScalarSlot, ScalarStructural } from '@taucad/scalar-core';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { artifactIssueCodes } from '#artifact.js';
import type { ArtifactOutput, ParametricInput, ParametricIssueCode, TracedArtifact } from '#artifact.js';
import { readParametricArtifact } from '#artifact-read.js';
import {
  anchorsCubeInput,
  artifactNegativeCorpus,
  artifactPositiveCorpus,
  tableCubeInput,
  tracedCubeInput,
} from '#artifact.test-support.js';
import type { ArtifactCorpusEntry } from '#artifact.test-support.js';
import { encodeParametricArtifact, writeParametricArtifact } from '#artifact-write.js';
import { faceTableMagic, parametricLimits } from '#constants.js';
import { booleansInput, encode, tableInput, withHeader } from '#synthetic.test-support.js';
import { readFaceTable, validateFaceTable } from '#validate.js';

/** `WRITE_FIXTURES=1` rewrites the committed artifact corpus from the generators. */
const write = process.env['WRITE_FIXTURES'] === '1';
const root = join(import.meta.dirname, 'fixtures', 'artifact');

type ManifestEntry = { name: string; description: string; codes: string[] };
type Manifest = { positive: ManifestEntry[]; negative: ManifestEntry[] };

const codesOf = (bytes: Uint8Array<ArrayBuffer>): string[] => {
  const read = readParametricArtifact(bytes);
  return read.ok ? [] : [...new Set(read.issues.map((issue) => issue.code))];
};
const pathOf = (kind: 'positive' | 'negative', name: string): string => join(root, kind, `${name}.tpa0.gz`);

if (write) {
  const manifest: Manifest = { positive: [], negative: [] };
  for (const [kind, corpus] of [
    ['positive', artifactPositiveCorpus],
    ['negative', artifactNegativeCorpus],
  ] as const) {
    mkdirSync(join(root, kind), { recursive: true });
    for (const entry of corpus) {
      const bytes = entry.bytes();
      writeFileSync(pathOf(kind, entry.name), gzipSync(bytes, { level: 9 }));
      manifest[kind].push({ name: entry.name, description: entry.description, codes: codesOf(bytes) });
    }
  }
  writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(manifest, undefined, 2)}\n`);
}

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as Manifest;

const committed = (kind: 'positive' | 'negative', entry: ArtifactCorpusEntry): Uint8Array<ArrayBuffer> => {
  const path = pathOf(kind, entry.name);
  expect(existsSync(path), `${path} is committed`).toBe(true);
  return new Uint8Array(gunzipSync(readFileSync(path)));
};

const codes = (read: Readonly<{ ok: boolean; issues: ReadonlyArray<{ code: string }> }>): string[] =>
  read.issues.map((issue) => issue.code);

describe('artifact corpus (parametric-v0.md § 11)', () => {
  it('has a negative fixture for every new code', () => {
    const covered = new Set(artifactNegativeCorpus.map((entry) => entry.code));
    const added: readonly ParametricIssueCode[] = [
      ...artifactIssueCodes,
      'PROGRAM_INVALID',
      'PROGRAM_TOO_LARGE',
      'GUARD_INVALID',
      'SLOT_INVALID',
    ];
    expect(added.filter((code) => !covered.has(code))).toEqual([]);
  });

  it('lists every fixture in the manifest', () => {
    expect(manifest.negative.map((entry) => entry.name)).toEqual(artifactNegativeCorpus.map((entry) => entry.name));
    expect(manifest.positive.map((entry) => entry.name)).toEqual(artifactPositiveCorpus.map((entry) => entry.name));
  });

  it.each(artifactNegativeCorpus.map((entry) => [entry.name, entry] as const))('%s', (_, entry) => {
    const bytes = committed('negative', entry);
    expect(bytes).toEqual(entry.bytes());
    const read = readParametricArtifact(bytes, { strict: true });
    expect(read.ok).toBe(false);
    expect(read.issues[0]?.code).toBe(entry.code);
    expect(codesOf(bytes)).toEqual(manifest.negative.find((item) => item.name === entry.name)?.codes);
  });

  it.each(artifactPositiveCorpus.map((entry) => [entry.name, entry] as const))('%s validates strict', (_, entry) => {
    const bytes = committed('positive', entry);
    expect(bytes).toEqual(entry.bytes());
    expect(readParametricArtifact(bytes, { strict: true }).issues).toEqual([]);
  });
});

describe('writeParametricArtifact and readParametricArtifact', () => {
  it('round-trips a traced artifact: program sections, outputs, guards and header fields', () => {
    const input = tracedCubeInput();
    const written = writeParametricArtifact(input);
    expect(written.issues).toEqual([]);
    if (!written.ok) {
      return;
    }
    const bytes = written.value;
    expect(new DataView(bytes.buffer).getUint32(0, true)).toBe(faceTableMagic.artifact);
    const read = readParametricArtifact(bytes, { strict: true });
    expect(read.ok).toBe(true);
    if (!read.ok || read.value.capability !== 'traced') {
      return;
    }
    const artifact = read.value;
    expect([...artifact.program.ops]).toEqual([...input.program.ops]);
    expect([...artifact.program.args]).toEqual([...input.program.args]);
    expect([...artifact.program.constants]).toEqual([...input.program.constants]);
    expect(artifact.outputs).toEqual(input.outputs);
    expect(artifact.guards).toEqual(input.guards);
    expect(artifact.slots).toEqual(input.slots);
    expect(artifact.structural).toEqual(input.structural);
    expect(artifact.checked).toEqual(input.checked);
    expect(artifact.notLifted).toEqual(input.notLifted);
    expect(artifact.producer).toEqual(input.producer);
    expect(artifact.structure).toBe(artifact.table.header.structure);
    // The nested table is the written table: same header fields and the same table body bytes.
    const table = readFaceTable(input.table as Uint8Array<ArrayBuffer>);
    expect(table.ok && artifact.table.header.structure).toBe(table.ok && table.value.header.structure);
    expect(validateFaceTable(artifact.table, { strict: true })).toEqual([]);
    // Program sections follow the table's, outside both blocks, 8-byte aligned, f64 constants viewable in place.
    const program = artifact.table.header.sections.filter((entry) => entry.name.startsWith('program'));
    expect(program.map((entry) => entry.name)).toEqual(['programOps', 'programArgs', 'programConstants']);
    expect(artifact.table.header.sections.every((entry) => entry.offset % 8 === 0)).toBe(true);
    const { surface, lines } = artifact.table.header.blocks;
    const blockEnd = Math.max(surface.offset + surface.length, lines ? lines.offset + lines.length : 0);
    expect(program.every((entry) => entry.offset >= blockEnd)).toBe(true);
  });

  it('round-trips the names, and leaves their section out where there are none', () => {
    const section = (input: ParametricInput) => {
      const written = writeParametricArtifact(input);
      const read = readParametricArtifact(written.ok ? written.value : new Uint8Array());
      expect(read.issues).toEqual([]);
      return read.ok
        ? [read.value.names, read.value.table.header.sections.some((entry) => entry.name === 'names')]
        : undefined;
    };
    const names: ScalarName[] = [
      { name: 'given', reg: 2 },
      { name: 'turn', reg: 4, angle: 2, branch: 3 },
    ];
    expect(section({ ...tracedCubeInput(), names })).toEqual([names, true]);
    const { names: none, ...nameless } = tracedCubeInput();
    expect(section(tracedCubeInput())).toEqual([none, true]);
    expect(section(nameless)).toEqual([undefined, false]);
  });

  it.each([
    ['an unknown kind', 0, 3],
    ['a word after the registers of a given number', 2, 1],
  ])('refuses a name with %s', (_name, word, value) => {
    const bytes = encodeParametricArtifact({ ...tracedCubeInput(), names: [{ name: 'given', reg: 2 }] });
    // The names are the last section, one record of 32 bytes.
    new DataView(bytes.buffer).setUint32(bytes.byteLength - 32 + word * 4, value, true);
    expect(codes(readParametricArtifact(bytes))).toEqual(['PROGRAM_INVALID']);
  });

  it('writes capability table and anchors with no program sections', () => {
    for (const input of [tableCubeInput(), anchorsCubeInput()]) {
      const written = writeParametricArtifact(input);
      expect(written.issues).toEqual([]);
      const read = readParametricArtifact(written.ok ? written.value : new Uint8Array());
      expect(read.ok && read.value.capability).toBe(input.capability);
      expect(read.ok && read.value.program).toBeUndefined();
      expect(
        read.ok && read.value.table.header.sections.some((entry) => entry.part === -1 && entry.name === 'outputs'),
      ).toBe(false);
    }
  });

  it('returns the issues of an artifact it would not emit (PA-1 Q6)', () => {
    const input = { ...tracedCubeInput(), guards: [{ reg: 99, margin: 1e-4, source: 'rule', slots: [0] }] as const };
    const written = writeParametricArtifact(input);
    expect(codes(written)).toEqual(['GUARD_INVALID']);
  });

  it('refuses a table that does not validate strict before it lays out the artifact', () => {
    const table = encode(tableInput());
    table[16] = 0x21;
    expect(writeParametricArtifact({ ...tableCubeInput(), table }).ok).toBe(false);
  });

  it('keeps TFT1 and TPA0 apart', () => {
    const table = encode(tableInput());
    expect(codes(readParametricArtifact(table))).toEqual(['ARTIFACT_FORMAT_UNSUPPORTED']);
    const artifact = encodeParametricArtifact(tracedCubeInput());
    expect(codes(readFaceTable(artifact))).toEqual(['TABLE_MAGIC_INVALID']);
  });

  it.each([
    ['a capability table artifact with a booleans sidecar', { ...tableCubeInput(), table: encode(booleansInput()) }],
    ['a traced artifact without checked', { ...tracedCubeInput(), checked: undefined }],
    [
      'a slot level above capability anchors',
      {
        ...anchorsCubeInput(),
        slots: [{ name: 'w', pointer: '/w', scale: 1, base: 1, level: 'exact', reason: 'lifted' }],
      },
    ],
    [
      'a capability table slot whose reason is not a table reason',
      {
        ...tableCubeInput(),
        slots: [{ name: 'w', pointer: '/w', scale: 1, base: 1, level: 'structural', reason: 'text' }],
      },
    ],
  ] as const)('refuses %s with ARTIFACT_CAPABILITY_INVALID', (_name, input) => {
    expect(codes(readParametricArtifact(encodeParametricArtifact(input as unknown as ParametricInput)))).toEqual([
      'ARTIFACT_CAPABILITY_INVALID',
    ]);
  });

  it.each([
    ['a zero scale', { scale: 0 }],
    ['a non-finite base', { base: Number.NaN }],
    ['an unknown level', { level: 'approximate' }],
    ['a pointer that is not a JSON pointer', { pointer: 'width' }],
    ['an interval with its low above its high', { interval: [2, 1] }],
  ] as const)('refuses a slot with %s (SLOT_INVALID)', (_name, change) => {
    const input = tracedCubeInput();
    const bytes = encodeParametricArtifact({
      ...input,
      slots: [{ ...input.slots[0]!, ...change }],
    } as unknown as ParametricInput);
    expect(codes(readParametricArtifact(bytes))).toEqual(['SLOT_INVALID']);
  });

  it.each([
    [
      'an angle flag on an instance component',
      { reg: 0, instance: 0, component: 9, angle: true },
      'OUTPUT_TARGET_INVALID',
    ],
    ['a component above 11', { reg: 0, instance: 0, component: 12 }, 'OUTPUT_TARGET_INVALID'],
    ['an instance out of range', { reg: 0, instance: 4, component: 9 }, 'ARTIFACT_STRUCTURE_MISMATCH'],
    ['a word past the section', { reg: 0, part: 0, section: 'curves', word: 10_000 }, 'ARTIFACT_STRUCTURE_MISMATCH'],
    ['a line header word', { reg: 0, part: 0, section: 'curves', word: 8 }, 'OUTPUT_TARGET_INVALID'],
    ['a register past the program', { reg: 40, part: 0, section: 'faces', word: 7 }, 'PROGRAM_INVALID'],
  ] as const)('refuses an output with %s', (_name, output, code) => {
    const bytes = encodeParametricArtifact({ ...tracedCubeInput(), outputs: [output as unknown as ArtifactOutput] });
    expect(codes(readParametricArtifact(bytes))).toEqual([code]);
  });

  it('accepts every float word of a line and every trim pole word, and refuses a frame-only offsetOf base word', () => {
    const outputs: ArtifactOutput[] = [1, 2, 3, 4].map((within) => ({
      reg: 0,
      part: 0,
      section: 'curves',
      word: 8 + within,
    }));
    expect(codes(readParametricArtifact(encodeParametricArtifact({ ...tracedCubeInput(), outputs })))).toEqual([]);
    const reserved: ArtifactOutput = { reg: 0, part: 0, section: 'curves', word: 13 };
    expect(
      codes(readParametricArtifact(encodeParametricArtifact({ ...tracedCubeInput(), outputs: [reserved] }))),
    ).toEqual(['OUTPUT_TARGET_INVALID']);
  });

  it('refuses guard names that do not match the guards, and an unknown guard source', () => {
    const bytes = encodeParametricArtifact(tracedCubeInput());
    const header = JSON.parse(
      new TextDecoder().decode(bytes.subarray(16, new DataView(bytes.buffer).getUint32(12, true))),
    ) as { guardNames?: string[] };
    expect(header.guardNames).toEqual(['width-positive']);
    const twoNames = withHeader(bytes, (mutable) => {
      (mutable as Record<string, unknown>)['guardNames'] = ['a', 'b'];
    });
    expect(codes(readParametricArtifact(twoNames))).toEqual(['GUARD_INVALID']);
    const unknown = { ...tracedCubeInput(), guards: [{ reg: 4, margin: 1e-4, source: 'hand', slots: [0] }] };
    expect(codes(readParametricArtifact(encodeParametricArtifact(unknown as unknown as ParametricInput)))).toEqual([
      'GUARD_INVALID',
    ]);
  });

  it.each([
    ['a later face-table version with TABLE_VERSION_UNSUPPORTED', 'tau.face-table/2', 'TABLE_VERSION_UNSUPPORTED'],
    ['another format with TABLE_HEADER_INVALID', 'tau.mesh/1', 'TABLE_HEADER_INVALID'],
  ] as const)('refuses a nested table format that is not tau.face-table/1: %s', (_name, format, code) => {
    const bytes = withHeader(encodeParametricArtifact(tracedCubeInput()), (mutable) => {
      ((mutable as Record<string, unknown>)['table'] as Record<string, unknown>)['format'] = format;
    });
    expect(codes(readParametricArtifact(bytes))).toEqual([code]);
  });

  it('refuses guard slot lists that together reference more entries than guardSlots holds', () => {
    const input = tracedCubeInput();
    const [guard] = input.guards;
    const bytes = encodeParametricArtifact({ ...input, guards: [guard!, { ...guard!, slots: [] }] });
    expect(codes(readParametricArtifact(bytes))).toEqual([]);
    const header = JSON.parse(
      new TextDecoder().decode(bytes.subarray(16, new DataView(bytes.buffer).getUint32(12, true))),
    ) as { table: { sections: Array<{ name: string; offset: number }> } };
    const records = header.table.sections.find((entry) => entry.name === 'guards')!;
    const at = new DataView(bytes.buffer).getUint32(12, true) + records.offset + 24;
    // The second guard now also lists slot entry 0: each list is in range, together they list 2 of 1.
    new DataView(bytes.buffer).setUint32(at + 8, 0, true);
    new DataView(bytes.buffer).setUint32(at + 12, 1, true);
    const read = readParametricArtifact(bytes);
    expect(codes(read)).toEqual(['GUARD_INVALID']);
    expect(read.issues[0]?.message).toMatch(/guard slot lists of 2 entries/v);
  });

  it.each([
    ['a negative part', { outputs: [{ reg: 0, part: -1, section: 'faces', word: 8 }] }, 'OUTPUT_TARGET_INVALID'],
    ['a fractional word', { outputs: [{ reg: 0, part: 0, section: 'faces', word: 7.5 }] }, 'OUTPUT_TARGET_INVALID'],
    ['an instance past u32', { outputs: [{ reg: 0, instance: 2 ** 32, component: 9 }] }, 'OUTPUT_TARGET_INVALID'],
    [
      'a guard slot past u32',
      { guards: [{ reg: 4, margin: 1e-4, source: 'rule', slots: [2 ** 32] }] },
      'GUARD_INVALID',
    ],
    ['a fractional register of a name', { names: [{ name: 'given', reg: 1.5 }] }, 'PROGRAM_INVALID'],
  ] as const)('refuses to write %s before encoding it', (_name, change, code) => {
    const written = writeParametricArtifact({ ...tracedCubeInput(), ...change } as unknown as ParametricInput);
    expect(codes(written)).toEqual([code]);
  });

  it('refuses program sections over 8 MiB with PROGRAM_TOO_LARGE before reading them', () => {
    const count = parametricLimits.programSectionBytes / 8 + 1;
    const program: ScalarProgram = {
      ops: Uint8Array.of(0),
      args: Uint32Array.of(0),
      constants: new Float64Array(count),
    };
    const bytes = encodeParametricArtifact({
      ...tracedCubeInput(),
      program,
      outputs: [{ reg: 0, part: 0, section: 'faces', word: 8 }],
      guards: [],
    });
    const read = readParametricArtifact(bytes);
    expect(codes(read)).toEqual(['PROGRAM_TOO_LARGE']);
    expect(read.issues[0]?.message).toMatch(/program sections/v);
  });
});

/** W32's `LiftedArtifact` as shipped on `claude/brep-lift-core` (fac989244d), restated for the type test (PA-2 § 3). */
type LiftedArtifactShape = Readonly<{
  capability: 'traced';
  structure: string;
  slots: readonly ScalarSlot[];
  structural: readonly ScalarStructural[];
  program: ScalarProgram;
  outputs: ReadonlyArray<
    Readonly<{
      reg: number;
      part: number;
      section: 'faces' | 'surfaces' | 'curves' | 'trimPoles';
      word: number;
      angle?: true;
    }>
  >;
  guards: readonly ScalarGuard[];
  solves?: ReadonlyArray<Readonly<{ kind: 'gauss-newton'; iterations: number; vertices: number; seed: 'base-vertex' }>>;
  checked: Readonly<{ base: Readonly<{ maxWordError: number; words: number }> }>;
  notLifted: Readonly<Record<string, number>>;
}>;

describe('TracedArtifact', () => {
  it("takes the lift's artifact as its program fields (PA-2 § 3)", () => {
    expectTypeOf<LiftedArtifactShape>().toExtend<Omit<TracedArtifact, 'table' | 'producer' | 'format'>>();
  });
});
