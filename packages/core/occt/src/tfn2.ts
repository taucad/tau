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
 * - `no-record`: no exact and no fitted record; the record is a placeholder identity plane.
 * - `trim-dropped`: an edge's pcurve could not be written, so its curves are missing from a loop.
 * - `wire-dropped`: every pcurve of a wire failed, so the loop is missing.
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
 * The extractor's counters (header words 44 to 50 and `f64` words 8 to 12). Reported, never written into a table.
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
/** Header words 55 to 63, reserved and 0. */
const reservedWords: readonly number[] = Array.from({ length: 9 }, (_, index) => 55 + index);
const closedFlag = 1;
const causes: readonly Tfn2FailureCause[] = ['no-record', 'trim-dropped', 'wire-dropped'];
const faceInfoReserved = 0x00_00_f0_fc;

/** Bytes a unit of each header count occupies in a section. */
const recordBytes = {
  face: 64,
  loop: 16,
  curve: 32,
  pole: 12,
  edge: 16,
  point: 12,
  faceBox: 24,
  loopBox: 16,
} as const;

const sectionNames = [
  'faces',
  'surfaces',
  'loops',
  'curves',
  'trimPoles',
  'edges',
  'edgePoints',
  'faceBoxes',
  'loopBoxes',
  'faceIds',
  'edgeIds',
  'surfaces64',
  'curves64',
  'trimPoles64',
  'faces64',
  'diagnostics',
  'faceInfo',
] as const;

type Tfn2Section = (typeof sectionNames)[number];

/**
 * The first of a section's `{offset, length}` header words: words 4 to 35 for sections 0 to 15, 53 and 54 for 16.
 *
 * @param section - The section number.
 * @returns The header word of its offset.
 */
const directoryWord = (section: number): number => (section < 16 ? 4 + section * 2 : 53);

/** The shadow of each 32-bit section, which must be twice its length. */
const shadowOf = {
  surfaces64: 'surfaces',
  curves64: 'curves',
  trimPoles64: 'trimPoles',
  faces64: 'faces',
} as const;

type Counts = Readonly<{
  faces: number;
  loops: number;
  curves: number;
  trimPoles: number;
  surfaceWords: number;
  edges: number;
  edgePoints: number;
}>;

/**
 * The byte length a section must have.
 *
 * @param name - The section.
 * @param counts - The header's counts.
 * @returns The length in bytes, or undefined when the section's length is free.
 */
const expectedLength = (name: Tfn2Section, counts: Counts): number | undefined => {
  const lengths: Record<Exclude<Tfn2Section, 'diagnostics'>, number> = {
    faces: counts.faces * recordBytes.face,
    surfaces: counts.surfaceWords * 4,
    loops: counts.loops * recordBytes.loop,
    curves: counts.curves * recordBytes.curve,
    trimPoles: counts.trimPoles * recordBytes.pole,
    edges: counts.edges * recordBytes.edge,
    edgePoints: counts.edgePoints * recordBytes.point,
    faceBoxes: counts.faces * recordBytes.faceBox,
    loopBoxes: counts.loops * recordBytes.loopBox,
    faceIds: counts.faces * 4,
    edgeIds: counts.edges * 4,
    surfaces64: counts.surfaceWords * 8,
    curves64: counts.curves * recordBytes.curve * 2,
    trimPoles64: counts.trimPoles * recordBytes.pole * 2,
    faces64: counts.faces * recordBytes.face * 2,
    faceInfo: counts.faces * 4,
  };
  return name === 'diagnostics' ? undefined : lengths[name];
};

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
  if (bytes.byteLength < 12) {
    return [
      issue('TFN2_TRUNCATED', `A TFN2 buffer has at least ${tfn2HeaderBytes} bytes; this one has ${bytes.byteLength}.`),
    ];
  }

  const word = (index: number): number => header.getUint32(index * 4, true);
  if (word(0) !== tfn2Magic) {
    return [
      issue(
        'TFN2_MAGIC_INVALID',
        'The buffer does not start with the TFN2 magic; it is not a native face-table part.',
        { word: 0 },
      ),
    ];
  }

  if (word(1) !== tfn2Version) {
    return [
      issue(
        'TFN2_VERSION_UNSUPPORTED',
        `TFN2 buffer version ${word(1)} is not supported; this decoder reads version ${tfn2Version}. Use a matching @taucad/occt-core and @taulabs/replicad-opencascadejs.`,
        { word: 1 },
      ),
    ];
  }

  if (word(2) !== tfn2HeaderBytes) {
    return [
      issue('TFN2_HEADER_INVALID', `The header is ${word(2)} bytes; version ${tfn2Version} has ${tfn2HeaderBytes}.`, {
        word: 2,
      }),
    ];
  }

  if (bytes.byteLength < tfn2HeaderBytes) {
    return [
      issue('TFN2_TRUNCATED', `A TFN2 buffer has at least ${tfn2HeaderBytes} bytes; this one has ${bytes.byteLength}.`),
    ];
  }

  const issues: Tfn2Issue[] = [];
  if (word(3) !== sectionCount) {
    issues.push(
      issue(
        'TFN2_HEADER_INVALID',
        `The header lists ${word(3)} sections; version ${tfn2Version} has ${sectionCount}.`,
        { word: 3 },
      ),
    );
  }

  if ((word(43) & ~closedFlag) !== 0) {
    issues.push(
      issue('TFN2_HEADER_INVALID', `Flag bits other than bit 0 (closed) are reserved and must be 0.`, { word: 43 }),
    );
  }

  for (const index of reservedWords) {
    if (word(index) !== 0) {
      issues.push(issue('TFN2_HEADER_INVALID', `Header word ${index} is reserved and must be 0.`, { word: index }));
    }
  }

  return issues;
};

