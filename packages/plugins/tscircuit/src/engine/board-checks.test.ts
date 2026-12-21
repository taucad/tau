// @vitest-environment node

/**
 * The JST programmer board's positioned checks (electronics viewer charter W6): each issue with a board position names
 * the marker its electrical document draws for it, at that position, and an issue without one names none.
 */

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

import { boardChecks } from '#engine/board-checks.js';
import { collectCircuitIssues } from '#engine/circuit-issues.js';
import { electricalModelOf } from '#engine/electrical-model.js';

type Element = { readonly type: string } & Readonly<Record<string, unknown>>;

const { circuitJson } = JSON.parse(
  await readFile(new URL('../fixtures/electrical-model/jst-programmer.json', import.meta.url), 'utf8'),
) as { circuitJson: Element[] };

/** The marker an issue's details name (`IssueMarkerDetails`). */
const readIssueMarker = (details: unknown): string | undefined => {
  const marker: unknown = typeof details === 'object' && details !== null ? Reflect.get(details, 'marker') : undefined;
  return typeof marker === 'string' ? marker : undefined;
};

const centreOf = (details: unknown): { x: number; y: number } | undefined => {
  const center: unknown = typeof details === 'object' && details !== null ? Reflect.get(details, 'center') : undefined;
  return typeof center === 'object' && center !== null ? (center as { x: number; y: number }) : undefined;
};

describe('boardChecks', () => {
  const checks = boardChecks(circuitJson);
  const issues = checks.map(({ issue }) => issue);
  const { payload } = electricalModelOf(circuitJson, { name: 'tscircuit', version: 'test' })!;

  it('should name a marker on each of the 13 clearance errors, at its centre', () => {
    const clearance = issues.filter(
      (issue) => (issue.details as { elementType?: string }).elementType === 'pcb_pad_pad_clearance_error',
    );
    expect(clearance).toHaveLength(13);
    for (const issue of clearance) {
      const named = readIssueMarker(issue.details);
      const marker = payload.markers.find(({ id }) => id === named);
      const center = centreOf(issue.details)!;
      expect(marker).toMatchObject({ severity: 'error', code: 'pad-pad-clearance', message: issue.message });
      expect(Math.abs(marker!.at[0] - center.x)).toBeLessThanOrEqual(0.001);
      expect(Math.abs(marker!.at[1] - center.y)).toBeLessThanOrEqual(0.001);
    }
  });

  it('should number the markers in issue order, one per issue with a position, and no other', () => {
    const named = issues.map((issue) => readIssueMarker(issue.details));
    const positioned = issues.filter((issue) => centreOf(issue.details) !== undefined);
    expect(named.filter((id) => id !== undefined)).toEqual(positioned.map((_, index) => `marker:${index}`));
    expect(payload.markers.map(({ id }) => id)).toEqual(named.filter((id) => id !== undefined));
    expect(payload.markers.map(({ message }) => message)).toEqual(positioned.map(({ message }) => message));
  });

  it('should mark the silkscreen checks after the circuit diagnostics, on their silkscreen layer', () => {
    const silkscreen = payload.markers.filter(({ code }) => code?.startsWith('silkscreen-') === true);
    expect(silkscreen.length).toBeGreaterThan(0);
    expect(payload.markers.slice(0, 14).map(({ code }) => code)).not.toContain('silkscreen-overlap');
    for (const marker of silkscreen) {
      expect(marker.severity).toBe('warning');
      expect(marker.layer === undefined || marker.layer.endsWith('-silkscreen')).toBe(true);
    }
  });

  it('should leave the circuit issues without markers where there is no board to place them', () => {
    expect(collectCircuitIssues(circuitJson).map(({ details }) => readIssueMarker(details))).toEqual(
      collectCircuitIssues(circuitJson).map(() => undefined),
    );
    expect(collectCircuitIssues(circuitJson).map(({ message }) => message)).toEqual(
      issues.slice(0, collectCircuitIssues(circuitJson).length).map(({ message }) => message),
    );
  });
});
