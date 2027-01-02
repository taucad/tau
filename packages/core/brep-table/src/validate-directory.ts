/* oxlint-disable no-bitwise -- Directory flags and curve headers are bit fields. */
/**
 * Rules V2 (directory, blocks, canonical tiling) and V3 (limits) of face-table-v1.md § 14. A failure of either ends
 * the rules that read sections.
 */

import {
  curveType,
  directoryFlag,
  faceFlag,
  faceKind,
  faceTableLimits,
  faceTableMagic,
  none,
  optionalProgramSection,
  partIdSections,
  partLineSections,
  partSurfaceSections,
  programSections,
  recordWords,
  sectionInfo,
} from '#constants.js';
import type { SectionName } from '#constants.js';
import type { FaceTableHeader, SectionEntry } from '#header.js';
import type { TableIssue } from '#issues.js';
import { curveHeader, surfaceRecordLength } from '#records.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

type Block = 'surface' | 'lines' | 'host';

const keyOf = (name: string, part: number): string => `${name}@${part}`;

const v2 = (code: TableIssue['code'], message: string, extra: Partial<TableIssue> = {}): TableIssue => ({
  code,
  rule: 2,
  message,
  ...extra,
});

/**
 * The sections a header requires, by block, in the order § 2 lists them.
 *
 * @param header - The header.
 * @param program - Whether the program sections of a `TPA0` artifact are expected (host-only, outside both blocks).
 * @returns Section keys with their block.
 */
export function expectedSections(
  header: FaceTableHeader,
  program = false,
): Map<string, { name: SectionName; part: number; block: Block }> {
  const expected = new Map<string, { name: SectionName; part: number; block: Block }>();
  const add = (name: SectionName, part: number, block: Block): void => {
    expected.set(keyOf(name, part), { name, part, block });
  };
  add('directory', -1, 'surface');
  for (let part = 0; part < header.parts.length; part++) {
    for (const name of partSurfaceSections) {
      add(name, part, 'surface');
    }
  }
  add('instances', -1, 'surface');
  add('materials', -1, 'surface');
  if (header.booleans) {
    add('booleans', -1, 'surface');
  }
  if (header.blocks.lines) {
    for (let part = 0; part < header.parts.length; part++) {
      for (const name of partLineSections) {
        add(name, part, 'lines');
      }
    }
  }
  if (program) {
    for (const name of programSections) {
      if (name !== optionalProgramSection || header.sections.some((entry) => entry.name === name)) {
        add(name, -1, 'host');
      }
    }
  }
  return expected;
}

const isIdSection = (name: string): boolean => (partIdSections as readonly string[]).includes(name);

