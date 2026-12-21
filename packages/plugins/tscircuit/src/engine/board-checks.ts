/**
 * A board's positioned checks: tscircuit's own diagnostics, then the silkscreen checks, each placed on the board as a
 * marker of the electrical document (electronics viewer charter W6). The kernel's issues and the document's markers
 * come from this one list, so an issue's `details.marker` ({@link IssueMarkerDetails}) names the marker drawn for it.
 * Marker ids are numbered in this order and, like every `marker:` id, hold for one evaluation only.
 */

import { electricalMarkerIdSchema } from '@taucad/electrical';
import type { ElectricalMarkerId } from '@taucad/electrical';
import type { IssueMarkerDetails, KernelIssue } from '@taucad/runtime/types';
import { circuitDiagnostics } from '#engine/circuit-issues.js';
import { silkscreenIssues } from '#engine/silkscreen-checks.js';

/** Where a check is on the board, as the electrical document's marker records it. */
export type BoardCheckMarker = Readonly<{
  /** `marker:<n>`, numbered over the board's positioned checks. */
  id: ElectricalMarkerId;
  /** The board point, in the circuit's millimetres. */
  at: readonly [number, number];
  /** A stable code, such as `pad-pad-clearance` or `silkscreen-overlap`. */
  code: string;
  /** The layer the check concerns: a copper layer name, or a silkscreen side. */
  layer?: Readonly<{ kind: 'copper' | 'silkscreen'; name: string }>;
  /** Every circuit id the check names, for the marker's references. */
  sources: readonly string[];
}>;

/** One check: the issue the kernel reports and, when it has a board position, its marker. */
export type BoardCheck = Readonly<{ issue: KernelIssue; marker?: BoardCheckMarker }>;

/**
 * A circuit point `{ x, y }` with finite coordinates.
 *
 * @param value - The value to read.
 * @returns The point as `[x, y]`, or `undefined`.
 */
const pointOf = (value: unknown): readonly [number, number] | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const x: unknown = Reflect.get(value, 'x');
  const y: unknown = Reflect.get(value, 'y');
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)
    ? [x, y]
    : undefined;
};

/**
 * Every string in a record's values and their arrays, one level deep: the circuit ids it names.
 *
 * @param record - A circuit element or an issue's details.
 * @returns The strings, each once.
 */
const stringsIn = (record: Readonly<Record<string, unknown>>): string[] => [
  ...new Set(
    Object.values(record)
      .flatMap((value): unknown[] => (Array.isArray(value) ? (value as unknown[]) : [value]))
      .filter((value): value is string => typeof value === 'string'),
  ),
];

const stringOf = (record: Readonly<Record<string, unknown>>, key: string): string | undefined => {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
};

/**
 * The board's checks in marker order: tscircuit's diagnostics in circuit order, then the silkscreen checks. Each check
 * with a finite `details.center` gets the next marker, and its issue names it in `details.marker`.
 *
 * @param circuitJson - The settled circuit JSON of a circuit with a board.
 * @returns Each check's issue, with its marker when it has a board position.
 */
export const boardChecks = (circuitJson: ReadonlyArray<{ readonly type: string }>): BoardCheck[] => {
  const diagnostics = circuitDiagnostics(circuitJson).map(({ element, issue }) => {
    const own = stringOf(element, `${element.type}_id`);
    const code = (stringOf(element, 'error_type') ?? stringOf(element, 'warning_type') ?? element.type)
      .replace(/^pcb_/u, '')
      .replace(/_(?:error|warning)$/u, '')
      .replaceAll('_', '-');
    const layer = stringOf(element, 'layer');
    return {
      issue,
      at: pointOf(element['center']),
      code,
      ...(layer === undefined ? {} : { layer: { kind: 'copper', name: layer } as const }),
      sources: stringsIn(element).filter((value) => value !== own),
    };
  });
  const silkscreen = silkscreenIssues(circuitJson).map((issue) => {
    const details = issue.details as Readonly<Record<string, unknown>>;
    const layer = stringOf(details, 'layer');
    return {
      issue,
      at: pointOf(details['center']),
      code: stringOf(details, 'kind') ?? 'silkscreen',
      ...(layer === undefined ? {} : { layer: { kind: 'silkscreen', name: layer } as const }),
      sources: stringsIn(details),
    };
  });
  let next = 0;
  return [...diagnostics, ...silkscreen].map(({ issue, at, code, layer, sources }): BoardCheck => {
    if (at === undefined) {
      return { issue };
    }
    const id = electricalMarkerIdSchema.parse(`marker:${next}`);
    next += 1;
    return {
      issue: {
        ...issue,
        details: { ...(issue.details as Readonly<Record<string, unknown>>), marker: id } satisfies IssueMarkerDetails,
      },
      marker: { id, at, code, ...(layer === undefined ? {} : { layer }), sources },
    };
  });
};
