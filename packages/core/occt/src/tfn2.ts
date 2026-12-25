/* oxlint-disable no-bitwise -- Header flags and `faceInfo` words are bit fields. */
/**
 * The one `TFN2` decoder (G2 ruling 16, PA-1 question 4). The Replicad fork's native extractor returns one part of
 * Tau's face table version 1 as a `TFN2` buffer (`packages/replicad-opencascadejs/docs/tfn2.md` in the fork, buffer
 * version 3). This module checks the buffer's header and section lengths and maps it to
 * `@taucad/brep-table-core`'s `FaceTablePartInput`, with frames normalised, the host-only parameter maps and the list
 * of faces with a fatal failure. A buffer this decoder does not know is refused, and the host keeps the mesh view.
 */

import { normalizeFrames, sortIssues, toRead } from '@taucad/brep-table-core';
import type { ContractIssue, FaceTablePartInput, OrdinalIds, Read } from '@taucad/brep-table-core';

/**
 * The magic word of a `TFN2` buffer: the ASCII bytes `TFN2`, read as a little-endian `u32`.
 *
 * @public
 */
export const tfn2Magic = 0x32_4e_46_54;

/**
 * The buffer version this decoder reads (header word 1). Any layout change in the writer bumps it.
 *
 * @public
 */
export const tfn2Version = 3;

/**
 * The header size this decoder reads (header word 2), in bytes: `u32[64]` then `f64[16]`.
 *
 * @public
 */
export const tfn2HeaderBytes = 384;

/**
 * Every code the decoder reports, in report order. Append-only.
 *
 * @public
 */
export const tfn2IssueCodes = [
  'TFN2_TRUNCATED',
  'TFN2_MAGIC_INVALID',
  'TFN2_VERSION_UNSUPPORTED',
  'TFN2_HEADER_INVALID',
  'TFN2_SECTION_OUT_OF_RANGE',
  'TFN2_SECTION_MISALIGNED',
  'TFN2_SECTION_LENGTH',
  'TFN2_SHADOW_LENGTH',
  'TFN2_FACE_INFO_INVALID',
  'TFN2_DIAGNOSTICS_INVALID',
  'TFN2_RANGE_INVALID',
] as const;

/**
 * A code the decoder reports.
 *
 * @public
 */
export type Tfn2IssueCode = (typeof tfn2IssueCodes)[number];

/**
 * A finding of the decoder. `rule` is the code's position in {@link tfn2IssueCodes}, counted from 1; `section` names
 * the buffer section and `word` the header word where they apply.
 *
 * @public
 */
export type Tfn2Issue = ContractIssue<Tfn2IssueCode>;

/**
 * Why a face cannot be drawn (`faceInfo` bits 8 to 11). The face keeps its words so the buffer still tiles, but
 * drawing it would show wrong geometry (I7).
 *
 * - `no-record` (1): no record to draw. The face has no exact and no fitted record (its record is a placeholder
 *   identity plane), or it is untrimmed on an unbounded surface, so its box is infinite.
 * - `trim-dropped` (2): a loop is incomplete. An edge's pcurve could not be written, so its curves are missing, or a gap
 *   between two trims is above what the kernel's tolerance allows there, so the loop is open.
 * - `wire-dropped` (3): a loop is missing. Every pcurve of a wire failed, or the loop is larger than the kernel's
 *   tolerance but is below rule V5's resolution in `(u, v)`, or would lose its enclosed area to it. A hole that a seam
 *   cuts counts as one loop here, though its pieces are part of a larger one.
 *
 * @public
 */
export type Tfn2FailureCause = 'no-record' | 'trim-dropped' | 'wire-dropped';

/**
 * A face with a fatal failure. The host refuses the `brep` view with `BREP_FACE_UNSUPPORTED` before it writes a table,
 * naming the first such face.
 *
 * @public
 */
export type Tfn2FatalFace = Readonly<{
  /** The face ordinal, equal to the mesh view's face order. */
  face: number;
  cause: Tfn2FailureCause;
  /** The kernel's surface class, `GeomAbs_SurfaceType` (0 plane to 10 other). */
  surfaceClass: number;
}>;

/**
 * The extractor's statistics (header words 44 to 50 and `f64` words 8 to 15). Reported, never written into a table.
 *
 * @public
 */