/**
 * Reads the section directory and checks each entry's range, alignment, order and length (rev2-fork S5).
 *
 * @param bytes - The buffer.
 * @param header - A view of its header.
 * @param counts - The header's counts.
 * @returns The directory and its issues.
 */
const readDirectory = (
  bytes: Uint8Array<ArrayBuffer>,
  header: DataView,
  counts: Counts,
): { directory: Directory; issues: Tfn2Issue[] } => {
  const issues: Tfn2Issue[] = [];
  const entries: Partial<Record<Tfn2Section, { offset: number; length: number }>> = {};
  let end = tfn2HeaderBytes;
  for (const [index, name] of sectionNames.entries()) {
    const word = directoryWord(index);
    const offset = header.getUint32(word * 4, true);
    const length = header.getUint32((word + 1) * 4, true);
    entries[name] = { offset, length };
    if (offset < end || offset + length > bytes.byteLength) {
      issues.push(
        issue(
          'TFN2_SECTION_OUT_OF_RANGE',
          `Section ${name} spans bytes ${offset} to ${offset + length}: it overlaps the header or the previous section, or ends past the buffer (${bytes.byteLength} bytes).`,
          { section: name, word },
        ),
      );
    } else if (offset % 8 !== 0) {
      issues.push(
        issue('TFN2_SECTION_MISALIGNED', `Section ${name} starts at byte ${offset}, which is not 8-byte aligned.`, {
          section: name,
          word,
        }),
      );
    }

    const expected = expectedLength(name, counts);
    if (name in shadowOf) {
      const shadowed = shadowOf[name as keyof typeof shadowOf];
      const primary = entries[shadowed]!.length;
      if (length !== primary * 2) {
        issues.push(
          issue(
            'TFN2_SHADOW_LENGTH',
            `Section ${name} has ${length} bytes; the shadow of ${shadowed} (${primary} bytes) has ${primary * 2}.`,
            {
              section: name,
              word: word + 1,
            },
          ),
        );
      }
    } else if (expected !== undefined && length !== expected) {
      issues.push(
        issue('TFN2_SECTION_LENGTH', `Section ${name} has ${length} bytes; the header's counts give ${expected}.`, {
          section: name,
          word: word + 1,
        }),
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
        issue(
          'TFN2_FACE_INFO_INVALID',
          `faceInfo of face ${face} is 0x${info.toString(16)}: a reserved bit, map bit or cause is set.`,
          {
            section: 'faceInfo',
            face,
          },
        ),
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
      issue(
        'TFN2_FACE_INFO_INVALID',
        `Header word 52 counts ${fatalCount} fatal faces; faceInfo has ${fatalFaces.length}.`,
        {
          section: 'faceInfo',
          word: 52,
        },
      ),
    );
  }

  return { fatalFaces, issues };
};

/**
 * Decodes one `TFN2` part buffer (buffer version 3) into the face-table writer's neutral input.
 *
 * The decoder refuses a buffer whose magic, version (header word 1) or header size (word 2) it does not know, whose
 * section lengths disagree with the header's counts, whose shadows are not twice their section, or whose `faceInfo`
 * disagrees with the fatal-face count (word 52). It never refuses a buffer for its faces' content: that is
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
  const counts: Counts = {
    faces: word(36),
    loops: word(37),
    curves: word(38),
    trimPoles: word(39),
    surfaceWords: word(40),
    edges: word(41),
    edgePoints: word(42),
  };
  const { directory, issues } = readDirectory(bytes, header, counts);
  const directoryRefusal = refusal(issues);
  if (directoryRefusal) {
    return directoryRefusal;
  }

  const copy = (name: Tfn2Section): ArrayBuffer => {
    const { offset, length } = directory[name];
    return bytes.buffer.slice(bytes.byteOffset + offset, bytes.byteOffset + offset + length);
  };

  const faceInfo = new Uint32Array(copy('faceInfo'));
  const { fatalFaces, issues: faceInfoIssues } = readFaceInfo(faceInfo, word(52));
  let diagnostics: string[] = [];
  try {
    diagnostics = new TextDecoder('utf-8', { fatal: true })
      .decode(copy('diagnostics'))
      .split('\n')
      .filter((line) => line.length > 0);
  } catch {
    faceInfoIssues.push(
      issue('TFN2_DIAGNOSTICS_INVALID', 'The diagnostics section is not valid UTF-8.', { section: 'diagnostics' }),
    );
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
    sections: {
      faces: new Uint32Array(copy('faces')),
      surfaces: new Uint32Array(copy('surfaces')),
      loops: new Uint32Array(copy('loops')),
      curves: new Uint32Array(copy('curves')),
      trimPoles: new Float32Array(copy('trimPoles')),
      edges: new Uint32Array(copy('edges')),
      edgePoints: new Float32Array(copy('edgePoints')),
    },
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
