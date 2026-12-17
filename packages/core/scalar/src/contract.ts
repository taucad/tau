import type { ScalarProgram } from '#program.js';

/**
 * Why a parameter has its level, version 0 of the list (G2 freezes it). `transform-only`, `lifted`, `no-rule` and
 * `anchors` explain live levels; every other code explains `structural`.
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
] as const;

/** One reason code. @public */
export type ScalarReason = (typeof scalarReasons)[number];

/**
 * How a parameter can be previewed. `pose` and `exact`: the program computes every word in its cone. `first-order`:
 * some words come from anchors. `structural`: only the kernel can answer.
 * @public
 */
export type ScalarLevel = 'pose' | 'exact' | 'first-order' | 'structural';

/**
 * What values a slot holds. `real` (the default) any finite number; `integer` and `natural` (non-negative) whole
 * numbers after scaling; `boolean` a parameter that is `true` or `false`, held as 1 or 0. The last three are proposed
 * additions so that a field program's typed uniforms are slots too; G2 decides.
 * @public
 */
export type ScalarSlotDomain = 'real' | 'integer' | 'natural' | 'boolean';

/**
 * One parameter slot. The slot value is the parameter value at `pointer`, in its declared unit, times `scale`: the
 * binding rule of the field program's uniform slots.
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
  /** Proposed: the slot reads one component of an array parameter of exactly `count` numbers. */
  component?: Readonly<{ index: number; count: number }>;
  /** Proposed: the values the slot holds. Absent means `real`. */
  domain?: ScalarSlotDomain;
}>;

/** A parameter that has no slot: a boolean, text, an enumeration or a count. @public */
export type ScalarStructural = Readonly<{
  pointer: string;
  reason: ScalarReason;
  detail?: string;
}>;

/**
 * Where a guard comes from, which fixes its margin (D30): `rule` and `topology` 1e-4 mm, `solve` a residual under
 * 1e-6 mm, `script` none.
 * @public
 */
export type ScalarGuardSource = 'script' | 'rule' | 'topology' | 'solve';

/**
 * A guard: register `reg` must stay strictly above `margin`. A non-finite value fails.
 * @public
 */
export type ScalarGuard = Readonly<{
  reg: number;
  margin: number;
  source: ScalarGuardSource;
  /** Indices of the slots the guard depends on. */
  slots: readonly number[];
  name: string;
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
}>;