export type Tfn2Statistics = Readonly<{
  bezierPatches: number;
  approximatedTrims: number;
  fittedSurfaces: number;
  /** Diagnostics lines, benign ones included: not a refusal signal. */
  diagnosticLines: number;
  /** Kernel frames that were left-handed; {@link decodeTfn2Part} normalises them. */
  leftHandedFrames: number;
  exactRevolutions: number;
  exactExtrusions: number;
  skippedInternalEdges: number;
  skippedSlitEdges: number;
  skippedWires: number;
  unorderedLoops: number;
  droppedUntrimmedLoops: number;
  /** Trims below rule V5's join tolerance that chords replaced; 0 from a writer older than fork release 4. */
  droppedDegenerateTrims: number;
  /** Gaps between trims that the extractor closed; 0 from a writer older than fork release 4. */
  closedGaps: number;
  /**
   * The largest 3D distance, in mm, that the extractor closed within the kernel's own tolerance (a gap, or a whole
   * loop). It is not part of `tolerance.trimApproximation`; 0 when none, and from a writer older than fork release 5.
   */
  kernelClosure: number;
}>;

/**
 * What the host knows and the buffer does not.
 *
 * @public
 */
export type Tfn2Host = Readonly<{
  name: string;
  /** Equal to the mesh view's `tauComponentId` for the same component. */
  componentId: string;
  /** Equal to the mesh view's `tauComponentSelector`. */
  selector: string;
  /**
   * The kernel ids of the mesh view's faces and edges in mesh order. When given, the part carries `ids` so the writer
   * can decide `ids.complete`; omit it when the mesh view has every element at the buffer's ordinal.
   */
  meshIds?: OrdinalIds;
}>;

/**
 * A decoded `TFN2` part.
 *
 * @public
 */
export type Tfn2Part = Readonly<{
  /** The writer's input, frames normalised, with `parameterMaps` and the shadows. */
  part: FaceTablePartInput;
  /** The kernel id of each face and edge ordinal (the mesh's `faceGroups[].faceId` and `edgeGroups[].edgeId`). */
  kernelIds: OrdinalIds;
  /** One word a face (`faceInfo`): bits 0 to 3 the parameter map, 8 to 11 the failure cause, 16 to 31 the class. */
  faceInfo: Uint32Array;
  /** Faces with a fatal failure, in ordinal order. Its length is header word 52. */
  fatalFaces: readonly Tfn2FatalFace[];
  /** One line for each face or edge that was not written exactly. */
  diagnostics: readonly string[];
  statistics: Tfn2Statistics;
}>;

const headerWords = 64;
const sectionCount = 17;
const closedFlag = 1;
const causes: readonly Tfn2FailureCause[] = ['no-record', 'trim-dropped', 'wire-dropped'];
const faceInfoReserved = 0x00_00_f0_fc;

/**
 * The sections in buffer order: name, bytes a unit, and the header word that counts the units. A unit size of 0 marks
 * a shadow, whose last field is the index of the section it shadows (twice its length), or the diagnostics (-1), whose
 * length is free.
 */
const layout = [
  ['faces', 64, 36],
  ['surfaces', 4, 40],
  ['loops', 16, 37],
  ['curves', 32, 38],
  ['trimPoles', 12, 39],
  ['edges', 16, 41],
  ['edgePoints', 12, 42],
  ['faceBoxes', 24, 36],
  ['loopBoxes', 16, 37],
  ['faceIds', 4, 36],
  ['edgeIds', 4, 41],
  ['surfaces64', 0, 1],
  ['curves64', 0, 3],
  ['trimPoles64', 0, 4],
  ['faces64', 0, 0],
  ['diagnostics', 0, -1],
  ['faceInfo', 4, 36],
] as const;

type Tfn2Section = (typeof layout)[number][0];

/**
 * The first of a section's `{offset, length}` header words: words 4 to 35 for sections 0 to 15, 53 and 54 for 16.
 *
 * @param section - The section number.
 * @returns The header word of its offset.
 */
const directoryWord = (section: number): number => (section < 16 ? 4 + section * 2 : 53);

