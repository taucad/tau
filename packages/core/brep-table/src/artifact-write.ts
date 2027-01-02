/**
 * `writeParametricArtifact`: lays out a `TPA0` container (parametric-v0.md § 2) around a `TFT1` table the writer of
 * this package wrote, appends the program sections after the table's sections, outside both blocks, and validates what
 * it added before it returns it (PA-1 Q6: a producer never emits an artifact the validator refuses). The table is read
 * at most once: its records are not checked again inside the artifact, which holds them unchanged.
 */

import { validateScalarNames } from '@taucad/scalar-core';
import type { ScalarName } from '@taucad/scalar-core';
import { artifactRule, guardSources, nameKinds, outputBits, outputSections } from '#artifact.js';
import type { ArtifactOutput, ParametricInput, ParametricIssueCode } from '#artifact.js';
import { readArtifactSteps } from '#artifact-read.js';
import { faceTableMagic, parametricFormat, prefixBytes, prefixVersion, sectionInfo } from '#constants.js';
import type { ProgramSection } from '#constants.js';
import type { SectionEntry } from '#header.js';
import { toRead } from '#issues.js';
import type { ContractIssue, Read } from '#issues.js';
import { finish } from '#steps.js';
import type { Steps } from '#steps.js';
import type { FaceTable } from '#table.js';
import { readFaceTable, validateFaceTable } from '#validate.js';

const align8 = (value: number): number => Math.ceil(value / 8) * 8;

const bytesOf = (view: ArrayBufferView): Uint8Array<ArrayBuffer> =>
  new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer);

/**
 * Options of the artifact writer.
 *
 * @public
 */
export type WriteArtifactOptions = Readonly<{
  /**
   * The input's table holds the words this package's writer validated in this process, and nothing wrote into them
   * since: its records are not checked again. Never for a table from a store or a wire, or one a host edited.
   */
  trusted?: boolean;
}>;

/** A traced input's fields, read loosely so the unchecked encoder can lay out what a negative fixture needs. */
type LooseInput = Readonly<Record<string, unknown>> & Readonly<{ table: Uint8Array<ArrayBuffer> | FaceTable }>;

/** The table to write: bytes are read strict, and a table is checked again unless the caller vouches for its words. */
const tableOf = (table: LooseInput['table'], { trusted = false }: WriteArtifactOptions = {}): Read<FaceTable> => {
  if (table instanceof Uint8Array) {
    return readFaceTable(table, { strict: true });
  }
  return toRead(table, trusted ? [] : validateFaceTable(table, { strict: true }));
};

/**
 * Encodes outputs as 4 `u32` words each (parametric-v0.md § 5).
 *
 * @param outputs - The outputs.
 * @returns The `outputs` section.
 */
export function encodeOutputs(outputs: readonly ArtifactOutput[]): Uint32Array {
  const words = new Uint32Array(outputs.length * 4);
  for (const [index, output] of outputs.entries()) {
    const at = index * 4;
    words[at] = output.reg;
    if (output.instance === undefined) {
      const section = outputSections.indexOf(output.section);
      // oxlint-disable-next-line no-bitwise -- Word 1 packs the target, the angle flag and the section code.
      words[at + 1] = (output.angle ? outputBits.angle : 0) | (section << outputBits.sectionShift);
      words[at + 2] = output.part;
      words[at + 3] = output.word;
    } else {
      // An instance target carries no angle; a loose input that sets one is encoded as given, for the validator to refuse.
      // oxlint-disable-next-line no-bitwise -- Target 1 and the angle flag.
      words[at + 1] = 1 | ((output.angle as boolean | undefined) ? outputBits.angle : 0);
      words[at + 2] = output.instance;
      words[at + 3] = output.component;
    }
  }
  return words;
}

/**
 * Encodes guards as 24-byte records with their slot lists (parametric-v0.md § 6).
 *
 * @param guards - The guards.
 * @returns The `guards` and `guardSlots` sections.
 */
export function encodeGuards(
  guards: ReadonlyArray<Readonly<{ reg: number; source: string; margin: number; slots: readonly number[] }>>,
): { guards: Uint8Array<ArrayBuffer>; guardSlots: Uint32Array } {
  const records = new Uint8Array(guards.length * 24);
  const view = new DataView(records.buffer);
  const slots: number[] = [];
  for (const [index, guard] of guards.entries()) {
    const at = index * 24;
    view.setUint32(at, guard.reg, true);
    const source = (guardSources as readonly string[]).indexOf(guard.source);
    // An unknown source is encoded as 2^32 − 1, for the validator to refuse.
    view.setUint32(at + 4, source === -1 ? 0xff_ff_ff_ff : source, true);
    view.setUint32(at + 8, slots.length, true);
    view.setUint32(at + 12, guard.slots.length, true);
    view.setFloat64(at + 16, guard.margin, true);
    for (const slot of guard.slots) {
      slots.push(slot);
    }
  }
  return { guards: records, guardSlots: Uint32Array.from(slots) };
}

