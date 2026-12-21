/**
 * The circuit's own diagnostics (`*_error` and `*_warning` elements) as kernel issues. Kept apart from the board checks
 * (`board-checks.ts`), which add the silkscreen checks and number the markers, so a circuit
 * without a board loads neither.
 */

import type { KernelIssue } from '@taucad/runtime/types';

type Element = { readonly type: string } & Readonly<Record<string, unknown>>;

/** One diagnostic element of the circuit and the issue it reports. */
export type CircuitDiagnostic = Readonly<{ element: Element; issue: KernelIssue }>;

/**
 * The circuit's diagnostic elements, in circuit order, each with its issue. A failed library or URL footprint leaves
 * the part unplaced but the board renders, so it is a warning (charter D4), as is any error core itself flags
 * `is_fatal: false`.
 *
 * @param circuitJson - The settled circuit JSON.
 * @returns The diagnostics.
 */
export const circuitDiagnostics = (circuitJson: ReadonlyArray<{ readonly type: string }>): CircuitDiagnostic[] =>
  (circuitJson as readonly Element[]).flatMap((element) => {
    const isError = element.type.endsWith('_error') || 'error_type' in element;
    const isWarning = element.type.endsWith('_warning') || 'warning_type' in element;
    if (!isError && !isWarning) {
      return [];
    }
    const isNonFatal = element.type === 'external_footprint_load_error' || element['is_fatal'] === false;
    const message = typeof element['message'] === 'string' ? element['message'] : element.type;
    const issue: KernelIssue = {
      message,
      code: 'RUNTIME',
      type: 'runtime',
      severity: isError && !isNonFatal ? 'error' : 'warning',
      details: {
        producer: 'tscircuit',
        elementType: element.type,
        ...('components' in element ? { components: element['components'] } : {}),
        ...('ports' in element ? { ports: element['ports'] } : {}),
        ...('center' in element ? { center: element['center'] } : {}),
      },
    };
    return [{ element, issue }];
  });

/**
 * Maps tscircuit's `*_error` and `*_warning` elements to kernel issues, without markers: a circuit's exports and its
 * board-less views have no board to place them on.
 *
 * @param circuitJson - The settled circuit JSON.
 * @returns The issues, in circuit order.
 */
export const collectCircuitIssues = (circuitJson: ReadonlyArray<{ readonly type: string }>): KernelIssue[] =>
  circuitDiagnostics(circuitJson).map(({ issue }) => issue);