/**
 * One decoder issue.
 *
 * @param code - One of {@link tfn2IssueCodes}.
 * @param message - What is wrong and what to do.
 * @param locator - The section, header word or face.
 * @returns The finding, with its rule number.
 */
const issue = (
  code: Tfn2IssueCode,
  message: string,
  locator: Readonly<{ section?: string; word?: number; face?: number }> = {},
): Tfn2Issue => ({
  code,
  rule: tfn2IssueCodes.indexOf(code) + 1,
  message,
  ...locator,
});

/**
 * The refusal for a non-empty issue list, in report order.
 *
 * @param issues - Issues in any order.
 * @returns The refusal, or undefined when there is no issue.
 */
const refusal = (issues: readonly Tfn2Issue[]): Read<Tfn2Part, Tfn2IssueCode> | undefined => {
  const [first, ...rest] = sortIssues(issues);
  return first === undefined ? undefined : { ok: false, issues: [first, ...rest] };
};

type Directory = Readonly<Record<Tfn2Section, Readonly<{ offset: number; length: number }>>>;

/**
 * Checks the fixed header words: magic, version, header size, section count, flags and reserved words.
 *
 * @param bytes - The buffer.
 * @param header - A view of its first bytes, at most the header.
 * @returns Issues, empty when the header is known.
 */
const checkHeader = (bytes: Uint8Array<ArrayBuffer>, header: DataView): Tfn2Issue[] => {
  const truncated = (): Tfn2Issue => issue('TFN2_TRUNCATED', `Buffer of ${bytes.byteLength} bytes is truncated.`);
  if (bytes.byteLength < 12) {
    return [truncated()];
  }

  const word = (index: number): number => header.getUint32(index * 4, true);
  if (word(0) !== tfn2Magic) {
    return [issue('TFN2_MAGIC_INVALID', 'Not a TFN2 buffer.', { word: 0 })];
  }

  if (word(1) !== tfn2Version) {
    return [
      issue(
        'TFN2_VERSION_UNSUPPORTED',
        `TFN2 version ${word(1)} is not ${tfn2Version}: pair @taucad/occt-core with its replicad-opencascadejs.`,
        { word: 1 },
      ),
    ];
  }

  if (word(2) !== tfn2HeaderBytes) {
    return [
      issue('TFN2_HEADER_INVALID', `Header bytes ${word(2)} are not ${tfn2HeaderBytes}.`, {
        word: 2,
      }),
    ];
  }

  if (bytes.byteLength < tfn2HeaderBytes) {
    return [truncated()];
  }

  const issues: Tfn2Issue[] = [];
  if (word(3) !== sectionCount) {
    issues.push(issue('TFN2_HEADER_INVALID', `Section count ${word(3)} is not ${sectionCount}.`, { word: 3 }));
  }

  if ((word(43) & ~closedFlag) !== 0) {
    issues.push(issue('TFN2_HEADER_INVALID', 'Reserved flag set.', { word: 43 }));
  }

  // Words 55 to 63 are reserved and 0.
  for (let index = 55; index < headerWords; index++) {
    if (word(index) !== 0) {
      issues.push(issue('TFN2_HEADER_INVALID', `Reserved word ${index} set.`, { word: index }));
    }
  }

  return issues;
};

/**
 * Reads the section directory and checks each entry's range, alignment, order and length (rev2-fork S5).
 *
 * @param bytes - The buffer.
 * @param header - A view of its header.
 * @returns The directory and its issues.
 */
const readDirectory = (
  bytes: Uint8Array<ArrayBuffer>,
  header: DataView,
): { directory: Directory; issues: Tfn2Issue[] } => {
  const issues: Tfn2Issue[] = [];
  const entries: Partial<Record<Tfn2Section, { offset: number; length: number }>> = {};
  const lengths: number[] = [];
  const word = (index: number): number => header.getUint32(index * 4, true);
  let end = tfn2HeaderBytes;
  for (const [index, [name, unit, count]] of layout.entries()) {
    const at = directoryWord(index);
    const offset = word(at);
    const length = word(at + 1);
    const locator = { section: name, word: at };
    entries[name] = { offset, length };
    lengths.push(length);
    if (offset < end || offset + length > bytes.byteLength) {
      issues.push(
        issue('TFN2_SECTION_OUT_OF_RANGE', `Section ${name} at ${offset}+${length} overlaps or overruns.`, locator),
      );
    } else if (offset % 8 !== 0) {
      issues.push(issue('TFN2_SECTION_MISALIGNED', `Section ${name} at ${offset} is misaligned.`, locator));
    }

    const expected = unit > 0 ? unit * word(count) : count < 0 ? length : lengths[count]! * 2;
    if (length !== expected) {
      issues.push(
        issue(
          unit > 0 ? 'TFN2_SECTION_LENGTH' : 'TFN2_SHADOW_LENGTH',
          `Section ${name} has ${length} bytes, not ${expected}.`,
          {
            section: name,
            word: at + 1,
          },
        ),
      );
    }

    end = Math.max(end, offset + length);
  }

  return { directory: entries as Directory, issues };
};

