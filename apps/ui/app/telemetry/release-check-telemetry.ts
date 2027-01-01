/**
 * The count of release checks: what the kernel's table said of the program that drew a parameter drag in the BRep view.
 * A wrong program is caught, and its parameters demoted, in the tab alone; this is how anyone else learns of it.
 *
 * One event is one comparison. It says what was found, whether a drag or a typed value led to it, which of the lift's
 * rules the program rests on, and how large the difference and how slow the slowest steps were, in buckets. Every
 * value is from a closed list but the two versions, which have to look like one. It never carries source, a parameter's
 * name or value, a file, a model or a hash: a guard's name may quote the script, so names are only ever matched against
 * the list here.
 *
 * It goes through the app's analytics client, which captures nothing while analytics are not admitted. The client adds
 * fields of its own, and `#lib/posthog.lib` takes those that hold the page's address, which names the project, out.
 *
 * @module
 */

import type { LiftFamilyName, LiftRuleName } from '@taucad/brep-lift-core';
import type { TableCheck } from '@taucad/brep-lift-core/check';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { Analytics } from '#hooks/use-analytics.js';
import { bucketOf, differenceOf, spendAllowance } from '#utils/release-check-rules.js';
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
 * the eye. A `differs` in the first bucket is an angle; faces that do not pair off are `faces`, whatever else differs.
 */
const differenceEdges = [0.0001, 0.001, 0.01, 0.1, 1] as const;
const differenceNames = ['to-0.0001', 'to-0.001', 'to-0.01', 'to-0.1', 'to-1', 'over-1'] as const;
/** The check's line of an angle, its smallest: `liftAngleTolerance`, whose module this does not load for one number. */
export const angleTolerance = 1e-6;
/** The slowest step, in milliseconds: the line of a small model, of a large one, and one and two frames at 60 Hz. */
const stepEdges = [4, 8, 16, 33] as const;
const stepNames = ['to-4', 'to-8', 'to-16', 'to-33', 'over-33'] as const;

/** A release such as `1.12.0` or `1.12.0-beta.4`, and the lift's own `brep-lift/0`. */
const versionPattern = /^(?:\d{1,4}\.){2}\d{1,4}(?:-[a-z]{1,10}\.\d{1,4})?$/;
const liftPattern = /^brep-lift\/\d{1,4}$/;
const closedVersion = (version: string | undefined, pattern: RegExp): string =>
  version === undefined ? 'none' : pattern.test(version) ? version : 'other';

/** What led to a build: the release of a drag, or any other change of a value, most often a typed one. */
export type ReleaseCheckSource = 'drag' | 'typed';

/** One comparison of a program with the table the kernel built. */
export type ReleaseCheckRecord = Readonly<{
  /** What was found; absent when the comparison could not be made. */
  check?: Pick<TableCheck, 'outcome' | 'maxError'>;
  /** Whether the kernel's table has other faces than the program's. */
  hasOtherFaces?: boolean;
  source: ReleaseCheckSource;
  /** The program that was compared; absent when the page no longer knows it. */
  program?: Pick<TracedArtifact, 'guards' | 'producer'>;
  /** The slowest step the program drew since the last drag counted, in milliseconds; absent when it drew none. */
  slowestStep?: number;
  /** The same, without the first 30 steps drawn of the model, in which the browser still compiles the code. */
  slowestWarmStep?: number;
}>;

/** The properties the count sends, and no others. */
export type ReleaseCheckProperties = Readonly<{
  outcome: ReleaseCheckOutcome;
  source: ReleaseCheckSource;
  rules: readonly CountedRule[];
  /** `none` where nothing was compared, `faces` where a face is missing, one too many or of another kind. */
  difference: (typeof differenceNames)[number] | 'faces' | 'none';
  /** `none` for a typed value, and for a drag the kernel drew. */
  slowest_step_ms: (typeof stepNames)[number] | 'none';
  /** `none` also while the model has had no more than 30 steps. */
  slowest_step_after_30_ms: (typeof stepNames)[number] | 'none';
  kernel_version: string;
  lift_version: string;
}>;

const differenceName = ({
  check,
  hasOtherFaces = false,
}: Pick<ReleaseCheckRecord, 'check' | 'hasOtherFaces'>): ReleaseCheckProperties['difference'] => {
  const difference =
    check === undefined ? 'none' : differenceOf(differenceEdges, angleTolerance, { ...check, hasOtherFaces });
  return typeof difference === 'number' ? differenceNames[difference]! : difference;
};

const stepName = (milliseconds: number | undefined): ReleaseCheckProperties['slowest_step_ms'] =>
  milliseconds === undefined ? 'none' : stepNames[bucketOf(stepEdges, milliseconds)]!;

/**
 * What is sent of a comparison.
 *
 * @param record - The comparison.
 * @returns The event's properties.
 */
export const releaseCheckProperties = (record: ReleaseCheckRecord): ReleaseCheckProperties => {
  const { check, program, source, slowestStep, slowestWarmStep } = record;
  return {
    outcome: check?.outcome ?? 'unchecked',
    source,
    rules: program === undefined ? [] : countedRulesOf(program.guards),
    difference: differenceName(record),
    slowest_step_ms: stepName(slowestStep),
    slowest_step_after_30_ms: stepName(slowestWarmStep),
    kernel_version: closedVersion(program?.producer.kernelVersion, versionPattern),
    lift_version: closedVersion(program?.producer.lift, liftPattern),
  };
};

/** A `differs` has an allowance of its own: however many others there are, they hold none of them back. */
const allowances: Record<'differs' | 'other', SendAllowance> = { differs: undefined, other: undefined };

/**
 * Count one comparison. Never throws.
 *
 * @param analytics - The app's analytics client.
 * @param record - The comparison.
 */
export const recordReleaseCheck = (analytics: Analytics, record: ReleaseCheckRecord): void => {
  const kind = record.check?.outcome === 'differs' ? 'differs' : 'other';
  const { allowance, isAllowed } = spendAllowance(allowances[kind], performance.now());
  allowances[kind] = allowance;
  if (!isAllowed) {
    return;
  }
  try {
    analytics.capture(releaseCheckEventName, releaseCheckProperties(record));
  } catch {
    // Optional analytics never break a parameter edit.
  }
};

/* eslint-enable @typescript-eslint/naming-convention -- restore application naming rules. */