/**
 * Encodes names as records of 8 `u32` words: the kind, its registers, and zeros.
 *
 * @param names - The names.
 * @returns The `names` section.
 */
export function encodeNames(names: readonly ScalarName[]): Uint32Array {
  const words = new Uint32Array(names.length * 8);
  for (const [index, name] of names.entries()) {
    const registers =
      name.name === 'solved'
        ? [...name.point, name.limit, name.residual, name.isolation, name.equations]
        : name.name === 'turn'
          ? [name.reg, name.angle, name.branch]
          : [name.reg];
    words.set([nameKinds.indexOf(name.name), ...registers], index * 8);
  }
  return words;
}

/**
 * Lays out a `TPA0` container without validating it: what `writeParametricArtifact` writes before its check. For
 * tests that need an artifact the validator refuses. The table must read as a `TFT1` table.
 *
 * @param input - The artifact; fields are written as given.
 * @returns The container bytes.
 */
export function encodeParametricArtifact(input: ParametricInput | LooseInput): Uint8Array<ArrayBuffer> {
  return finish(encodeSteps(input));
}

/** Bytes of the table copied between yields. */
const copyChunk = 2 ** 20;

// oxlint-disable-next-line max-lines-per-function -- The container is laid out in § 2 order.
function* encodeSteps(input: ParametricInput | LooseInput): Steps<Uint8Array<ArrayBuffer>> {
  const loose = input as LooseInput;
  const read = tableOf(loose.table, { trusted: true });
  if (!read.ok) {
    throw new TypeError(`The artifact's table does not read: ${read.issues[0].code} ${read.issues[0].message}`);
  }
  const table = read.value;
  const tableBody = table.bytes.subarray(table.bodyOffset);
  const program = loose['program'] as
    | Readonly<{ ops: Uint8Array<ArrayBuffer>; args: Uint32Array; constants: Float64Array }>
    | undefined;
  const sectionBytes: Array<[ProgramSection, Uint8Array<ArrayBuffer>]> = [];
  if (program) {
    const guards = encodeGuards((loose['guards'] ?? []) as Parameters<typeof encodeGuards>[0]);
    sectionBytes.push(
      ['programOps', bytesOf(program.ops)],
      ['programArgs', bytesOf(program.args)],
      ['programConstants', bytesOf(program.constants)],
      ['outputs', bytesOf(encodeOutputs((loose['outputs'] ?? []) as readonly ArtifactOutput[]))],
      ['guards', guards.guards],
      ['guardSlots', bytesOf(guards.guardSlots)],
    );
    if (loose['names'] !== undefined) {
      sectionBytes.push(['names', bytesOf(encodeNames(loose['names'] as readonly ScalarName[]))]);
    }
  }
  let cursor = tableBody.byteLength;
  const placed: Array<{ entry: SectionEntry; bytes: Uint8Array<ArrayBuffer> }> = sectionBytes.map(([name, bytes]) => {
    cursor = align8(cursor);
    const entry: SectionEntry = {
      name,
      part: -1,
      offset: cursor,
      length: bytes.byteLength,
      element: sectionInfo[name].element,
    };
    cursor += bytes.byteLength;
    return { entry, bytes };
  });
  const guardList = (loose['guards'] ?? []) as ReadonlyArray<Readonly<{ name?: string }>>;
  const named = guardList.some((guard) => guard.name !== undefined);
  const header = {
    format: loose['format'] ?? parametricFormat,
    producer: loose['producer'],
    capability: loose['capability'],
    structure: loose['structure'] ?? table.header.structure,
    table: { ...table.header, sections: [...table.header.sections, ...placed.map(({ entry }) => entry)] },
    slots: loose['slots'],
    structural: loose['structural'],
    ...(program
      ? {
          program: {
            instructions: program.ops.length,
            constants: program.constants.length,
            registers: program.ops.length,
          },
        }
      : {}),
    ...(named ? { guardNames: guardList.map((guard) => guard.name ?? '') } : {}),
    ...(loose['solves'] === undefined ? {} : { solves: loose['solves'] }),
    ...(loose['checked'] === undefined ? {} : { checked: loose['checked'] }),
    ...(loose['notLifted'] === undefined ? {} : { notLifted: loose['notLifted'] }),
  };
  yield;
  const json = new TextEncoder().encode(JSON.stringify(header));
  const bodyOffset = align8(prefixBytes + json.byteLength);
  const out = new Uint8Array(bodyOffset + cursor);
  const view = new DataView(out.buffer);
  view.setUint32(0, faceTableMagic.artifact, true);
  view.setUint32(4, prefixVersion, true);
  view.setUint32(8, bodyOffset - prefixBytes, true);
  view.setUint32(12, bodyOffset, true);
  out.fill(0x20, prefixBytes, bodyOffset);
  out.set(json, prefixBytes);
  for (let at = 0; at < tableBody.byteLength; at += copyChunk) {
    out.set(tableBody.subarray(at, at + copyChunk), bodyOffset + at);
    yield;
  }
  for (const { entry, bytes } of placed) {
    out.set(bytes, bodyOffset + entry.offset);
  }
  return out;
}

