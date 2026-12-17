/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { KernelIssue } from '@taucad/runtime/types';
import { minimumLineWidth, minimumTextHeight, silkscreenIssues } from '#engine/silkscreen-checks.js';
import type { SilkscreenCheckKind } from '#engine/silkscreen-checks.js';

/** A hand-made board with one case of each check, and a near miss beside each. */
const board = JSON.parse(
  readFileSync(new URL('../fixtures/silkscreen-checks/board.circuit.json', import.meta.url), 'utf8'),
) as Array<{ type: string }>;

type Details = {
  kind: SilkscreenCheckKind;
  center: { x: number; y: number };
} & Record<string, unknown>;

const detailsOf = (issue: KernelIssue): Details => issue.details as Details;

/** The ink box's centre sits near, not on, the anchor: glyphs keep their advance gap on the right and sit on a baseline. */
const expectNear = (center: Details['center'] | undefined, [x, y]: readonly [number, number]): void => {
  expect(Math.abs((center?.x ?? Number.NaN) - x)).toBeLessThan(0.3);
  expect(Math.abs((center?.y ?? Number.NaN) - y)).toBeLessThan(0.3);
};

const ofKind = (issues: readonly KernelIssue[], kind: SilkscreenCheckKind): Details[] =>
  issues.map((issue) => detailsOf(issue)).filter((details) => details.kind === kind);

const text = (overrides: Record<string, unknown>): Record<string, unknown> & { type: string } => ({
  type: 'pcb_silkscreen_text',
  pcb_silkscreen_text_id: 'pcb_silkscreen_text_0',
  anchor_alignment: 'center',
  anchor_position: { x: 0, y: 0 },
  font_size: 1.2,
  layer: 'top',
  text: 'R1',
  ccw_rotation: 0,
  ...overrides,
});

