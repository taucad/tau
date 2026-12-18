/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { parseCssColor } from '#board-colors.js';
import { contrastRatio, renderPcbView } from '#engine/pcb-view.js';
import { pcbSurroundColor } from '#svg-themes.js';

type Element = { type: string } & Record<string, unknown>;

// The JST programmer's board, silkscreen, fabrication notes and bottom GND pour (see the fixture's `provenance`).
const jst = (
  JSON.parse(readFileSync(new URL('../fixtures/pcb-view/jst-programmer.json', import.meta.url), 'utf8')) as {
    circuitJson: Element[];
  }
).circuitJson;

const tags = (svg: string, pattern: string): string[] =>
  [...svg.matchAll(new RegExp(`<[a-z]+\\b[^>]*${pattern}[^>]*>`, 'gu'))].map(([tag]) => tag);

const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag)?.[1];

/** The declared matrix's scale and translation: `a`, `d`, `e` and `f`. */
const matrixOf = (svg: string): { a: number; d: number; translateX: number; translateY: number } => {
  const matrix = /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(svg)?.[1]?.split(',').map(Number) ?? [];
  return { a: matrix[0] ?? 0, d: matrix[3] ?? 0, translateX: matrix[4] ?? 0, translateY: matrix[5] ?? 0 };
};

describe('PCB view sides', () => {
  it("shows the JST board's 21 bottom silkscreen texts and its GND pour on the bottom side", () => {
    const svg = renderPcbView(jst, { side: 'bottom' });
    const texts = tags(svg, 'data-type="pcb_silkscreen_text"');
    expect(
      jst.filter((element) => element.type === 'pcb_silkscreen_text' && element['layer'] === 'bottom'),
    ).toHaveLength(21);
    expect(texts).toHaveLength(21);
    expect(texts.every((tag) => attribute(tag, 'data-pcb-layer') === 'bottom')).toBe(true);
    const pours = tags(svg, 'data-type="pcb_copper_pour"');
    expect(pours).toHaveLength(1);
    expect(attribute(pours[0]!, 'data-pcb-layer')).toBe('bottom');
  });

  it('shows only the top silkscreen on the top side', () => {
    const svg = renderPcbView(jst);
    const texts = tags(svg, 'data-type="pcb_silkscreen_text"');
    expect(texts).toHaveLength(72);
    expect(texts.every((tag) => attribute(tag, 'data-pcb-layer') === 'top')).toBe(true);
    expect(tags(svg, 'data-type="pcb_copper_pour"')).toHaveLength(0);
  });

  it('mirrors the bottom side left to right and declares the mirrored matrix', () => {
    const top = renderPcbView(jst);
    const bottom = renderPcbView(jst, { side: 'bottom' });
    const width = Number(/\swidth="([\d.]+)"/u.exec(bottom)?.[1]);
    expect(bottom).toContain(`<g transform="matrix(-1 0 0 1 ${width} 0)">`);
    const unmirrored = matrixOf(top);
    const mirrored = matrixOf(bottom);
    expect([mirrored.a, mirrored.d]).toEqual([-unmirrored.a, unmirrored.d]);
    expect(mirrored.translateX).toBeCloseTo(width - unmirrored.translateX, 9);
    // The board's extent is in board millimetres, which a mirror does not change: the 26 x 42 mm board on both sides.
    for (const svg of [top, bottom]) {
      expect(svg.slice(0, svg.indexOf('>'))).toContain(' data-tau-board-extent="-13 -21 13 21" ');
    }
  });
});

