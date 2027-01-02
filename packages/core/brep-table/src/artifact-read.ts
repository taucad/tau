/* oxlint-disable no-bitwise -- Output word 1 packs a target, a flag and a section code. */
/**
 * `readParametricArtifact`: the `TPA0` container's rules (parametric-v0.md §§ 1 to 6, 9, 11) on top of the nested face
 * table's V1 to V15. The program and guards are checked by `@taucad/scalar-core`'s validators; this module owns the
 * container, the capability rules, slots, outputs and the output and section-byte caps (PA-1).
 */

import { scalarReasons, validateScalarGuards, validateScalarNames, validateScalarProgram } from '@taucad/scalar-core';
import type {
  ScalarGuard,
  ScalarIssue,
  ScalarLevel,
  ScalarName,
  ScalarProgram,
  ScalarSlot,
  ScalarStructural,
} from '@taucad/scalar-core';

import { artifactRule, guardSources, nameKinds, outputBits, outputSections } from '#artifact.js';
import type {
  ArtifactChecked,
  ArtifactOutput,
  ArtifactProducer,
  ArtifactSolve,
  ParametricArtifact,
  ParametricIssueCode,
} from '#artifact.js';
import {
  curveType,
  faceTableMagic,
  parametricFormat,
  parametricLimits,
  programSections,
  recordWords,
} from '#constants.js';
import type { ProgramSection } from '#constants.js';
import { readContainer } from '#container.js';
import { isCount, isObject } from '#header.js';
import type { SectionEntry } from '#header.js';
import { toRead } from '#issues.js';
import type { ContractIssue, Read } from '#issues.js';
import { curveHeader, surfaceRecordLength, surfaceU32Words } from '#records.js';
import { finish } from '#steps.js';
import type { Steps } from '#steps.js';
import type { FaceTable } from '#table.js';
import { readTableBody } from '#validate.js';
import type { ValidateOptions } from '#validate.js';

type Issue = ContractIssue<ParametricIssueCode>;

const levels: ReadonlySet<string> = new Set<ScalarLevel>(['pose', 'exact', 'first-order', 'structural']);
const reasons: ReadonlySet<string> = new Set(scalarReasons);

/** Levels each capability allows (parametric-v0.md § 1). */
const levelsByCapability: Readonly<Record<ParametricArtifact['capability'], ReadonlySet<string>>> = {
  table: new Set(['structural']),
  anchors: new Set(['first-order', 'structural']),
  traced: levels,
};

/** Reasons a capability `table` slot may give (parametric-v0.md § 3). */
const tableReasons: ReadonlySet<string> = new Set(['no-trace', 'opted-out', 'trace-diverged', 'parity-unavailable']);

const headerKeys = [
  'format',
  'producer',
  'capability',
  'structure',
  'table',
  'slots',
  'structural',
  'program',
  'guardNames',
  'solves',
  'checked',
  'notLifted',
] as const;

/** Keys a capability `table` or `anchors` artifact must not carry (parametric-v0.md § 1). */
const tracedOnlyKeys = ['program', 'guardNames', 'solves', 'checked', 'notLifted'] as const;

// oxlint-disable-next-line max-params -- A code, a rule, a message and the locators.
const issueOf = (code: ParametricIssueCode, rule: number, message: string, extra: Partial<Issue> = {}): Issue => ({
  code,
  rule,
  message,
  ...extra,
});