describe('silkscreenIssues', () => {
  const issues = silkscreenIssues(board);

  it('reports every finding as a positioned tscircuit warning', () => {
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(issue).toMatchObject({
        code: 'RUNTIME',
        type: 'runtime',
        severity: 'warning',
      });
      const { producer, center } = detailsOf(issue);
      expect(producer).toBe('tscircuit');
      expect([typeof center.x, typeof center.y]).toEqual(['number', 'number']);
    }
  });

  it('flags a label over an exposed pad on its own side only', () => {
    // R2's pad is under solder mask and R3's is on the other side; PH (bottom) lies over a through-hole pad.
    expect(ofKind(issues, 'silkscreen-over-pad').map(({ text: label, pads }) => [label, pads])).toEqual([
      ['R1', ['pcb_smtpad_0']],
      ['PH', ['pcb_plated_hole_0']],
    ]);
    const [overR1] = ofKind(issues, 'silkscreen-over-pad');
    expectNear(overR1?.center, [0, 0.2]);
  });

  it('flags overlapping labels on one side, between them', () => {
    expect(ofKind(issues, 'silkscreen-overlap')).toEqual([
      expect.objectContaining({
        texts: ['AB', 'CD'],
        layer: 'top',
        pcbSilkscreenTextIds: ['pcb_silkscreen_text_4', 'pcb_silkscreen_text_5'],
      }),
    ]);
    const [overlap] = ofKind(issues, 'silkscreen-overlap');
    expectNear(overlap?.center, [0.15, 10]);
  });

  it('flags text under the minimum height or line width', () => {
    expect(ofKind(issues, 'silkscreen-small-text')).toEqual([
      expect.objectContaining({ text: 'SM', fontSize: 0.5, lineWidth: 0.045 }),
    ]);
    // At the Gerber exporter's 0.09 line ratio, 1 mm text is tall enough but plots a 0.09 mm line.
    const [tall, thin] = [1.2, 1].map((fontSize) =>
      ofKind(silkscreenIssues([text({ font_size: fontSize })]), 'silkscreen-small-text'),
    );
    expect(tall).toEqual([]);
    expect(thin).toHaveLength(1);
    expect(minimumTextHeight).toBe(0.8);
    expect(minimumLineWidth).toBe(0.1);
  });

  it('reports small text once per side, at the smallest', () => {
    const small = silkscreenIssues([
      text({ text: 'A', font_size: 0.6, pcb_silkscreen_text_id: 'a' }),
      text({ text: 'B', font_size: 0.5, pcb_silkscreen_text_id: 'b', anchor_position: { x: 5, y: 0 } }),
      text({
        text: 'C',
        font_size: 0.5,
        pcb_silkscreen_text_id: 'c',
        layer: 'bottom',
        anchor_position: { x: 0, y: 9 },
      }),
    ]);
    expect(ofKind(small, 'silkscreen-small-text')).toEqual([
      expect.objectContaining({ layer: 'top', count: 2, text: 'B', fontSize: 0.5, texts: ['A', 'B'] }),
      expect.objectContaining({ layer: 'bottom', text: 'C' }),
    ]);
  });

  it('flags upside-down text at any whole turn plus 180°', () => {
    expect(ofKind(issues, 'silkscreen-upside-down')).toEqual([
      expect.objectContaining({ text: 'UP', ccwRotation: 180 }),
    ]);
    expectNear(ofKind(issues, 'silkscreen-upside-down')[0]?.center, [10, 20]);
    for (const turn of [-180, 540]) {
      expect(ofKind(silkscreenIssues([text({ ccw_rotation: turn })]), 'silkscreen-upside-down')).toHaveLength(1);
    }
    for (const turn of [0, 90, 270]) {
      expect(ofKind(silkscreenIssues([text({ ccw_rotation: turn })]), 'silkscreen-upside-down')).toEqual([]);
    }
  });

  it('flags characters the stroke font lacks, once each', () => {
    expect(ofKind(issues, 'silkscreen-missing-glyph')).toEqual([
      expect.objectContaining({ text: 'A:B', characters: [':'] }),
    ]);
    expect(
      ofKind(silkscreenIssues([text({ text: 'a:b:c ☃' })]), 'silkscreen-missing-glyph').map(
        ({ characters }) => characters,
      ),
    ).toEqual([[':', '☃']]);
  });

  it('flags a placed part whose name no silkscreen text prints, at the part', () => {
    expect(ofKind(issues, 'silkscreen-missing-designator')).toEqual([
      expect.objectContaining({
        components: ['U9'],
        pcbComponentId: 'pcb_component_3',
        center: { x: 30, y: 30 },
      }),
    ]);
  });

  it('measures bottom-side text mirrored, as the Gerber exporter plots it', () => {
    // The stroke layout leaves each glyph's advance gap on its right, so the ink sits left of the anchor; mirrored on
    // the bottom, it sits right of it and clears a pad just left of the anchor.
    const pad = {
      type: 'pcb_smtpad',
      pcb_smtpad_id: 'pcb_smtpad_0',
      shape: 'rect',
      x: -0.7,
      y: 0,
      width: 0.2,
      height: 1,
      is_covered_with_solder_mask: false,
    };
    const over = (layer: string) =>
      ofKind(silkscreenIssues([{ ...pad, layer }, text({ layer, text: 'MM' })]), 'silkscreen-over-pad');
    expect(over('top')).toHaveLength(1);
    expect(over('bottom')).toEqual([]);
  });

  it('gives two texts that read alike distinct messages, naming where each is', () => {
    const messages = silkscreenIssues([
      text({ text: '2 GND', ccw_rotation: 180, anchor_position: { x: -8, y: -18 } }),
      text({ text: '2 GND', ccw_rotation: 180, anchor_position: { x: -2, y: -18 } }),
    ]).map(({ message }) => message);
    expect(messages).toHaveLength(2);
    expect(new Set(messages).size).toBe(2);
    expect(messages[0]).toMatch(/^Silkscreen "2 GND" \(top, at -[78]\.\d\d, -1[78]\.\d\d mm\) is upside down/u);
  });

  it('finds nothing on clean silkscreen', () => {
    expect(silkscreenIssues([text({}), { type: 'pcb_board' }])).toEqual([]);
  });
});