describe('PCB view board outline', () => {
  // An L-shaped 20 x 20 mm board: the top-right 10 x 10 mm quarter is cut away.
  const outline = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 10 },
    { x: 10, y: 10 },
    { x: 10, y: 20 },
    { x: 0, y: 20 },
  ];
  const board: Element = {
    type: 'pcb_board',
    pcb_board_id: 'board',
    center: { x: 10, y: 10 },
    width: 20,
    height: 20,
    thickness: 1.6,
    num_layers: 2,
    material: 'fr4',
    outline,
  };

  /** Even-odd point in polygon. */
  const inside = (point: readonly [number, number], polygon: ReadonlyArray<readonly [number, number]>): boolean => {
    let within = false;
    for (const [index, [x1, y1]] of polygon.entries()) {
      const [x2, y2] = polygon[(index + 1) % polygon.length]!;
      if (y1 > point[1] !== y2 > point[1] && point[0] < ((x2 - x1) * (point[1] - y1)) / (y2 - y1) + x1) {
        within = !within;
      }
    }
    return within;
  };

  it('leaves the cut-out of an L-shaped outline unfilled', () => {
    const svg = renderPcbView([board]);
    const { a, d, translateX, translateY } = matrixOf(svg);
    const toSvg = ({ x, y }: { x: number; y: number }): [number, number] => [a * x + translateX, d * y + translateY];
    const cutOut = toSvg({ x: 15, y: 15 });
    const solid = toSvg({ x: 5, y: 5 });

    // The surround, not the mask, is the background.
    const background = tags(svg, 'data-type="pcb_background"')[0]!;
    expect(attribute(background, 'fill')).toBe(pcbSurroundColor);

    // The opaque mask fill follows the outline: it covers the board and not the cut-out.
    const mask = tags(svg, 'class="pcb-board-soldermask"')[0]!;
    expect(attribute(mask, 'fill-opacity')).toBeUndefined();
    const points = (attribute(mask, 'd')?.match(/-?[\d.]+/gu) ?? []).map(Number);
    const polygon = points.flatMap((value, index) => (index % 2 === 0 ? [[value, points[index + 1]!] as const] : []));
    expect(polygon).toHaveLength(6);
    expect(inside(solid, polygon)).toBe(true);
    expect(inside(cutOut, polygon)).toBe(false);

    // The edge is drawn, and no other element fills the drawing with the mask colour.
    expect(tags(svg, 'class="pcb-board"')).toHaveLength(1);
    const maskFill = attribute(mask, 'fill');
    expect(tags(svg, 'fill="').filter((tag) => attribute(tag, 'fill') === maskFill)).toEqual([mask]);
  });

  it('drops the converter frame around the content bounds', () => {
    expect(renderPcbView([board])).not.toContain('class="pcb-boundary"');
  });
});

