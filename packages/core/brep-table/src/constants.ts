/**
 * Constants of `tau.face-table/1` (face-table-v1.md): format tags, magics, record sizes, kinds, flags and limits.
 * Every value here is part of the frozen wire contract (gate G2, ruling 4) unless its JSDoc says otherwise.
 */

/**
 * The runtime artifact kind that carries a face table (owner ruling Q4).
 *
 * @public
 */
export const brepTableKind = 'brep-table';

/**
 * The media type of a `brep-table` artifact (owner ruling Q4).
 *
 * @public
 */
export const brepTableMediaType = 'model/vnd.tau.brep-table';

/**
 * The header `format` tag of a face table.
 *
 * @public
 */
export const faceTableFormat = 'tau.face-table/1';

/**
 * The header `format` tag of a parametric artifact, whose container nests a face table (parametric-v0.md § 2).
 *
 * @public
 */
export const parametricFormat = 'tau.parametric/0';

/**
 * Prefix word 0 of each container family, as little-endian `u32` (face-table-v1.md § 2, § 4).
 *
 * @public
 */
export const faceTableMagic = {
  /** A bare face table, `TFT1`. */
  table: 0x31_54_46_54,
  /** A parametric artifact, `TPA0`. */
  artifact: 0x30_41_50_54,
  /** The word directory at the start of the `surface` block, `TWD1`. */
  directory: 0x31_44_57_54,
} as const;

/** The version 0 (built) table magic `TFT0`, refused with `TABLE_VERSION_UNSUPPORTED`. */
export const magicTft0 = 0x30_54_46_54;

/** Prefix word 1. */
export const prefixVersion = 1;

/**
 * `NONE` in a `u32` word.
 *
 * @public
 */
export const none = 0xff_ff_ff_ff;

/** Bytes of the container prefix. */
export const prefixBytes = 16;

/** Record sizes in 32-bit words. */
export const recordWords = {
  face: 16,
  faceBox: 6,
  loopBox: 4,
  loop: 4,
  curve: 8,
  trimPole: 3,
  edge: 4,
  edgePoint: 3,
  instance: 16,
  material: 8,
  directoryHead: 16,
  directoryPart: 16,
  frame: 12,
  booleanHead: 4,
  booleanTree: 4,
} as const;

/**
 * Face kinds (face-table-v1.md § 6). Kinds 8 and 9 are frozen, provisional until their first fixtures are admitted
 * (G2 ruling 4). Kinds 5 and 6 are retired and kind 10 (`helix`) is reserved with no layout.
 *
 * @public
 */
export const faceKind = {
  plane: 0,
  cylinder: 1,
  cone: 2,
  sphere: 3,
  torus: 4,
  bezierSet: 7,
  revgen: 8,
  offsetOf: 9,
} as const;

/**
 * A face kind a table may hold.
 *
 * @public
 */
export type FaceKind = (typeof faceKind)[keyof typeof faceKind];

/** Retired kinds 5 (extrusion) and 6 (revolution). */
export const retiredFaceKinds: ReadonlySet<number> = new Set([5, 6]);

/** Reserved kind 10 (`helix`), refused with `TABLE_FACE_KIND_RESERVED`. */
export const reservedFaceKind = 10;

/**
 * Face flags, word 4 of a face record (face-table-v1.md § 5.1).
 *
 * @public
 */
export const faceFlag = {
  reversed: 1,
  closedU: 2,
  closedV: 4,
  untrimmed: 8,
  vray: 16,
  fitted: 32,
  approximatedTrims: 64,
} as const;

/** Every face flag bit the contract defines. */
export const faceFlagMask = 0x7f;

/**
 * Trim curve types, bits 0 to 7 of a curve header (face-table-v1.md § 5.5). Type 3 is frozen, provisional and
 * lift-produced only.
 *
 * @public
 */
export const curveType = { line: 0, arc: 1, bezier: 2, intersection: 3 } as const;

/**
 * A trim curve type a table may hold.
 *
 * @public
 */
export type CurveType = (typeof curveType)[keyof typeof curveType];

/** Curve header flag bit 16 of a type 2 curve: rational (all weights 1 when clear). */
// oxlint-disable-next-line no-bitwise -- A flag bit of the curve header word.
export const curveRationalFlag = 1 << 16;

/** Type flag bits a type 3 curve may set: form, branch, two roots, start fold, end fold (bits 16 to 20). */
// oxlint-disable-next-line no-bitwise -- The flag bits of an intersection curve's header word.
export const intersectionFlagMask = 0x1f << 16;

/** Loop flag bit 0: the face's outer wire. */
export const loopOuterFlag = 1;

/** Instance flag bits (face-table-v1.md § 7.1). */
export const instanceFlag = { hidden: 1, operand: 2 } as const;

/** Material flag bit 0: `authored` (face-table-v1.md § 7.2). */
export const materialAuthoredFlag = 1;

/** Directory flag bits, word 9 of the word directory (face-table-v1.md § 4). */
export const directoryFlag = { booleans: 1, lines: 2, untrimmedOnly: 4 } as const;

/** Postfix operators of the `booleans` sidecar (face-table-v1.md § 7.3). */
export const booleanOperator = { fuse: -1, cut: -2, intersect: -3, halfSpace: -4 } as const;