const unknownKeys = (object: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(object).filter((key) => !allowed.includes(key));

const isText = (value: unknown, allowEmpty = false): value is string =>
  typeof value === 'string' && (allowEmpty || value.length > 0);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Decodes and validates a `TPA0` parametric artifact: the container, the nested table (V1 to V15), then the rules of
 * parametric-v0.md (capability, slots, program, outputs, guards, caps). No GPU, no kernel.
 *
 * @param bytes - The container bytes.
 * @param options - Validation options; `strict` also recomputes the table's derived boxes (V8).
 * @returns The artifact over the bytes, or the issues in report order.
 * @public
 */
export function readParametricArtifact(
  bytes: Uint8Array<ArrayBuffer>,
  options: ValidateOptions = {},
): Read<ParametricArtifact, ParametricIssueCode> {
  return finish(readArtifactSteps(bytes, options));
}

/**
 * {@link readParametricArtifact} in steps.
 *
 * @param bytes - The container bytes.
 * @param options - Validation options.
 * @returns The steps, which return the artifact or its issues.
 */
export function* readArtifactSteps(
  bytes: Uint8Array<ArrayBuffer>,
  options: ValidateOptions,
): Steps<Read<ParametricArtifact, ParametricIssueCode>> {
  const failed = (issues: readonly Issue[]): Read<ParametricArtifact, ParametricIssueCode> =>
    toRead(undefined as unknown as ParametricArtifact, issues);
  const { container, issues: containerIssues } = readContainer(bytes);
  if (!container) {
    return failed(containerIssues);
  }
  const { header } = container;
  if (container.magic !== faceTableMagic.artifact || header['format'] !== parametricFormat) {
    return failed([
      issueOf(
        'ARTIFACT_FORMAT_UNSUPPORTED',
        artifactRule.format,
        container.magic === faceTableMagic.artifact
          ? `format ${JSON.stringify(header['format'])}`
          : 'magic TFT1: a bare face table, read with readFaceTable',
      ),
    ]);
  }
  const shape = headerProblems(header);
  if (shape.length > 0) {
    return failed([...containerIssues, ...shape]);
  }
  const traced = header['program'] !== undefined;
  const tableRead = readTableBody(bytes, header['table'], container.bodyOffset, options, traced);
  if (!tableRead.ok) {
    return failed([...containerIssues, ...tableRead.issues]);
  }
  const table = tableRead.value;
  yield;
  const decoded = yield* decodeArtifact(header, table);
  const issues = [...containerIssues, ...decoded.issues];
  return issues.length > 0 ? failed(issues) : toRead(decoded.value, []);
}

/** The shape of the parametric header: what must hold before the nested table and the sections can be read. */
// oxlint-disable-next-line max-lines-per-function, complexity -- One check a header key of parametric-v0.md § 2.
const headerProblems = (header: Record<string, unknown>): Issue[] => {
  const issues: Issue[] = [];
  const shape = (message: string): void => {
    issues.push(issueOf('TABLE_HEADER_INVALID', 1, message));
  };
  const extra = unknownKeys(header, headerKeys);
  if (extra.length > 0) {
    shape(`unknown key ${extra.join(', ')} in the artifact header`);
  }
  const { producer } = header;
  if (
    !isObject(producer) ||
    !isText(producer['kernel']) ||
    !isText(producer['kernelVersion']) ||
    (producer['tracer'] !== undefined && !isText(producer['tracer'])) ||
    (producer['lift'] !== undefined && !isText(producer['lift'])) ||
    unknownKeys(producer, ['kernel', 'kernelVersion', 'tracer', 'lift']).length > 0
  ) {
    shape('producer is not { kernel, kernelVersion, tracer?, lift? }');
  }
  if (!['table', 'anchors', 'traced'].includes(header['capability'] as string)) {
    issues.push(
      issueOf(
        'ARTIFACT_CAPABILITY_INVALID',
        artifactRule.capability,
        `capability ${JSON.stringify(header['capability'])}`,
      ),
    );
  }
  if (!isText(header['structure'])) {
    shape('structure is not a string');
  }
  if (!isObject(header['table'])) {
    shape('table is not an object');
  }
  for (const key of ['slots', 'structural'] as const) {
    if (!Array.isArray(header[key])) {
      issues.push(issueOf('SLOT_INVALID', artifactRule.slots, `${key} is not an array`));
    }
  }
  const { program } = header;
  if (
    program !== undefined &&
    (!isObject(program) ||
      !isCount(program['instructions']) ||
      !isCount(program['constants']) ||
      !isCount(program['registers']) ||
      unknownKeys(program, ['instructions', 'constants', 'registers']).length > 0)
  ) {
    issues.push(
      issueOf('PROGRAM_INVALID', artifactRule.program, 'program is not { instructions, constants, registers }'),
    );
  }
  const names = header['guardNames'];
  if (names !== undefined && !(Array.isArray(names) && names.every((name) => typeof name === 'string'))) {
    issues.push(issueOf('GUARD_INVALID', artifactRule.guards, 'guardNames is not an array of strings'));
  }
  const { solves } = header;
  if (solves !== undefined && !(Array.isArray(solves) && solves.every((solve) => isSolve(solve)))) {
    shape('solves is not an array of { kind: gauss-newton, iterations, vertices, seed: base-vertex }');
  }
  if (header['checked'] !== undefined && !isChecked(header['checked'])) {
    shape('checked is not { base: { maxWordError, words } }');
  }
  const { notLifted } = header;
  if (notLifted !== undefined && !(isObject(notLifted) && Object.values(notLifted).every((count) => isCount(count)))) {
    shape('notLifted is not a record of counts');
  }
  return issues;
};

const isSolve = (value: unknown): value is ArtifactSolve =>
  isObject(value) &&
  value['kind'] === 'gauss-newton' &&
  isCount(value['iterations']) &&
  isCount(value['vertices']) &&
  value['seed'] === 'base-vertex' &&
  unknownKeys(value, ['kind', 'iterations', 'vertices', 'seed']).length === 0;

const isChecked = (value: unknown): value is ArtifactChecked => {
  if (!isObject(value) || unknownKeys(value, ['base']).length > 0 || !isObject(value['base'])) {
    return false;
  }
  const { base } = value;
  return (
    isFiniteNumber(base['maxWordError']) &&
    base['maxWordError'] >= 0 &&
    isCount(base['words']) &&
    unknownKeys(base, ['maxWordError', 'words']).length === 0
  );
};

type Decoded = { value: ParametricArtifact; issues: Issue[] };

/** The artifact rules on a header whose shape passed and a table that validated. */
// oxlint-disable-next-line max-lines-per-function -- Capability, slots, then the program sections in § order.
function* decodeArtifact(header: Record<string, unknown>, table: FaceTable): Steps<Decoded> {
  const issues: Issue[] = [];
  const capability = header['capability'] as ParametricArtifact['capability'];
  const capabilityIssue = (message: string): void => {
    issues.push(issueOf('ARTIFACT_CAPABILITY_INVALID', artifactRule.capability, message));
  };
  if (header['structure'] !== table.header.structure) {
    issues.push(
      issueOf(
        'ARTIFACT_STRUCTURE_MISMATCH',
        artifactRule.capability,
        `structure ${String(header['structure'])}, the table's ${table.header.structure}`,
      ),
    );
  }
  if (capability === 'traced') {
    for (const key of ['program', 'checked'] as const) {
      if (header[key] === undefined) {
        capabilityIssue(`capability traced without ${key}`);
      }
    }
  } else {
    const present = tracedOnlyKeys.filter((key) => header[key] !== undefined);
    if (present.length > 0) {
      capabilityIssue(`capability ${capability} with ${present.join(', ')}`);
    }
  }
  if (capability === 'table' && table.header.booleans !== undefined) {
    capabilityIssue('capability table with a booleans sidecar');
  }
  const slots = checkSlots(header, capability, issues);
  const base = {
    format: parametricFormat,
    producer: header['producer'] as ArtifactProducer,
    table,
    structure: table.header.structure,
    slots,
    structural: header['structural'] as ScalarStructural[],
  } as const;
  if (header['program'] === undefined) {
    return { value: { ...base, capability: capability as 'table' }, issues };
  }
  const entries = new Map<string, SectionEntry>(table.header.sections.map((entry) => [entry.name, entry]));
  const total = programSections.reduce((sum, name) => sum + (entries.get(name)?.length ?? 0), 0);
  if (total > parametricLimits.programSectionBytes) {
    issues.push(
      issueOf(
        'PROGRAM_TOO_LARGE',
        artifactRule.size,
        `program sections of ${total} bytes; the limit is ${parametricLimits.programSectionBytes}`,
      ),
    );
    return { value: undefined as unknown as ParametricArtifact, issues };
  }
  const sections = programSectionBytes(table, entries);
  const program = programOf(sections);
  checkProgram(header['program'] as Record<string, number>, program, slots.length, issues);
  yield;
  const outputs = yield* checkOutputs(sections.outputs, program.ops.length, table, issues);
  yield;
  const guards = checkGuards(sections, header['guardNames'] as string[] | undefined, program, slots.length, issues);
  const names = entries.has('names') ? checkNames(sections.names, program.ops.length, issues) : undefined;
  return {
    value: {
      ...base,
      capability: 'traced',
      program,
      outputs,
      guards,
      ...(names ? { names } : {}),
      checked: header['checked'] as ArtifactChecked,
      ...(header['solves'] === undefined ? {} : { solves: header['solves'] as ArtifactSolve[] }),
      ...(header['notLifted'] === undefined ? {} : { notLifted: header['notLifted'] as Record<string, number> }),
    },
    issues,
  };
}

/** Slots and structural entries (parametric-v0.md § 3), and slot levels against the capability (§ 1). */
// oxlint-disable-next-line max-lines-per-function, complexity -- One check a slot field.
const checkSlots = (
  header: Record<string, unknown>,
  capability: ParametricArtifact['capability'],
  issues: Issue[],
): ScalarSlot[] => {
  const slots = header['slots'] as unknown[];
  const structural = header['structural'] as unknown[];
  const pointers = new Set<string>();
  const invalid = (where: string, message: string): void => {
    issues.push(issueOf('SLOT_INVALID', artifactRule.slots, `${where}: ${message}`));
  };
  const pointer = (where: string, value: unknown): void => {
    if (typeof value !== 'string' || (value !== '' && !value.startsWith('/'))) {
      invalid(where, `pointer ${JSON.stringify(value)} is not a JSON pointer`);
    } else if (pointers.has(value)) {
      invalid(where, `pointer ${value} appears twice`);
    } else {
      pointers.add(value);
    }
  };
  const reason = (where: string, value: unknown): void => {
    if (!reasons.has(value as string)) {
      issues.push(issueOf('SLOT_REASON_UNKNOWN', artifactRule.slots, `${where}: reason ${JSON.stringify(value)}`));
    }
  };
  for (const [index, slot] of slots.entries()) {
    const where = `slots[${index}]`;
    if (!isObject(slot)) {
      invalid(where, 'not an object');
      continue;
    }
    const extra = unknownKeys(slot, ['name', 'pointer', 'scale', 'base', 'level', 'reason', 'detail', 'interval']);
    if (extra.length > 0) {
      invalid(where, `unknown key ${extra.join(', ')}`);
    }
    if (typeof slot['name'] !== 'string') {
      invalid(where, 'name is not a string');
    }
    pointer(where, slot['pointer']);
    if (!isFiniteNumber(slot['scale']) || slot['scale'] === 0) {
      invalid(where, `scale ${JSON.stringify(slot['scale'])} is not a finite non-zero number`);
    }
    if (!isFiniteNumber(slot['base'])) {
      invalid(where, `base ${JSON.stringify(slot['base'])} is not finite`);
    }
    if (slot['detail'] !== undefined && typeof slot['detail'] !== 'string') {
      invalid(where, 'detail is not a string');
    }
    const range = slot['interval'];
    if (
      range !== undefined &&
      !(
        Array.isArray(range) &&
        range.length === 2 &&
        range.every((value) => isFiniteNumber(value)) &&
        range[0]! <= range[1]!
      )
    ) {
      invalid(where, 'interval is not [low, high]');
    }
    if (!levels.has(slot['level'] as string)) {
      invalid(where, `level ${JSON.stringify(slot['level'])}`);
    } else if (!levelsByCapability[capability].has(slot['level'] as string)) {
      issues.push(
        issueOf(
          'ARTIFACT_CAPABILITY_INVALID',
          artifactRule.capability,
          `${where}: level ${String(slot['level'])} at capability ${capability}`,
        ),
      );
    }
    reason(where, slot['reason']);
    if (
      capability === 'table' &&
      reasons.has(slot['reason'] as string) &&
      !tableReasons.has(slot['reason'] as string)
    ) {
      issues.push(
        issueOf(
          'ARTIFACT_CAPABILITY_INVALID',
          artifactRule.capability,
          `${where}: reason ${String(slot['reason'])} at capability table`,
        ),
      );
    }
  }
  for (const [index, entry] of structural.entries()) {
    const where = `structural[${index}]`;
    if (!isObject(entry)) {
      invalid(where, 'not an object');
      continue;
    }
    const extra = unknownKeys(entry, ['pointer', 'reason', 'detail']);
    if (extra.length > 0) {
      invalid(where, `unknown key ${extra.join(', ')}`);
    }
    pointer(where, entry['pointer']);
    reason(where, entry['reason']);
    if (entry['detail'] !== undefined && typeof entry['detail'] !== 'string') {
      invalid(where, 'detail is not a string');
    }
  }
  return slots as ScalarSlot[];
};

/**
 * Copies of the program sections' bytes, each in its own buffer so every typed view is aligned. Called only once the
 * directory's lengths are within the section-byte cap.
 */
const programSectionBytes = (
  table: FaceTable,
  entries: ReadonlyMap<string, SectionEntry>,
): Record<ProgramSection, Uint8Array<ArrayBuffer>> => {
  const start = table.bytes.byteOffset + table.bodyOffset;
  const copy = (name: ProgramSection): Uint8Array<ArrayBuffer> => {
    const entry = entries.get(name) ?? { offset: 0, length: 0 };
    return new Uint8Array(table.bytes.buffer.slice(start + entry.offset, start + entry.offset + entry.length));
  };
  return Object.fromEntries(programSections.map((name) => [name, copy(name)])) as Record<
    ProgramSection,
    Uint8Array<ArrayBuffer>
  >;
};

const programOf = (sections: Record<ProgramSection, Uint8Array<ArrayBuffer>>): ScalarProgram => ({
  ops: sections.programOps,
  args: new Uint32Array(sections.programArgs.buffer),
  constants: new Float64Array(sections.programConstants.buffer),
});

const scalarIssues = (found: readonly ScalarIssue[], rule: number, section: ProgramSection): Issue[] =>
  found.map((problem) =>
    issueOf(problem.code, rule, problem.message, {
      section,
      ...(problem.instruction === undefined ? {} : { word: problem.instruction }),
      ...(problem.guard === undefined ? {} : { word: problem.guard * 6 }),
    }),
  );

/** The program sections against the header's counts, then `validateScalarProgram` (parametric-v0.md § 4). */
// oxlint-disable-next-line max-params -- The header counts, the program, the slot count and the sink.
const checkProgram = (
  counts: Readonly<Record<string, number>>,
  program: ScalarProgram,
  slotCount: number,
  issues: Issue[],
): void => {
  const instructions = program.ops.length;
  if (
    counts['instructions'] !== instructions ||
    counts['registers'] !== instructions ||
    counts['constants'] !== program.constants.length
  ) {
    issues.push(
      issueOf(
        'PROGRAM_INVALID',
        artifactRule.program,
        `program ${JSON.stringify(counts)}; the sections hold ${instructions} instructions and ${program.constants.length} constants`,
      ),
    );
  }
  issues.push(...scalarIssues(validateScalarProgram(program, slotCount), artifactRule.program, 'programOps'));
};

/** The surface words of a part that an output may write: the float words of every face's record. */
const writableSurfaceWords = (table: FaceTable, part: number): Uint8Array<ArrayBuffer> => {
  const faces = table.words(part, 'faces');
  const surfaces = table.words(part, 'surfaces');
  const writable = new Uint8Array(surfaces.length);
  for (let face = 0; face < faces.length / recordWords.face; face++) {
    const kind = faces[face * recordWords.face]!;
    const offset = faces[face * recordWords.face + 1]!;
    const length = surfaceRecordLength(kind, surfaces, offset);
    if (length === undefined || offset + length > surfaces.length) {
      continue;
    }
    writable.fill(1, offset, offset + length);
    for (const word of surfaceU32Words(kind)) {
      writable[offset + word] = 0;
    }
  }
  return writable;
};

/** Float words of a curve record by type: lines 1 to 4, arcs 1 to 5, type 3 words 2 to 5, Béziers none. */
const curveFloatWords: Readonly<Record<number, readonly [number, number]>> = {
  [curveType.line]: [1, 4],
  [curveType.arc]: [1, 5],
  [curveType.intersection]: [2, 5],
};

// oxlint-disable-next-line max-params -- A table, a part, a section and a word.
const writable = (
  table: FaceTable,
  part: number,
  section: string,
  word: number,
  surfaces: () => Uint8Array<ArrayBuffer>,
): boolean => {
  switch (section) {
    case 'faces': {
      const within = word % recordWords.face;
      return within >= 7 && within <= 10;
    }
    case 'surfaces': {
      return surfaces()[word] === 1;
    }
    case 'curves': {
      const curve = Math.floor(word / recordWords.curve);
      const within = word % recordWords.curve;
      const range = curveFloatWords[curveHeader(table.words(part, 'curves')[curve * recordWords.curve]!).type];
      return range !== undefined && within >= range[0] && within <= range[1];
    }
    default: {
      return true;
    }
  }
};

/** Outputs checked between yields. */
const outputChunk = 1024;

/** Outputs (parametric-v0.md § 5): registers, targets, writable words, at most one output a target, the cap. */
// oxlint-disable-next-line max-lines-per-function, complexity -- One check a field of the 4-word record.
// oxlint-disable-next-line max-params -- The section, the register count, the table and the sink.
function* checkOutputs(
  bytes: Uint8Array<ArrayBuffer>,
  registers: number,
  table: FaceTable,
  issues: Issue[],
): Steps<ArtifactOutput[]> {
  const words = new Uint32Array(bytes.buffer);
  const count = words.length / 4;
  if (count > parametricLimits.outputs) {
    issues.push(
      issueOf('PROGRAM_TOO_LARGE', artifactRule.size, `${count} outputs; the limit is ${parametricLimits.outputs}`),
    );
    return [];
  }
  const outputs: ArtifactOutput[] = [];
  const targets = new Set<string>();
  const surfaceWords = new Map<number, Uint8Array<ArrayBuffer>>();
  const surfacesOf = (part: number): Uint8Array<ArrayBuffer> => {
    let found = surfaceWords.get(part);
    if (!found) {
      found = writableSurfaceWords(table, part);
      surfaceWords.set(part, found);
    }
    return found;
  };
  for (let output = 0; output < count; output++) {
    if (output % outputChunk === outputChunk - 1) {
      yield;
    }
    const [reg, bits, index, word] = words.subarray(output * 4, output * 4 + 4) as unknown as [
      number,
      number,
      number,
      number,
    ];
    const at = { section: 'outputs', word: output * 4 };
    const fail = (code: ParametricIssueCode, message: string): void => {
      issues.push(issueOf(code, artifactRule.outputs, `output ${output}: ${message}`, at));
    };
    if (reg >= registers) {
      fail('PROGRAM_INVALID', `register ${reg} of ${registers}`);
    }
    const target = bits & outputBits.targetMask;
    const angle = (bits & outputBits.angle) !== 0;
    const sectionCode = (bits & outputBits.sectionMask) >>> outputBits.sectionShift;
    if ((bits & ~(outputBits.targetMask | outputBits.angle | outputBits.sectionMask)) !== 0) {
      fail('OUTPUT_TARGET_INVALID', `reserved bits in word 1 (${bits})`);
      continue;
    }
    if (target === 1) {
      if (angle || sectionCode !== 0 || word > 11) {
        fail('OUTPUT_TARGET_INVALID', `instance component ${word} with angle or section bits`);
        continue;
      }
      if (index >= table.header.instances.length) {
        fail('ARTIFACT_STRUCTURE_MISMATCH', `instance ${index} of ${table.header.instances.length}`);
        continue;
      }
      const key = `i${index}:${word}`;
      if (targets.has(key)) {
        fail('OUTPUT_DUPLICATE', `instance ${index} component ${word} written twice`);
      }
      targets.add(key);
      outputs.push({ reg, instance: index, component: word });
      continue;
    }
    const section = outputSections[sectionCode];
    if (target !== 0 || section === undefined) {
      fail('OUTPUT_TARGET_INVALID', `target ${target}, section ${sectionCode}`);
      continue;
    }
    if (index >= table.header.parts.length) {
      fail('ARTIFACT_STRUCTURE_MISMATCH', `part ${index} of ${table.header.parts.length}`);
      continue;
    }
    const { length } = table.words(index, section);
    if (word >= length) {
      fail('ARTIFACT_STRUCTURE_MISMATCH', `${section} word ${word} of ${length} in part ${index}`);
      continue;
    }
    if (!writable(table, index, section, word, () => surfacesOf(index))) {
      fail('OUTPUT_TARGET_INVALID', `${section} word ${word} of part ${index} is not writable`);
      continue;
    }
    const key = `p${index}:${section}:${word}`;
    if (targets.has(key)) {
      fail('OUTPUT_DUPLICATE', `${section} word ${word} of part ${index} written twice`);
    }
    targets.add(key);
    outputs.push({ reg, part: index, section, word, ...(angle ? { angle: true } : {}) });
  }
  return outputs;
}

/** Guards (parametric-v0.md § 6): the binary records and their slot lists, then `validateScalarGuards`. */
// oxlint-disable-next-line max-params -- The sections, the names, the program, the slot count and the sink.
const checkGuards = (
  sections: Record<ProgramSection, Uint8Array<ArrayBuffer>>,
  names: readonly string[] | undefined,
  program: ScalarProgram,
  slotCount: number,
  issues: Issue[],
): ScalarGuard[] => {
  const view = new DataView(sections.guards.buffer);
  const slotWords = new Uint32Array(sections.guardSlots.buffer);
  const count = sections.guards.byteLength / 24;
  const guards: ScalarGuard[] = [];
  const invalid = (guard: number, message: string): void => {
    issues.push(
      issueOf('GUARD_INVALID', artifactRule.guards, `guard ${guard}: ${message}`, {
        section: 'guards',
        word: guard * 6,
      }),
    );
  };
  if (names !== undefined && names.length !== count) {
    issues.push(
      issueOf('GUARD_INVALID', artifactRule.guards, `${names.length} guardNames for ${count} guards`, {
        section: 'guards',
      }),
    );
  }
  // The slot lists may overlap, but together they expand to no more entries than `guardSlots` holds: a few bytes of
  // records must not decode into an unbounded number of slot references.
  let listed = 0;
  for (let guard = 0; guard < count; guard++) {
    listed += view.getUint32(guard * 24 + 12, true);
  }
  if (listed > slotWords.length) {
    issues.push(
      issueOf(
        'GUARD_INVALID',
        artifactRule.guards,
        `guard slot lists of ${listed} entries; guardSlots holds ${slotWords.length}`,
        { section: 'guardSlots' },
      ),
    );
    return [];
  }
  for (let guard = 0; guard < count; guard++) {
    const at = guard * 24;
    const source = guardSources[view.getUint32(at + 4, true)];
    const first = view.getUint32(at + 8, true);
    const slots = view.getUint32(at + 12, true);
    if (source === undefined) {
      invalid(guard, `source ${view.getUint32(at + 4, true)}`);
      continue;
    }
    if (first + slots > slotWords.length) {
      invalid(guard, `slot list ${first} + ${slots} of ${slotWords.length}`);
      continue;
    }
    const name = names?.[guard];
    guards.push({
      reg: view.getUint32(at, true),
      source,
      margin: view.getFloat64(at + 16, true),
      slots: [...slotWords.subarray(first, first + slots)],
      ...(name === undefined || name === '' ? {} : { name }),
    });
  }
  issues.push(
    ...scalarIssues(validateScalarGuards(guards, program.ops.length, slotCount), artifactRule.guards, 'guards'),
  );
  return guards;
};

/** Names: the records, each with zeros after its registers, then `validateScalarNames`. */
const checkNames = (bytes: Uint8Array<ArrayBuffer>, registers: number, issues: Issue[]): ScalarName[] => {
  const words = new Uint32Array(bytes.buffer);
  const names: ScalarName[] = [];
  for (let at = 0; at < words.length; at += 8) {
    const [kind, a, b, c, limit, residual, isolation, equations] = words.subarray(at, at + 8) as unknown as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const name = nameKinds[kind];
    const used = name === 'given' ? 2 : name === 'turn' ? 4 : 8;
    if (name === undefined || words.subarray(at + used, at + 8).some((word) => word !== 0)) {
      const message = `name ${at / 8}: kind ${kind} or its zeros`;
      issues.push(issueOf('PROGRAM_INVALID', artifactRule.program, message, { section: 'names', word: at }));
      return [];
    }
    names.push(
      name === 'given'
        ? { name, reg: a }
        : name === 'turn'
          ? { name, reg: a, angle: b, branch: c }
          : { name, point: [a, b, c], limit, residual, isolation, equations },
    );
  }
  issues.push(...scalarIssues(validateScalarNames(names, registers), artifactRule.program, 'names'));
  return names;
};