/**
 * Rule V2 on the JSON section directory and the body: every section listed once, in range, 8-byte aligned, of a whole
 * number of records, in body order with zero padding; the blocks contiguous and holding exactly their sections.
 *
 * @param header - The header.
 * @param body - The body bytes.
 * @param program - Whether the program sections of a `TPA0` artifact are expected.
 * @returns The issues found.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- One pass over the section directory in § 2 order.
export function checkSectionDirectory(
  header: FaceTableHeader,
  body: Uint8Array<ArrayBuffer>,
  program = false,
): TableIssue[] {
  const issues: TableIssue[] = [];
  const expected = expectedSections(header, program);
  const seen = new Set<string>();
  let previousEnd = 0;
  for (const [index, entry] of header.sections.entries()) {
    const key = keyOf(entry.name, entry.part);
    const where = { section: entry.name, ...(entry.part >= 0 ? { part: entry.part } : {}) };
    if (index === 0 && key !== keyOf('directory', -1)) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', 'the first section is not the word directory', where));
    }
    if (seen.has(key)) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', `section ${key} is listed twice`, where));
    }
    seen.add(key);
    if (isIdSection(entry.name)) {
      if (entry.part < 0 || entry.part >= header.parts.length) {
        issues.push(v2('TABLE_DIRECTORY_MISMATCH', `section ${key} names no part`, where));
      }
    } else if (!expected.has(key)) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', `section ${key} is not part of this table`, where));
    }
    const info = sectionInfo[entry.name];
    if (entry.element !== info.element) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', `section ${key} has element ${entry.element}`, where));
    }
    if (entry.offset % 8 !== 0) {
      issues.push(v2('TABLE_SECTION_MISALIGNED', `section ${key} starts at byte ${entry.offset}`, where));
    }
    if (entry.offset + entry.length > body.byteLength) {
      issues.push(
        v2(
          'TABLE_SECTION_OUT_OF_RANGE',
          `section ${key} ends at ${entry.offset + entry.length} of ${body.byteLength}`,
          where,
        ),
      );
    }
    if (entry.length % info.recordBytes !== 0) {
      issues.push(
        v2('TABLE_SECTION_LENGTH', `section ${key} is ${entry.length} bytes, records of ${info.recordBytes}`, where),
      );
    }
    if (entry.offset < previousEnd) {
      issues.push(v2('TABLE_SECTION_OUT_OF_RANGE', `section ${key} overlaps the section before it`, where));
    } else if (body.subarray(previousEnd, Math.min(entry.offset, body.byteLength)).some((byte) => byte !== 0)) {
      issues.push(v2('TABLE_SECTION_PADDING', `the padding before section ${key} is not zero`, where));
    }
    previousEnd = Math.max(previousEnd, entry.offset + entry.length);
  }
  if (
    previousEnd < body.byteLength &&
    (body.byteLength - previousEnd >= 8 || body.subarray(previousEnd).some(Boolean))
  ) {
    issues.push(v2('TABLE_SECTION_PADDING', `${body.byteLength - previousEnd} bytes follow the last section`));
  }
  for (const [key, entry] of expected) {
    if (!seen.has(key)) {
      issues.push(
        v2('TABLE_SECTION_MISSING', `section ${key} is missing`, {
          section: entry.name,
          ...(entry.part >= 0 ? { part: entry.part } : {}),
        }),
      );
    }
  }
  if (issues.length === 0) {
    issues.push(...checkBlocks(header, expected));
  }
  return issues;
}

const checkBlocks = (header: FaceTableHeader, expected: ReadonlyMap<string, { block: Block }>): TableIssue[] => {
  const issues: TableIssue[] = [];
  for (const name of ['surface', 'lines'] as const) {
    const block = header.blocks[name];
    if (!block) {
      continue;
    }
    const members = header.sections.filter((entry) => expected.get(keyOf(entry.name, entry.part))?.block === name);
    const first = members[0];
    const last = members.at(-1);
    if (!first || !last || first.offset !== block.offset || last.offset + last.length !== block.offset + block.length) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', `block ${name} does not span exactly its sections`));
      continue;
    }
    const intruder = header.sections.find(
      (entry: SectionEntry) =>
        expected.get(keyOf(entry.name, entry.part))?.block !== name &&
        entry.length > 0 &&
        entry.offset < block.offset + block.length &&
        entry.offset + entry.length > block.offset,
    );
    if (intruder) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', `block ${name} holds section ${intruder.name}`));
    }
  }
  for (const [index, part] of header.parts.entries()) {
    if (!header.blocks.lines && (part.counts.edges !== 0 || part.counts.edgePoints !== 0)) {
      issues.push(v2('TABLE_DIRECTORY_MISMATCH', 'edge counts without a lines block', { part: index }));
    }
  }
  return issues;
};

/**
 * Rule V2 on the section contents: lengths against `counts`, the word directory against the JSON directory, and the
 * canonical tiling of § 5.11.
 *
 * @param table - The table, whose section directory passed {@link checkSectionDirectory}.
 * @returns The issues found.
 */
export function checkWordDirectory(table: FaceTable): TableIssue[] {
  const { header } = table;
  const issues: TableIssue[] = [];
  const lengthOf = (part: number, name: SectionName): number => table.words(part, name).length;
  for (const [part, meta] of header.parts.entries()) {
    const { counts } = meta;
    const expectations: Array<[SectionName, number]> = [
      ['faces', counts.faces * recordWords.face],
      ['faceBoxes', counts.faces * recordWords.faceBox],
      ['loopBoxes', counts.loops * recordWords.loopBox],
      ['surfaces', counts.surfaceWords],
      ['loops', counts.loops * recordWords.loop],
      ['curves', counts.curves * recordWords.curve],
      ['trimPoles', counts.trimPoles * recordWords.trimPole],
    ];
    if (header.blocks.lines) {
      expectations.push(
        ['edges', counts.edges * recordWords.edge],
        ['edgePoints', counts.edgePoints * recordWords.edgePoint],
      );
    }
    for (const [name, words] of expectations) {
      if (lengthOf(part, name) !== words) {
        issues.push(
          v2('TABLE_DIRECTORY_MISMATCH', `${name} has ${lengthOf(part, name)} words, counts say ${words}`, {
            part,
            section: name,
          }),
        );
      }
    }
  }
  if (lengthOf(-1, 'instances') !== header.instances.length * recordWords.instance) {
    issues.push(v2('TABLE_DIRECTORY_MISMATCH', `instances does not hold ${header.instances.length} records`));
  }
  if (issues.length > 0) {
    return issues;
  }
  issues.push(...compareDirectory(table));
  for (let part = 0; part < header.parts.length && issues.length === 0; part++) {
    issues.push(...checkTiling(table, part));
  }
  return issues;
}

