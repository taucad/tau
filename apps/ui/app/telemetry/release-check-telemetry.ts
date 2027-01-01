/**
 * The count of release checks: what the kernel's table said of the program that drew a parameter drag in the BRep view.
 * A wrong program is caught, and its parameters demoted, in the tab alone; this is how anyone else learns of it.
 *
 * One event is one comparison. It says what was found, which of the lift's rules the program rests on, and how large
 * the difference and how slow the slowest step was, in buckets. Every value is from a closed list but the two versions,
 * which have to look like one. It never carries source, a parameter's name or value, a file, a model or a hash: a
 * guard's name may quote the script, so names are only ever matched against the list here.
 *
 * It reports through a capture the analytics boundary connects while it admits analytics, as the attachment intake
 * counter does. Nothing is captured while analytics are not admitted.
 *
 * @module
 */

import type { LiftFamilyName, LiftRuleName } from '@taucad/brep-lift-core';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import type { TracedArtifact } from '@taucad/brep-table-core';
import { bucketOf, spendAllowance } from '#utils/release-check-rules.js';
import type { SendAllowance } from '#utils/release-check-rules.js';

/* eslint-disable @typescript-eslint/naming-convention -- event and property names are analytics wire names. */

/** The count's event name. */
export const releaseCheckEventName = 'parameter_release_check';

/** What a comparison found: the check's own answers, or `unchecked` for one that could not be made. */
export type ReleaseCheckOutcome = TableCheck['outcome'] | 'unchecked';

/** The rule families that leave a guard in a program, by how the lift begins the names of their guards. */
const familyGuards = {
  profile: /^(?:profile|outline|scale|(?:tangent )?arc|(?:rounded )?rectangle)\b/,
  extrude: /^extrude:/,
  revolve: /^revolve\b/,
  sphere: /^sphere:/,
  shell: /^shell\b|^\S*\.shell: /,
  'fillet-revolved': /^fillet:|^\S*\.fillet: |: the corner of a fillet /,
  boolean: /^a 2D boolean\b|^\S*\.(?:fuse|cut|intersect)\b/,
  finder: /^finder:/,
} as const satisfies Partial<Record<LiftFamilyName, RegExp>>;

/** The clauses of a finder, which its guards name last. */
const finderClauses = [
  'faces.inPlane',
  'faces.parallelTo',
  'edges.inPlane',
  'edges.inDirection',
  'edges.parallelTo',
  'edges.inBox',
  'edges.ofLength',
  'edges.when',
] as const satisfies readonly LiftRuleName[];

/** A rule the count can name: a family of the lift's rules, or a clause of a finder. */
export type CountedRule = keyof typeof familyGuards | (typeof finderClauses)[number];

/** Families and clauses in the order they are sent in. */
const countedRules: ReadonlyArray<readonly [CountedRule, (name: string) => boolean]> = [
  ...(Object.keys(familyGuards) as Array<keyof typeof familyGuards>).map(
    (family) => [family, (name: string) => familyGuards[family].test(name)] as const,
  ),
  ...finderClauses.map(
    (clause) => [clause, (name: string) => name.startsWith('finder:') && name.endsWith(` ${clause}`)] as const,
  ),
];

/**
 * The rules a program rests on, as far as its guards say: a rule with no guard of its own (a translation, a rotation)
 * is in none. The script's own guards quote the script, so they are not looked at.
 *
 * @param guards - The program's guards.
 * @returns Names of the closed list, each once.
 */
export const countedRulesOf = (guards: TracedArtifact['guards']): CountedRule[] => {
  const names = guards.flatMap(({ source, name }) => (source === 'script' || name === undefined ? [] : [name]));
  return countedRules.flatMap(([rule, isNamed]) => (names.some((name) => isNamed(name)) ? [rule] : []));
};

/**
 * The largest difference, in mm or radians. 0.0001 is the pass line of a length, and over 0.01 a picture is wrong to
 * the eye. A `differs` in the first bucket is an angle, or a face too many or too few.
 */