/**
 * Limits of face-table-v1.md § 11. A table over a limit is refused with `TABLE_LIMIT_EXCEEDED`; a Bézier degree over
 * 13 is `TABLE_SURFACE_RECORD_INVALID` (G2 ruling 17, D23).
 *
 * @public
 */
export const faceTableLimits = {
  facesPerPart: 65_536,
  parts: 65_536,
  instances: 1_048_576,
  globalFaces: 2 ** 32 - 2,
  loopsPerFace: 4096,
  curvesPerLoop: 65_536,
  bezierDegree: 13,
  patchesPerFace: 4096,
  revgenPieces: 4096,
  trimDegree: 3,
  booleanLeaves: 512,
  pointsPerEdge: 65_536,
  materials: 65_536,
  surfaceBlockBytes: 64 * 2 ** 20,
  linesBlockBytes: 64 * 2 ** 20,
  headerBytes: 16 * 2 ** 20,
  tableBytes: 256 * 2 ** 20,
} as const;

/** Sections of a part in the `surface` block, in directory order (face-table-v1.md § 4, words 1 to 7). */
export const partSurfaceSections = [
  'faces',
  'faceBoxes',
  'loopBoxes',
  'surfaces',
  'loops',
  'curves',
  'trimPoles',
] as const;

/** Sections of a part in the `lines` block. */
export const partLineSections = ['edges', 'edgePoints'] as const;

/** Host-only id sections of a part, present exactly when `ids.complete` is false (face-table-v1.md § 5.9). */
export const partIdSections = ['faceIds', 'edgeIds'] as const;

/** Top-level sections of the `surface` block. */
export const topSurfaceSections = ['directory', 'instances', 'materials', 'booleans'] as const;

/**
 * A part section the face table defines.
 *
 * @public
 */
export type PartSection =
  | (typeof partSurfaceSections)[number]
  | (typeof partLineSections)[number]
  | (typeof partIdSections)[number];

/**
 * The host-only program sections of a `TPA0` artifact, top-level, after the table's sections and outside both blocks,
 * in body order (parametric-v0.md § 2). A `TFT1` table holds none of them.
 *
 * @public
 */
export const programSections = [
  'programOps',
  'programArgs',
  'programConstants',
  'outputs',
  'guards',
  'guardSlots',
  'names',
] as const;

/** The program section an artifact may leave out. A program without it is never drawn: nothing bounds its rounding. */
export const optionalProgramSection = 'names';

/**
 * A program section of a parametric artifact.
 *
 * @public
 */
export type ProgramSection = (typeof programSections)[number];

/**
 * A section name of the JSON section directory.
 *
 * @public
 */
export type SectionName = PartSection | (typeof topSurfaceSections)[number] | ProgramSection;

/**
 * The element type a section directory entry declares.
 *
 * @public
 */
export type SectionElement = 'u32' | 'i32' | 'f32' | 'mixed32' | 'u8' | 'f64';

/** Element type and record size in bytes of every section. */
export const sectionInfo: Readonly<Record<SectionName, { element: SectionElement; recordBytes: number }>> = {
  directory: { element: 'u32', recordBytes: 4 },
  faces: { element: 'mixed32', recordBytes: recordWords.face * 4 },
  faceBoxes: { element: 'f32', recordBytes: recordWords.faceBox * 4 },
  loopBoxes: { element: 'f32', recordBytes: recordWords.loopBox * 4 },
  surfaces: { element: 'mixed32', recordBytes: 4 },
  loops: { element: 'u32', recordBytes: recordWords.loop * 4 },
  curves: { element: 'mixed32', recordBytes: recordWords.curve * 4 },
  trimPoles: { element: 'f32', recordBytes: recordWords.trimPole * 4 },
  instances: { element: 'mixed32', recordBytes: recordWords.instance * 4 },
  materials: { element: 'mixed32', recordBytes: recordWords.material * 4 },
  booleans: { element: 'mixed32', recordBytes: 4 },
  edges: { element: 'u32', recordBytes: recordWords.edge * 4 },
  edgePoints: { element: 'f32', recordBytes: recordWords.edgePoint * 4 },
  faceIds: { element: 'i32', recordBytes: 4 },
  edgeIds: { element: 'i32', recordBytes: 4 },
  programOps: { element: 'u8', recordBytes: 1 },
  programArgs: { element: 'u32', recordBytes: 4 },
  programConstants: { element: 'f64', recordBytes: 8 },
  outputs: { element: 'u32', recordBytes: 16 },
  // Four u32 then an f64 margin (parametric-v0.md § 6): its 8-byte alignment holds because a record is 24 bytes.
  guards: { element: 'mixed32', recordBytes: 24 },
  guardSlots: { element: 'u32', recordBytes: 4 },
  names: { element: 'u32', recordBytes: 32 },
};

/**
 * Caps a parametric artifact's validator owns (parametric-v0.md § 9; PA-1): outputs and the bytes of the program
 * sections. The instruction, constant and guard caps are `@taucad/scalar-core`'s `scalarProgramLimits`. Over a cap is
 * `PROGRAM_TOO_LARGE`.
 *
 * @public
 */
export const parametricLimits = {
  outputs: 1_048_576,
  programSectionBytes: 8 * 2 ** 20,
} as const;
