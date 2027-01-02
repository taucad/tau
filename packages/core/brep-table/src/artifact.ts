/**
 * The parametric artifact `tau.parametric/0` (parametric-v0.md): the decoded shape of a `TPA0` container, its input to
 * the writer, and the codes its validator adds to the table's. The program, slots and guards are
 * `@taucad/scalar-core`'s types as shipped (PA-1); the container, the outputs and the capability rules are this
 * package's.
 */

import type {
  ScalarGuard,
  ScalarName,
  ScalarIssueCode,
  ScalarProgram,
  ScalarSlot,
  ScalarStructural,
} from '@taucad/scalar-core';

import type { TableIssueCode } from '#issues.js';
import type { FaceTable } from '#table.js';

/**
 * The codes the artifact validator adds to the table's (parametric-v0.md § 11). Append-only.
 *
 * @public
 */
export const artifactIssueCodes = [
  'ARTIFACT_FORMAT_UNSUPPORTED',
  'ARTIFACT_CAPABILITY_INVALID',
  'ARTIFACT_STRUCTURE_MISMATCH',
  'OUTPUT_TARGET_INVALID',
  'OUTPUT_DUPLICATE',
  'SLOT_REASON_UNKNOWN',
] as const;

/**
 * A code of the artifact validator that is neither a table code nor `@taucad/scalar-core`'s.
 *
 * @public
 */
export type ArtifactIssueCode = (typeof artifactIssueCodes)[number];

/**
 * Any code `readParametricArtifact` and `writeParametricArtifact` report: a table code for the nested table and the
 * container, an artifact code, or a scalar-core code (`PROGRAM_`, `GUARD_`, `SLOT_`).
 *
 * @public
 */
export type ParametricIssueCode = TableIssueCode | ArtifactIssueCode | ScalarIssueCode;

/**
 * The rule number an artifact issue reports: 100 plus the section of parametric-v0.md that states the rule, so issues
 * sort after the nested table's (rules 1 to 15) and in section order.
 */
export const artifactRule = {
  capability: 101,
  format: 102,
  slots: 103,
  program: 104,
  outputs: 105,
  guards: 106,
  size: 109,
} as const;

/**
 * The sections a program output may write (parametric-v0.md § 5). Derived sections are not among them (T5, D32).
 *
 * @public
 */
export type WritableSection = 'faces' | 'surfaces' | 'curves' | 'trimPoles';

/**
 * One program output (parametric-v0.md § 5): register `reg` written into a word of the artifact's own table, or into a
 * component (0 to 11) of an instance transform. `angle` marks a word compared modulo 2π by checks.
 *
 * @public
 */
export type ArtifactOutput =
  | Readonly<{
      reg: number;
      part: number;
      section: WritableSection;
      /** The word index within that part's section. */
      word: number;
      angle?: true;
      instance?: never;
      component?: never;
    }>
  | Readonly<{
      reg: number;
      instance: number;
      component: number;
      part?: never;
      section?: never;
      word?: never;
      angle?: never;
    }>;

/**
 * Who wrote the artifact.
 *
 * @public
 */
export type ArtifactProducer = Readonly<{ kernel: string; kernelVersion: string; tracer?: string; lift?: string }>;

/**
 * An unrolled solve the program holds (parametric-v0.md § 1).
 *
 * @public
 */
export type ArtifactSolve = Readonly<{
  kind: 'gauss-newton';
  iterations: number;
  vertices: number;
  seed: 'base-vertex';
}>;

/**
 * The base-point check of every output word against the kernel's word in the same build (parametric-v0.md § 8).
 *
 * @public
 */
export type ArtifactChecked = Readonly<{ base: Readonly<{ maxWordError: number; words: number }> }>;

type ArtifactBase = Readonly<{
  format: 'tau.parametric/0';
  producer: ArtifactProducer;
  table: FaceTable;
  /** Equal to `table.header.structure` (T1). */
  structure: string;
  slots: readonly ScalarSlot[];
  structural: readonly ScalarStructural[];
}>;

type Untraced = Readonly<{
  program?: undefined;
  outputs?: undefined;
  guards?: undefined;
  names?: undefined;
  solves?: undefined;
  checked?: undefined;
  notLifted?: undefined;
}>;

/**
 * Capability `table`: every parameter structural (reason `no-trace`, `opted-out`, `trace-diverged` or
 * `parity-unavailable`); no program and no booleans.
 *
 * @public
 */
export type TableArtifact = ArtifactBase & Untraced & Readonly<{ capability: 'table' }>;

/**
 * Capability `anchors`: a table that keeps T1 with its structure signature; slots `first-order` or `structural`.
 *
 * @public
 */
export type AnchorsArtifact = ArtifactBase & Untraced & Readonly<{ capability: 'anchors' }>;

/**
 * Capability `traced`: slots, a word program, outputs and guards. Outputs apply only to this artifact's own table,
 * never to another build's, whatever the signatures (G2 ruling 5).
 *
 * @public
 */
export type TracedArtifact = ArtifactBase &
  Readonly<{
    capability: 'traced';
    program: ScalarProgram;
    outputs: readonly ArtifactOutput[];
    /** Each guard's optional `name` is the header's `guardNames` entry. */
    guards: readonly ScalarGuard[];
    /** What bounds the rounding of single registers. Without it every step goes to the kernel. */
    names?: readonly ScalarName[];
    solves?: readonly ArtifactSolve[];
    checked: ArtifactChecked;
    /** Float words kept from the base table, counted by reason. */
    notLifted?: Readonly<Record<string, number>>;
  }>;

/**
 * A decoded parametric artifact.
 *
 * @public
 */
export type ParametricArtifact = TableArtifact | AnchorsArtifact | TracedArtifact;

/**
 * An artifact to write: its table as `TFT1` bytes from `writeFaceTable`, or as `readFaceTable` read them; `structure`
 * is taken from that table.
 *
 * @public
 */
export type ParametricInput<A extends ParametricArtifact = ParametricArtifact> = A extends unknown
  ? Omit<A, 'table' | 'structure'> & Readonly<{ table: Uint8Array<ArrayBuffer> | FaceTable }>
  : never;

/** The kinds of a name record's first word, by code. Its registers follow, in the order listed, and zeros. */
export const nameKinds = ['given', 'turn', 'solved'] as const;

/** Output word 1: bits 0 to 3 the target, bit 4 `angle`, bits 8 to 15 the section. */
export const outputBits = { targetMask: 0xf, angle: 0x10, sectionShift: 8, sectionMask: 0xff_00 } as const;

/** Section codes of an output (parametric-v0.md § 5, word 1 bits 8 to 15). */
export const outputSections: readonly WritableSection[] = ['faces', 'surfaces', 'curves', 'trimPoles'];

/** Guard sources by their binary code (parametric-v0.md § 6). */
export const guardSources = ['script', 'rule', 'topology', 'solve'] as const;