const isWord = (value: unknown): boolean =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 0xff_ff_ff_ff;

/** Output, guard and name fields the binary records hold as `u32`, checked before they are encoded (a `u32` store wraps). */
const fieldIssues = (input: ParametricInput): Array<ContractIssue<ParametricIssueCode>> => {
  if (input.capability !== 'traced') {
    return [];
  }
  const issues: Array<ContractIssue<ParametricIssueCode>> = [];
  for (const [index, output] of input.outputs.entries()) {
    const fields =
      output.instance === undefined
        ? { reg: output.reg, part: output.part, word: output.word }
        : { reg: output.reg, instance: output.instance, component: output.component };
    const bad = Object.entries(fields).filter(([, value]) => !isWord(value));
    if (bad.length > 0) {
      issues.push({
        code: 'OUTPUT_TARGET_INVALID',
        rule: artifactRule.outputs,
        message: `output ${index}: ${bad.map(([key, value]) => `${key} ${String(value)}`).join(', ')} is not a u32`,
        section: 'outputs',
        word: index * 4,
      });
    }
  }
  for (const [index, guard] of input.guards.entries()) {
    if (!isWord(guard.reg) || !guard.slots.every((slot) => isWord(slot))) {
      issues.push({
        code: 'GUARD_INVALID',
        rule: artifactRule.guards,
        message: `guard ${index}: register or slot is not a u32`,
        section: 'guards',
        word: index * 6,
      });
    }
  }
  for (const { code, message } of validateScalarNames(input.names ?? [], input.program.ops.length)) {
    issues.push({ code, rule: artifactRule.program, message, section: 'names' });
  }
  return issues;
};

/**
 * Writes a `TPA0` parametric artifact around a `TFT1` table from `writeFaceTable`, then validates what it added: the
 * header, the slots, the program, its outputs and its guards. The table is checked strict, unless `trusted` says its
 * words were checked before. The artifact's `structure` is the table's. A traced artifact's
 * program, outputs and guards become the program sections; guard names become the header's `guardNames`.
 *
 * @param input - The artifact and its table.
 * @param options - Writer options.
 * @returns The container bytes, or the issues the written artifact fails with.
 * @public
 */
export function writeParametricArtifact(
  input: ParametricInput,
  options: WriteArtifactOptions = {},
): Read<Uint8Array<ArrayBuffer>, ParametricIssueCode> {
  return finish(writeParametricArtifactSteps(input, options));
}

/**
 * {@link writeParametricArtifact} in steps, for a producer whose thread must stay responsive: each `next()` does a
 * small piece of the work and the last one returns the result. A table that is not `trusted` is checked in one piece.
 *
 * @param input - The artifact and its table.
 * @param options - Writer options.
 * @returns The steps.
 * @public
 */
export function* writeParametricArtifactSteps(
  input: ParametricInput,
  options: WriteArtifactOptions = {},
): Generator<undefined, Read<Uint8Array<ArrayBuffer>, ParametricIssueCode>> {
  const table = tableOf(input.table, options);
  if (!table.ok) {
    return table;
  }
  const fields = fieldIssues(input);
  if (fields.length > 0) {
    return toRead(undefined as unknown as Uint8Array<ArrayBuffer>, fields);
  }
  const bytes = yield* encodeSteps({ ...input, table: table.value });
  const read = yield* readArtifactSteps(bytes, { trusted: true });
  return read.ok ? { ok: true, value: bytes, issues: [] } : read;
}