/**
 * The word directory a table's JSON directory implies (face-table-v1.md § 4).
 *
 * @param header - The header.
 * @param untrimmedOnly - Whether every face of every part is `untrimmed`.
 * @returns The directory words.
 */
export function directoryWordsOf(header: FaceTableHeader, untrimmedOnly: boolean): Uint32Array {
  const partCount = header.parts.length;
  const directory = new Uint32Array(recordWords.directoryHead + recordWords.directoryPart * partCount);
  const entries = new Map(header.sections.map((entry) => [keyOf(entry.name, entry.part), entry]));
  const wordOf = (name: SectionName, part: number, block: 'surface' | 'lines'): number => {
    const entry = entries.get(keyOf(name, part));
    const range = header.blocks[block];
    return entry && range ? (entry.offset - range.offset) / 4 : none;
  };
  const materials = entries.get(keyOf('materials', -1));
  directory[0] = faceTableMagic.directory;
  directory[1] = directory.length;
  directory[2] = partCount;
  directory[3] = header.instances.length;
  directory[4] = materials ? materials.length / (recordWords.material * 4) : 0;
  directory[5] = wordOf('instances', -1, 'surface');
  directory[6] = wordOf('materials', -1, 'surface');
  directory[7] = header.booleans ? wordOf('booleans', -1, 'surface') : 0;
  directory[8] = header.parts.reduce((sum, part) => sum + part.counts.faces, 0);
  directory[9] =
    (header.booleans ? directoryFlag.booleans : 0) |
    (header.blocks.lines ? directoryFlag.lines : 0) |
    (untrimmedOnly ? directoryFlag.untrimmedOnly : 0);
  let faceBase = 0;
  for (const [part, meta] of header.parts.entries()) {
    const base = recordWords.directoryHead + recordWords.directoryPart * part;
    directory[base] = meta.counts.faces;
    for (const [index, name] of partSurfaceSections.entries()) {
      directory[base + 1 + index] = wordOf(name, part, 'surface');
    }
    directory[base + 8] = meta.counts.loops;
    directory[base + 9] = meta.counts.curves;
    directory[base + 10] = faceBase;
    directory[base + 11] = meta.closed ? 1 : 0;
    directory[base + 12] = header.blocks.lines ? wordOf('edges', part, 'lines') : none;
    directory[base + 13] = header.blocks.lines ? wordOf('edgePoints', part, 'lines') : none;
    directory[base + 14] = meta.counts.edges;
    directory[base + 15] = meta.material;
    faceBase += meta.counts.faces;
  }
  return directory;
}

const compareDirectory = (table: FaceTable): TableIssue[] => {
  const written = table.words(-1, 'directory');
  const allUntrimmed = table.header.parts.every((_, part) => {
    const faces = table.words(part, 'faces');
    for (let face = 0; face < faces.length; face += recordWords.face) {
      if ((faces[face + 4]! & faceFlag.untrimmed) === 0) {
        return false;
      }
    }
    return true;
  });
  // The fast-path flag may stay 0 (§ 4), so compare against what the writer may have written either way.
  const untrimmedFlag = ((written[9] ?? 0) & directoryFlag.untrimmedOnly) !== 0;
  if (untrimmedFlag && !allUntrimmed) {
    return [
      v2('TABLE_DIRECTORY_MISMATCH', 'directory flag "untrimmed only" set on a table with trimmed faces', {
        section: 'directory',
        word: 9,
      }),
    ];
  }
  const expected = directoryWordsOf(table.header, untrimmedFlag);
  if (written.length !== expected.length) {
    return [
      v2('TABLE_DIRECTORY_MISMATCH', `the directory has ${written.length} words, expected ${expected.length}`, {
        section: 'directory',
      }),
    ];
  }
  for (const [word, value] of expected.entries()) {
    if (written[word] !== value) {
      return [
        v2('TABLE_DIRECTORY_MISMATCH', `directory word ${word} is ${written[word]}, expected ${value}`, {
          section: 'directory',
          word,
        }),
      ];
    }
  }
  return [];
};

