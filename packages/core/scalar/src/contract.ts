import type { ScalarProgram } from '#program.js';

/**
 * Why a parameter has its level: version 0's closed list of twenty, frozen at gate G2 (parametric § 3). The list is
 * append-only; on the wire a reason is its string. `transform-only` explains `pose`, `lifted` explains `exact`,
 * `no-rule`, `no-guard` and `anchors` explain `first-order`, `program-too-large`, `check-failed` and `at-base` explain
 * `first-order` or `structural`, and every other code explains `structural`. `at-base`: the program has every surface
 * the parameter moves, so what it says of them is right at the base; nothing says how far from it, or where every edge
 * goes.
 * @public
 */
export const scalarReasons = [
  'transform-only',
  'lifted',
  'no-rule',
  'anchors',
  'count',
  'equality',
  'rounding',
  'toggle',
  'text',
  'escape',
  'geometry-read',
  'unstable-structure',
  'program-too-large',
  'trace-diverged',
  'check-failed',
  'unused-at-base',
  'opted-out',
  'no-trace',
  'no-guard',
  'parity-unavailable',
  'at-base',
] as const;

/** One reason code. @public */
export type ScalarReason = (typeof scalarReasons)[number];

/**
 * The codes of a scalar-core issue (parametric § 11): a malformed program, a program over `scalarProgramLimits`, a
 * malformed guard and a malformed slot. They are wire-visible as the detail of the artifact issue
 * `BREP_TABLE_INVALID`.
 * @public
 */
export type ScalarIssueCode = 'PROGRAM_INVALID' | 'PROGRAM_TOO_LARGE' | 'GUARD_INVALID' | 'SLOT_INVALID';

/**
 * One problem a validator found. `instruction` is the index of the instruction it concerns and `guard` the index of
 * the guard, when it concerns one.
 * @public
 */
export type ScalarIssue = Readonly<{
  code: ScalarIssueCode;
  message: string;
  instruction?: number;
  guard?: number;
}>;

/**
 * How a parameter can be previewed. `pose` and `exact`: the program computes every word in its cone. `first-order`:
 * some words come from anchors. `structural`: only the kernel can answer.
 * @public
 */
export type ScalarLevel = 'pose' | 'exact' | 'first-order' | 'structural';

/**
 * One parameter slot, as parametric § 3 puts it on the wire. The slot value is the finite number at `pointer`, in its
 * declared unit, times `scale`: the binding rule of the field program's uniform slots. A pointer names one number; a
 * vector parameter's component has its own pointer (`/size/0`). Boolean, integer and text parameters are
 * `structural` in version 0 and have no slot.
 * @public
 */
export type ScalarSlot = Readonly<{
  name: string;
  /** JSON pointer into the parameter object, such as `/width`. */
  pointer: string;
  scale: number;
  /** The slot value the base table was extracted at. */
  base: number;
  level: ScalarLevel;
  reason: ScalarReason;
  /** Source site or operation, for people and agents. */
  detail?: string;
  /** Advisory guard-valid range of the slot value when it moves alone. Never the test: guards are. */
  // oxlint-disable-next-line tau-lint/no-bare-time-identifier -- the charter's artifact field: a range of slot values, not time.
  interval?: readonly [number, number];
}>;

/** A parameter that has no slot: a boolean, text, an enumeration or a count. @public */
export type ScalarStructural = Readonly<{
  pointer: string;
  reason: ScalarReason;
  detail?: string;
}>;

/**
 * Where a guard comes from, which fixes its least margin (D30, G2 ruling 7): `rule` and `topology` 1e-4 mm, `solve` a
 * residual under 1e-6 mm, `script` none. These four are the only sources; a hand-written lift rule's guard is `rule`.
 * @public
 */
export type ScalarGuardSource = 'script' | 'rule' | 'topology' | 'solve';

/**
 * A guard: register `reg` must stay finite and strictly above `margin`. `margin` is at least its source's default in
 * `scalarGuardMargins`; a producer may raise it, never lower it, and evaluation never uses less than the default.
 * @public
 */
export type ScalarGuard = Readonly<{
  reg: number;
  margin: number;
  source: ScalarGuardSource;
  /** Indices of the slots the guard depends on. */
  slots: readonly number[];
  /** For people and agents (the header's `guardNames`); optional on the wire. */
  name?: string;
}>;

/**
 * What a producer says of one register, so that its bound of rounding is not the one of its instruction.
 *
 * - `given`: a number of the script. The kernel gets the same double.
 * - `turn`: an angle brought to its branch by whole turns from `angle`, an angle of two numbers or the sum or difference of
 *   two such. `branch` is above zero while it is within nine tenths of half a turn of its base.
 * - `solved`: a point that an iterated solve found. `residual` is the most it leaves of its `equations`, held under `limit`, and
 *   `isolation` the root of a lower bound on the least eigenvalue of their gradients' sum of squares.
 *
 * A register without a name has the rule of its instruction: a name that is missing may refuse a step, and never draws one.
 * @public
 */
export type ScalarName =
  | Readonly<{ name: 'given'; reg: number }>
  | Readonly<{ name: 'turn'; reg: number; angle: number; branch: number }>
  | Readonly<{
      name: 'solved';
      point: readonly [number, number, number];
      limit: number;
      residual: number;
      isolation: number;
      equations: number;
    }>;

/** One register the host reads after evaluation (a table word or an instance transform component). @public */
export type ScalarOutput = Readonly<{ reg: number }>;

/**
 * The part of a parametric artifact that preview planning reads. A parametric artifact satisfies it as it stands;
 * a field program maps onto it as slots with no program.
 * @public
 */
export type ScalarPreviewSubject = Readonly<{
  slots: readonly ScalarSlot[];
  structural?: readonly ScalarStructural[];
  program?: ScalarProgram;
  outputs?: readonly ScalarOutput[];
  guards?: readonly ScalarGuard[];
  /** What bounds the rounding of `program`. A program without it is never drawn. */
  names?: readonly ScalarName[];
}>;