/**
 * Decodes `faceInfo` and checks it against header word 52.
 *
 * @param faceInfo - One word a face.
 * @param fatalCount - Header word 52.
 * @returns The fatal faces and the issues.
 */
const readFaceInfo = (
  faceInfo: Uint32Array,
  fatalCount: number,
): { fatalFaces: Tfn2FatalFace[]; issues: Tfn2Issue[] } => {
  const issues: Tfn2Issue[] = [];
  const fatalFaces: Tfn2FatalFace[] = [];
  for (const [face, info] of faceInfo.entries()) {
    const cause = (info >>> 8) & 0xf;
    if ((info & faceInfoReserved) !== 0 || cause > causes.length) {
      issues.push(
        issue('TFN2_FACE_INFO_INVALID', `faceInfo ${info} is invalid.`, {
          section: 'faceInfo',
          face,
        }),
      );
    } else if (cause !== 0) {
      fatalFaces.push({
        face,
        cause: causes[cause - 1]!,
        surfaceClass: info >>> 16,
      });
    }
  }

  if (issues.length === 0 && fatalFaces.length !== fatalCount) {
    issues.push(
      issue('TFN2_FACE_INFO_INVALID', `Fatal faces ${fatalFaces.length}, not ${fatalCount}.`, {
        section: 'faceInfo',
        word: 52,
      }),
    );
  }

  return { fatalFaces, issues };
};

/**
 * Checks that each record's range (`first`, `count` at word `at` of a `stride`-word record) lies inside `total`
 * records, and that the non-empty ranges follow each other without overlapping (the writer's running sums allow no
 * less). No later pass (`normalizeFrames`, the writer) then walks a range the buffer does not hold, or a loop or curve
 * twice. A range is compared, never iterated.
 *
 * @param words - The face records (a loop range at word 2) or the loop records (a curve range at word 0).
 * @param layout - The record's stride, the range's word and the number of records the ranges index.
 * @param section - The records' section.
 * @returns Issues, empty when every range is inside its records and after the one before it.
 */
const checkRanges = (
  words: Uint32Array,
  [stride, at, total]: readonly [number, number, number],
  section: 'faces' | 'loops',
): Tfn2Issue[] => {
  const issues: Tfn2Issue[] = [];
  let end = 0;
  for (let index = 0; index < words.length / stride; index++) {
    const first = words[index * stride + at]!;
    const count = words[index * stride + at + 1]!;
    if (first > total || count > total - first || (count && first < end)) {
      issues.push(
        issue('TFN2_RANGE_INVALID', `Record ${index} range ${first}+${count} is outside ${total} or before ${end}.`, {
          section,
          ...(section === 'faces' && { face: index }),
        }),
      );
    } else if (count) {
      end = first + count;
    }
  }
  return issues;
};

/**
 * Decodes one `TFN2` part buffer (buffer version 3) into the face-table writer's neutral input.
 *
 * The decoder refuses a buffer whose magic, version (header word 1) or header size (word 2) it does not know, whose
 * section lengths disagree with the header's counts, whose shadows are not twice their section, whose faces or loops
 * name loop or curve ranges outside their records or overlapping each other, or whose `faceInfo` disagrees with the fatal-face count (word 52). It never refuses a buffer for its faces' content: that is
 * `writeFaceTable`'s check. The part is returned with its frames normalised (`normalizeFrames`) and with
 * `parameterMaps` from `faceInfo`; the host supplies the name, component id and selector. A part with a fatal face
 * decodes, and the host refuses the `brep` view for it.
 *
 * @param bytes - The buffer `extractFaceTableV1Bytes` returned; it is not changed or kept.
 * @param host - The part's name, component id and selector, and optionally the mesh view's ids.
 * @returns The decoded part, or the issues that refused it.
 * @public
 */