/**
 * The canonical tiling of face-table-v1.md § 5.11 for one part. Stops at the first face or curve whose record length
 * cannot be known (an unknown kind or curve type); rules V9 and V10 report those.
 *
 * @param table - The table.
 * @param part - The part index.
 * @returns The issues found.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- Four running sums in one pass.
export function checkTiling(table: FaceTable, part: number): TableIssue[] {
  const words = partWordsOf(table, part);
  const { counts } = table.header.parts[part]!;
  const issues: TableIssue[] = [];
  const invalid = (message: string, extra: Partial<TableIssue>): void => {
    issues.push(v2('TABLE_FACE_RECORD_INVALID', message, { part, ...extra }));
  };
  const outOfRange = (message: string, extra: Partial<TableIssue>): void => {
    issues.push(v2('TABLE_REFERENCE_OUT_OF_RANGE', message, { part, ...extra }));
  };
  let surfaceWord = 0;
  let loop = 0;
  let surfacesComplete = true;
  for (let face = 0; face < counts.faces && issues.length === 0; face++) {
    const base = face * recordWords.face;
    const kind = words.faces[base]!;
    const offset = words.faces[base + 1]!;
    const firstLoop = words.faces[base + 2]!;
    const loopCount = words.faces[base + 3]!;
    if (firstLoop !== loop) {
      invalid(`face ${face} starts at loop ${firstLoop}, the running sum is ${loop}`, {
        face,
        section: 'faces',
        word: base + 2,
      });
    } else if (firstLoop + loopCount > counts.loops) {
      outOfRange(`face ${face} loops ${firstLoop} + ${loopCount} of ${counts.loops}`, {
        face,
        section: 'faces',
        word: base + 3,
      });
    }
    loop += loopCount;
    if (!surfacesComplete || offset === none) {
      surfacesComplete = false;
      continue;
    }
    const length = surfaceRecordLength(kind, words.surfaces, offset);
    if (length === undefined) {
      surfacesComplete = false;
      continue;
    }
    if (offset !== surfaceWord) {
      invalid(`face ${face} record at word ${offset}, the running sum is ${surfaceWord}`, {
        face,
        section: 'faces',
        word: base + 1,
      });
    } else if (offset + length > counts.surfaceWords) {
      outOfRange(`face ${face} record ${offset} + ${length} of ${counts.surfaceWords} words`, {
        face,
        section: 'faces',
        word: base + 1,
      });
    }
    surfaceWord += length;
  }
  if (issues.length > 0) {
    return issues;
  }
  if (loop !== counts.loops) {
    invalid(`faces own ${loop} of ${counts.loops} loops`, { section: 'loops' });
  }
  if (surfacesComplete && surfaceWord !== counts.surfaceWords) {
    invalid(`face records cover ${surfaceWord} of ${counts.surfaceWords} surface words`, { section: 'surfaces' });
  }
  let curve = 0;
  for (let index = 0; index < counts.loops && issues.length === 0; index++) {
    const first = words.loops[index * recordWords.loop]!;
    const count = words.loops[index * recordWords.loop + 1]!;
    if (first !== curve) {
      invalid(`loop ${index} starts at curve ${first}, the running sum is ${curve}`, { loop: index, section: 'loops' });
    } else if (first + count > counts.curves) {
      outOfRange(`loop ${index} curves ${first} + ${count} of ${counts.curves}`, { loop: index, section: 'loops' });
    }
    curve += count;
  }
  if (issues.length === 0 && curve !== counts.curves) {
    invalid(`loops own ${curve} of ${counts.curves} curves`, { section: 'curves' });
  }
  let pole = 0;
  for (let index = 0; index < counts.curves && issues.length === 0; index++) {
    const { type, degree } = curveHeader(words.curves[index * recordWords.curve]!);
    if (type > curveType.intersection || (type === curveType.bezier && (degree < 1 || degree > 3))) {
      return issues;
    }
    if (type !== curveType.bezier) {
      continue;
    }
    const first = words.curves[index * recordWords.curve + 1]!;
    if (first !== pole) {
      invalid(`curve ${index} starts at pole ${first}, the running sum is ${pole}`, {
        curve: index,
        section: 'curves',
      });
    } else if (first + degree + 1 > counts.trimPoles) {
      outOfRange(`curve ${index} poles ${first} + ${degree + 1} of ${counts.trimPoles}`, {
        curve: index,
        section: 'curves',
      });
    }
    pole += degree + 1;
  }
  if (issues.length === 0 && pole !== counts.trimPoles) {
    invalid(`curves own ${pole} of ${counts.trimPoles} poles`, { section: 'trimPoles' });
  }
  return issues;
}

/**
 * Rule V3: every count within its limit of face-table-v1.md § 11.
 *
 * @param table - The table, whose directory passed V2.
 * @returns The issues found.
 */