describe('PCB view options', () => {
  const fabricationNotes = (svg: string): number => tags(svg, 'data-type="pcb_fabrication_note_').length;

  it('hides fabrication notes by default in the fabrication palette and shows them on request', () => {
    expect(fabricationNotes(renderPcbView(jst))).toBe(0);
    expect(fabricationNotes(renderPcbView(jst, { fabricationNotes: true }))).toBeGreaterThan(0);
  });

  it('shows fabrication notes by default in the engineering palette', () => {
    expect(fabricationNotes(renderPcbView(jst, { palette: 'engineering' }))).toBeGreaterThan(0);
    expect(fabricationNotes(renderPcbView(jst, { palette: 'engineering', fabricationNotes: false }))).toBe(0);
  });

  // One 0603-size part: two pads with a courtyard and paste on the top side.
  const part: Element[] = [
    {
      type: 'pcb_board',
      pcb_board_id: 'board',
      center: { x: 0, y: 0 },
      width: 10,
      height: 10,
      thickness: 1.6,
      num_layers: 2,
      material: 'fr4',
    },
    {
      type: 'source_component',
      source_component_id: 'source_r1',
      ftype: 'simple_resistor',
      name: 'R1',
    },
    {
      type: 'pcb_component',
      pcb_component_id: 'r1',
      source_component_id: 'source_r1',
      center: { x: 0, y: 0 },
      width: 2,
      height: 1,
      layer: 'top',
      rotation: 0,
    },
    ...[1, 2].flatMap((pin) => [
      {
        type: 'source_port',
        source_port_id: `sp${pin}`,
        source_component_id: 'source_r1',
        name: `pin${pin}`,
        pin_number: pin,
      },
      {
        type: 'pcb_port',
        pcb_port_id: `pp${pin}`,
        source_port_id: `sp${pin}`,
        pcb_component_id: 'r1',
        x: pin === 1 ? -0.8 : 0.8,
        y: 0,
        layers: ['top'],
      },
      {
        type: 'pcb_smtpad',
        pcb_smtpad_id: `pad${pin}`,
        pcb_component_id: 'r1',
        pcb_port_id: `pp${pin}`,
        shape: 'rect',
        x: pin === 1 ? -0.8 : 0.8,
        y: 0,
        width: 0.9,
        height: 1,
        layer: 'top',
        port_hints: [String(pin)],
      },
      {
        type: 'pcb_solder_paste',
        pcb_solder_paste_id: `paste${pin}`,
        pcb_component_id: 'r1',
        shape: 'rect',
        x: pin === 1 ? -0.8 : 0.8,
        y: 0,
        width: 0.8,
        height: 0.9,
        layer: 'top',
      },
    ]),
    // A through-hole test point, pin 3.
    { type: 'source_port', source_port_id: 'sp3', source_component_id: 'source_r1', name: 'pin3', pin_number: 3 },
    {
      type: 'pcb_port',
      pcb_port_id: 'pp3',
      source_port_id: 'sp3',
      pcb_component_id: 'r1',
      x: 3,
      y: 3,
      layers: ['top', 'bottom'],
    },
    {
      type: 'pcb_plated_hole',
      pcb_plated_hole_id: 'hole3',
      pcb_component_id: 'r1',
      pcb_port_id: 'pp3',
      shape: 'circle',
      x: 3,
      y: 3,
      outer_diameter: 2,
      hole_diameter: 1,
      layers: ['top', 'bottom'],
      port_hints: ['3'],
    },
    {
      type: 'pcb_courtyard_rect',
      pcb_courtyard_rect_id: 'courtyard',
      pcb_component_id: 'r1',
      center: { x: 0, y: 0 },
      width: 3,
      height: 1.6,
      layer: 'top',
    },
  ];

  it('draws courtyards and paste only on request', () => {
    const plain = renderPcbView(part);
    const shown = renderPcbView(part, { courtyards: true, paste: true });
    expect(tags(plain, 'data-type="pcb_courtyard_rect"')).toHaveLength(0);
    expect(tags(shown, 'data-type="pcb_courtyard_rect"')).toHaveLength(1);
    expect(tags(plain, 'data-type="pcb_solder_paste"')).toHaveLength(0);
    expect(tags(shown, 'data-type="pcb_solder_paste"')).toHaveLength(2);
  });

  it('draws pin numbers with at least 4.5:1 contrast on the pad colour in both palettes', () => {
    for (const palette of ['fabrication', 'engineering'] as const) {
      const svg = renderPcbView(part, { palette, pinNumbers: true });
      const numbers = tags(svg, 'class="pcb-pad-pin-number"');
      expect(
        numbers
          .map((tag) => attribute(tag, 'data-pin-number'))
          .toSorted((first = '', second = '') => first.localeCompare(second)),
      ).toEqual(['1', '2', '3']);
      const padFills = new Set(
        [...tags(svg, 'class="pcb-pad"'), ...tags(svg, 'class="pcb-hole-outer"')].map((tag) => attribute(tag, 'fill')),
      );
      const rules = [
        ...svg.matchAll(/\.pcb-pad-pin-number\[data-pcb-layer="([^"]+)"\] \{ fill: (rgb\([^)]+\)); stroke: ([^;]+);/gu),
      ];
      // Every layer a number is drawn on has its rule, haloed in a colour the pads are drawn in.
      expect(new Set(rules.map(([, layer]) => layer))).toEqual(
        new Set(numbers.map((tag) => attribute(tag, 'data-pcb-layer'))),
      );
      for (const { 2: ink, 3: pad } of rules) {
        expect(padFills).toContain(pad);
        expect(contrastRatio([parseCssColor(ink, {})!, parseCssColor(pad, {})!])).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('adds no pin-number CSS when pin numbers are off', () => {
    expect(renderPcbView(part)).not.toContain('data-tau-pcb-theme');
  });
});

describe('contrast ratio', () => {
  it('measures WCAG contrast', () => {
    expect(
      contrastRatio([
        [0, 0, 0],
        [1, 1, 1],
      ]),
    ).toBeCloseTo(21, 6);
    expect(
      contrastRatio([
        [0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
      ]),
    ).toBe(1);
  });
});