export function decodeTfn2Part(bytes: Uint8Array<ArrayBuffer>, host: Tfn2Host): Read<Tfn2Part, Tfn2IssueCode> {
  const header = new DataView(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, tfn2HeaderBytes));
  const headerRefusal = refusal(checkHeader(bytes, header));
  if (headerRefusal) {
    return headerRefusal;
  }

  const word = (index: number): number => header.getUint32(index * 4, true);
  const real = (index: number): number => header.getFloat64(headerWords * 4 + index * 8, true);
  const { directory, issues } = readDirectory(bytes, header);
  const directoryRefusal = refusal(issues);
  if (directoryRefusal) {
    return directoryRefusal;
  }

  const copy = (name: Tfn2Section): ArrayBuffer => {
    const { offset, length } = directory[name];
    return bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length);
  };

  const sections = {
    faces: new Uint32Array(copy('faces')),
    surfaces: new Uint32Array(copy('surfaces')),
    loops: new Uint32Array(copy('loops')),
    curves: new Uint32Array(copy('curves')),
    trimPoles: new Float32Array(copy('trimPoles')),
    edges: new Uint32Array(copy('edges')),
    edgePoints: new Float32Array(copy('edgePoints')),
  };
  const rangeRefusal = refusal([
    ...checkRanges(sections.faces, [16, 2, sections.loops.length / 4], 'faces'),
    ...checkRanges(sections.loops, [4, 0, word(38)], 'loops'),
  ]);
  if (rangeRefusal) {
    return rangeRefusal;
  }

  const faceInfo = new Uint32Array(copy('faceInfo'));
  const { fatalFaces, issues: faceInfoIssues } = readFaceInfo(faceInfo, word(52));
  let diagnostics: string[] = [];
  try {
    diagnostics = new TextDecoder('utf-8', { fatal: true })
      .decode(copy('diagnostics'))
      .split('\n')
      .filter((line) => line.length > 0);
  } catch {
    faceInfoIssues.push(issue('TFN2_DIAGNOSTICS_INVALID', 'Diagnostics are not UTF-8.', { section: 'diagnostics' }));
  }

  const kernelIds: OrdinalIds = {
    faces: new Int32Array(copy('faceIds')),
    edges: new Int32Array(copy('edgeIds')),
  };
  const part: FaceTablePartInput = {
    name: host.name,
    componentId: host.componentId,
    selector: host.selector,
    closed: (word(43) & closedFlag) !== 0,
    material: word(51),
    sections,
    shadows: {
      faces: new Float64Array(copy('faces64')),
      surfaces: new Float64Array(copy('surfaces64')),
      curves: new Float64Array(copy('curves64')),
      trimPoles: new Float64Array(copy('trimPoles64')),
    },
    tolerance: { trimApproximation: real(6), surfaceFit: real(7) },
    parameterMaps: Uint8Array.from(faceInfo, (info) => info & 0xf),
    ...(host.meshIds ? { ids: { kernel: kernelIds, mesh: host.meshIds } } : {}),
  };
  const statistics: Tfn2Statistics = {
    bezierPatches: word(44),
    approximatedTrims: word(45),
    fittedSurfaces: word(46),
    diagnosticLines: word(47),
    leftHandedFrames: word(48),
    exactRevolutions: word(49),
    exactExtrusions: word(50),
    skippedInternalEdges: real(8),
    skippedSlitEdges: real(9),
    skippedWires: real(10),
    unorderedLoops: real(11),
    droppedUntrimmedLoops: real(12),
    droppedDegenerateTrims: real(13),
    closedGaps: real(14),
    kernelClosure: real(15),
  };
  return toRead<Tfn2Part, Tfn2IssueCode>(
    {
      part: normalizeFrames(part),
      kernelIds,
      faceInfo,
      fatalFaces,
      diagnostics,
      statistics,
    },
    faceInfoIssues,
  );
}