const differenceEdges = [0.0001, 0.001, 0.01, 0.1, 1] as const;
const differenceNames = ['to-0.0001', 'to-0.001', 'to-0.01', 'to-0.1', 'to-1', 'over-1'] as const;
/** The slowest step, in milliseconds: the line of a small model, of a large one, and one and two frames at 60 Hz. */
const stepEdges = [4, 8, 16, 33] as const;
const stepNames = ['to-4', 'to-8', 'to-16', 'to-33', 'over-33'] as const;

/** A release such as `1.12.0` or `1.12.0-beta.4`, and the lift's own `brep-lift/0`. */
const versionPattern = /^(?:\d{1,4}\.){2}\d{1,4}(?:-[a-z]{1,10}\.\d{1,4})?$/;
const liftPattern = /^brep-lift\/\d{1,4}$/;
const closedVersion = (version: string | undefined, pattern: RegExp): string =>
  version === undefined ? 'none' : pattern.test(version) ? version : 'other';

/** One comparison of a program with the table the kernel built. */
export type ReleaseCheckRecord = Readonly<{
  /** What was found; absent when the comparison could not be made. */
  check?: Pick<TableCheck, 'outcome' | 'maxError'>;
  /** The program that was compared; absent when the page no longer knows it. */
  program?: Pick<TracedArtifact, 'guards' | 'producer'>;
  /** The slowest step the program drew since the last comparison, in milliseconds; absent when it drew none. */
  slowestStep?: number;
}>;

/** The properties the count sends, and no others. */
export type ReleaseCheckProperties = Readonly<{
  outcome: ReleaseCheckOutcome;
  rules: readonly CountedRule[];
  /** `none` where nothing was compared. */
  difference: (typeof differenceNames)[number] | 'none';
  /** `none` where the program drew no step since the last comparison: a typed value, or a drag the kernel drew. */
  slowest_step_ms: (typeof stepNames)[number] | 'none';
  kernel_version: string;
  lift_version: string;
}>;

/**
 * What is sent of a comparison.
 *
 * @param record - The comparison.
 * @returns The event's properties.
 */
export const releaseCheckProperties = ({
  check,
  program,
  slowestStep,
}: ReleaseCheckRecord): ReleaseCheckProperties => ({
  outcome: check?.outcome ?? 'unchecked',
  rules: program === undefined ? [] : countedRulesOf(program.guards),
  difference:
    check === undefined || check.outcome === 'no-claim'
      ? 'none'
      : differenceNames[bucketOf(differenceEdges, check.maxError)]!,
  slowest_step_ms: slowestStep === undefined ? 'none' : stepNames[bucketOf(stepEdges, slowestStep)]!,
  kernel_version: closedVersion(program?.producer.kernelVersion, versionPattern),
  lift_version: closedVersion(program?.producer.lift, liftPattern),
});

/** Captures one event and says whether it did. */
export type ReleaseCheckCapture = (event: string, properties: Readonly<Record<string, unknown>>) => boolean;

let capture: ReleaseCheckCapture | undefined;
/** A `differs` has an allowance of its own: however many others there are, they hold none of them back. */
const allowances: Record<'differs' | 'other', SendAllowance> = { differs: undefined, other: undefined };

/**
 * Count one comparison. A no-op until the analytics boundary connects a capture; never throws.
 *
 * @param record - The comparison.
 */
export const recordReleaseCheck = (record: ReleaseCheckRecord): void => {
  if (capture === undefined) {
    return;
  }
  const kind = record.check?.outcome === 'differs' ? 'differs' : 'other';
  const { allowance, isAllowed } = spendAllowance(allowances[kind], performance.now());
  allowances[kind] = allowance;
  if (!isAllowed) {
    return;
  }
  try {
    capture(releaseCheckEventName, releaseCheckProperties(record));
  } catch {
    // Optional analytics never break a parameter edit.
  }
};

/**
 * Start counting through `next`; the analytics boundary calls this each time the host admits analytics.
 *
 * @param next - Captures one event and says whether it did.
 */
export const connectReleaseCheckTelemetry = (next: ReleaseCheckCapture): void => {
  capture = next;
};

/** Stop counting; the analytics boundary calls this when analytics are withdrawn. */
export const disconnectReleaseCheckTelemetry = (): void => {
  capture = undefined;
};

/* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