// oxlint-disable-next-line complexity -- One check a limit.
export function checkLimits(table: FaceTable): TableIssue[] {
  const { header } = table;
  const limits = faceTableLimits;
  const issues: TableIssue[] = [];
  const over = (message: string, extra: Partial<TableIssue> = {}): void => {
    issues.push({ code: 'TABLE_LIMIT_EXCEEDED', rule: 3, message, ...extra });
  };
  if (header.parts.length > limits.parts) {
    over(`${header.parts.length} parts`);
  }
  if (header.instances.length > limits.instances) {
    over(`${header.instances.length} instances`);
  }
  const materials = table.words(-1, 'materials').length / recordWords.material;
  if (materials > limits.materials) {
    over(`${materials} materials`);
  }
  if (header.blocks.surface.length > limits.surfaceBlockBytes) {
    over(`surface block of ${header.blocks.surface.length} bytes`);
  }
  if ((header.blocks.lines?.length ?? 0) > limits.linesBlockBytes) {
    over(`lines block of ${header.blocks.lines?.length} bytes`);
  }
  let globalFaces = 0;
  for (const instance of header.instances) {
    globalFaces += header.parts[instance.part]?.counts.faces ?? 0;
  }
  if (globalFaces > limits.globalFaces) {
    over(`${globalFaces} faces over all instances`);
  }
  for (const [part, meta] of header.parts.entries()) {
    if (meta.counts.faces > limits.facesPerPart) {
      over(`${meta.counts.faces} faces`, { part });
    }
    issues.push(...partLimits(table, part));
  }
  return issues;
}

const partLimits = (table: FaceTable, part: number): TableIssue[] => {
  const limits = faceTableLimits;
  const words = partWordsOf(table, part);
  const { counts } = table.header.parts[part]!;
  const issues: TableIssue[] = [];
  const over = (message: string, extra: Partial<TableIssue>): void => {
    issues.push({ code: 'TABLE_LIMIT_EXCEEDED', rule: 3, message, part, ...extra });
  };
  for (let face = 0; face < counts.faces; face++) {
    const base = face * recordWords.face;
    if (words.faces[base + 3]! > limits.loopsPerFace) {
      over(`${words.faces[base + 3]} loops`, { face });
    }
    const kind = words.faces[base]!;
    const offset = words.faces[base + 1]!;
    if (offset + 16 <= counts.surfaceWords) {
      if (kind === faceKind.bezierSet && words.surfaces[offset + 15]! > limits.patchesPerFace) {
        over(`${words.surfaces[offset + 15]} Bézier patches`, { face });
      }
      if (kind === faceKind.revgen && words.surfaces[offset + 12]! > limits.revgenPieces) {
        over(`${words.surfaces[offset + 12]} revgen pieces`, { face });
      }
    }
  }
  for (let loop = 0; loop < counts.loops; loop++) {
    if (words.loops[loop * recordWords.loop + 1]! > limits.curvesPerLoop) {
      over(`${words.loops[loop * recordWords.loop + 1]} curves`, { loop });
    }
  }
  const edges = table.words(part, 'edges');
  for (let edge = 0; edge < counts.edges; edge++) {
    if (edges[edge * recordWords.edge + 3]! > limits.pointsPerEdge) {
      over(`${edges[edge * recordWords.edge + 3]} points on edge ${edge}`, {
        section: 'edges',
        word: edge * recordWords.edge + 3,
      });
    }
  }
  return issues;
};
