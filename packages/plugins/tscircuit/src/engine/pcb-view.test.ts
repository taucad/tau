/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFileSync } from 'node:fs';
import {
  admitElectrical,
  electricalSvgAttributes,
  electricalSvgMajorVersion,
  serializeElectrical,
} from '@taucad/electrical';
import type * as Electrical from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { describe, expect, it, vi } from 'vitest';

import { parseCssColor } from '#board-colors.js';
import { electricalModelOf } from '#engine/electrical-model.js';
import { contrastRatio, renderPcbView, withCopperInHitOrder, withElectricalDocument } from '#engine/pcb-view.js';
import type { PcbViewOptions } from '#engine/pcb-view.js';
import { pcbSurroundColor } from '#svg-themes.js';

/** Whether the plugin's admission check refuses the next document, to exercise the fail-soft path. */
const admission = vi.hoisted(() => ({ refuse: false }));
vi.mock('@taucad/electrical', async (importOriginal) => {
  const original = await importOriginal<typeof Electrical>();
  return {
    ...original,
    admitElectrical: (...input: Parameters<typeof original.admitElectrical>) =>
      admission.refuse
        ? { status: 'invalid', issues: [{ code: 'forced', path: '$', message: 'forced by the test' }] }
        : original.admitElectrical(...input),
  };
});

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

describe('PCB view copper paint order (electronics viewer charter D5, gate G2)', () => {
  /** The copper and silkscreen the view paints, in paint order, as `data-type` or class. */
  const paintOrder = (svg: string): string[] =>
    tags(svg, '').flatMap((tag) => {
      const type = attribute(tag, 'data-type');
      const className = attribute(tag, 'class');
      if (className === 'pcb-trace-mask-group' || className === 'pcb-soldermask-covered-pour') {
        return [className];
      }
      return type !== undefined &&
        /^pcb_(?:copper_pour|trace|trace_soldermask|via|smtpad|plated_hole|silkscreen_text)$/u.test(type)
        ? [type]
        : [];
    });
  const firstOf = (order: readonly string[], name: string): number => order.indexOf(name);
  // The JST board with its copper, as the electrical-model fixture holds it.
  const board = [
    ...(
      JSON.parse(
        readFileSync(new URL('../fixtures/electrical-model/jst-programmer.json', import.meta.url), 'utf8'),
      ) as { circuitJson: Element[] }
    ).circuitJson,
    ...jst.filter(({ type }) => type.startsWith('pcb_silkscreen')),
  ];
  const lastOf = (order: readonly string[], name: string): number => order.lastIndexOf(name);

  it('paints the bottom pour and its mask beneath its traces, which the pour no longer masks', () => {
    const svg = renderPcbView(board, { side: 'bottom' });
    const order = paintOrder(svg);
    expect(lastOf(order, 'pcb-soldermask-covered-pour')).toBeLessThan(firstOf(order, 'pcb-trace-mask-group'));
    expect(lastOf(order, 'pcb_copper_pour')).toBeLessThan(firstOf(order, 'pcb-trace-mask-group'));
    expect(svg).not.toContain('copper-pour-trace-mask');
    expect(tags(svg, 'class="pcb-trace-mask-group"').every((tag) => attribute(tag, 'mask') === undefined)).toBe(true);
  });

  it('paints traces, then vias, then pads and plated holes on the top, with the silkscreen above all copper', () => {
    const order = paintOrder(renderPcbView(board));
    expect(firstOf(order, 'pcb_plated_hole')).toBeGreaterThan(0);
    expect(lastOf(order, 'pcb_trace_soldermask')).toBeLessThan(firstOf(order, 'pcb_via'));
    expect(lastOf(order, 'pcb_via')).toBeLessThan(firstOf(order, 'pcb_smtpad'));
    expect(lastOf(order, 'pcb_via')).toBeLessThan(firstOf(order, 'pcb_plated_hole'));
    expect(Math.max(lastOf(order, 'pcb_smtpad'), lastOf(order, 'pcb_plated_hole'))).toBeLessThan(
      firstOf(order, 'pcb_silkscreen_text'),
    );
  });

  it('paints the layer nearest the viewed side last, then by class, keeping the converter order within a class', () => {
    const drawn = (type: string, layer: string, id: string): string =>
      `<path data-type="${type}" data-pcb-layer="${layer}" id="${id}"/>`;
    const svg = `<svg width="10">${[
      drawn('pcb_board', 'board', 'board'),
      drawn('pcb_copper_pour', 'bottom', 'bottom-pour'),
      drawn('pcb_trace', 'bottom', 'bottom-trace'),
      drawn('pcb_silkscreen_text', 'bottom', 'bottom-silk'),
      drawn('pcb_smtpad', 'inner1', 'inner1-pad'),
      drawn('pcb_trace', 'inner2', 'inner2-trace'),
      drawn('pcb_smtpad', 'top', 'top-pad-a'),
      drawn('pcb_trace', 'top', 'top-trace'),
      drawn('pcb_smtpad', 'top', 'top-pad-b'),
      `<g data-type="pcb_via" data-pcb-layer="through" id="via"><circle data-type="pcb_via" data-pcb-layer="through"/></g>`,
      drawn('pcb_hole', 'drill', 'hole'),
    ].join('')}</svg>`;
    const ids = (side: 'top' | 'bottom') =>
      [...withCopperInHitOrder(svg, side).matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id);
    expect(ids('top')).toEqual([
      'board',
      'bottom-pour',
      'bottom-trace',
      'inner2-trace',
      'inner1-pad',
      'top-trace',
      'via',
      'top-pad-a',
      'top-pad-b',
      'bottom-silk',
      'hole',
    ]);
    expect(ids('bottom')).toEqual([
      'board',
      'top-trace',
      'top-pad-a',
      'top-pad-b',
      'inner1-pad',
      'inner2-trace',
      'bottom-pour',
      'bottom-trace',
      'via',
      'bottom-silk',
      'hole',
    ]);
  });
  it('orders the copper seen through mask openings inside its clip, and keeps the clip', () => {
    const svg =
      '<svg width="10"><g data-type="pcb_soldermask_opening_layer" data-pcb-layer="top"><defs><clipPath id="pcb-soldermask-openings-top"><rect/></clipPath></defs>' +
      '<rect data-type="pcb_soldermask_opening" data-pcb-layer="top"/><g clip-path="url(#pcb-soldermask-openings-top)">' +
      '<rect data-type="pcb_smtpad" data-pcb-layer="top" id="pad"/><path data-type="pcb_trace" data-pcb-layer="top" id="trace"/>' +
      '</g></g></svg>';
    const ordered = withCopperInHitOrder(svg, 'top');
    expect([...ordered.matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id)).toEqual([
      'pcb-soldermask-openings-top',
      'trace',
      'pad',
    ]);
    expect(ordered).toContain('<g clip-path="url(#pcb-soldermask-openings-top)"><path data-type="pcb_trace"');
    expect(ordered.endsWith('</g></g></svg>')).toBe(true);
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

describe('PCB view electrical metadata (electronics viewer charter W3)', () => {
  // The JST board as the trimmed fixtures hold it, every element the PCB view draws: its copper (pads, traces, vias,
  // pour, plated holes), parts and checks; its silkscreen texts and fabrication notes; and its silkscreen paths,
  // courtyards, paste and unplated holes.
  const fixture = (path: string): Element[] =>
    (JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8')) as { circuitJson: Element[] }).circuitJson;
  const board = [
    ...fixture('../fixtures/electrical-model/jst-programmer.json'),
    ...jst.filter(({ type }) => /^pcb_(?:silkscreen|fabrication)/u.test(type)),
    ...fixture('../fixtures/pcb-view/jst-programmer-layers.json'),
  ];
  const producer = { name: 'tscircuit', version: 'test' };
  const allLayers = { pinNumbers: true, courtyards: true, fabricationNotes: true, paste: true };
  const views = {
    top: {},
    bottom: { side: 'bottom' },
    'top, every layer drawn': allLayers,
    'bottom, every layer drawn': { side: 'bottom', ...allLayers },
    engineering: { palette: 'engineering', ...allLayers },
    'engineering, inner 1': { palette: 'engineering', layer: 'inner1', ...allLayers },
  } as const satisfies Record<string, PcbViewOptions>;

  const render = (options: PcbViewOptions): string =>
    withElectricalDocument(renderPcbView(board, options), { circuitJson: board, producer }).content;

  /** The metadata block's text, its position in the root, and the document it holds. */
  const blockOf = (svg: string) => {
    const match = /<metadata data-tau-electrical="application\/json">([^<]*)<\/metadata>/u.exec(svg);
    return {
      text: match?.[1],
      index: match?.index,
      document: match ? (JSON.parse(match[1]!) as TauElectricalPayload) : undefined,
    };
  };

  /** Every element that paints: shapes outside the metadata block and the drawing's definitions. */
  const drawnTags = (svg: string): string[] =>
    tags(svg.replace(/<metadata\b.*?<\/metadata>/su, '').replaceAll(/<defs\b.*?<\/defs>/gsu, ''), '').filter((tag) =>
      /^<(?:path|rect|circle|ellipse|line|polyline|polygon|text|image|use)\b/u.test(tag),
    );

  it('writes the board document, admitted without a warning, as the first child of the root', () => {
    for (const options of [views.top, views.bottom]) {
      const svg = render(options);
      const { text, index, document } = blockOf(svg);
      expect(index).toBe(svg.indexOf('>') + 1);
      expect(text).toBe(serializeElectrical(electricalModelOf(board, producer)!.payload));
      const outcome = admitElectrical(text!);
      expect(outcome.status === 'admitted' && outcome.warnings).toEqual([]);
      expect(document?.boards.map(({ id }) => id)).toEqual(['board:0']);
    }
  });

  it('declares the version, board and side on the root, and the board extent with its constant', () => {
    for (const side of ['top', 'bottom'] as const) {
      const root = render({ side }).slice(0, render({ side }).indexOf('>'));
      expect(attribute(root, electricalSvgAttributes.electrical)).toBe(electricalSvgMajorVersion);
      expect(attribute(root, electricalSvgAttributes.board)).toBe('board:0');
      expect(attribute(root, electricalSvgAttributes.side)).toBe(side);
      expect(attribute(root, electricalSvgAttributes.boardExtent)).toBe('-13 -21 13 21');
    }
  });

  it('names a layer the document declares on every drawn element, in every view', () => {
    const counts = Object.fromEntries(
      Object.entries(views).map(([name, options]) => {
        const svg = render(options);
        const declared = new Set<string>(blockOf(svg).document?.boards[0]?.layers.map(({ id }) => id));
        const drawn = drawnTags(svg);
        const layers = drawn.map((tag) => attribute(tag, electricalSvgAttributes.layer));
        expect(drawn.length).toBeGreaterThan(0);
        expect(drawn.filter((_, index) => !declared.has(layers[index] ?? ''))).toEqual([]);
        const perLayer: Record<string, number> = {};
        for (const layer of layers) {
          perLayer[layer!] = (perLayer[layer!] ?? 0) + 1;
        }
        return [name, perLayer];
      }),
    );
    // The element count per layer and view, kept as a fixture for the layer panel (W9).
    const recorded = JSON.parse(
      readFileSync(new URL('../fixtures/pcb-view/jst-layer-counts.json', import.meta.url), 'utf8'),
    ) as { counts: unknown };
    expect(counts).toEqual(recorded.counts);
  });

  it('names copper, through, drill, mask, silkscreen and edge layers from the converter elements', () => {
    const svg = render(views['top, every layer drawn']);
    const layerOf = (pattern: string) => [
      ...new Set(tags(svg, pattern).map((tag) => attribute(tag, electricalSvgAttributes.layer))),
    ];
    expect(layerOf('data-type="pcb_smtpad"')).toEqual(['layer:top']);
    expect(layerOf('data-type="pcb_trace_soldermask"')).toEqual(['layer:top']);
    expect(layerOf('data-type="pcb_via"')).toEqual(['layer:through', 'layer:drill']);
    expect(layerOf('data-type="pcb_plated_hole"')).toEqual(['layer:through']);
    expect(layerOf('data-type="pcb_plated_hole_drill"')).toEqual(['layer:drill']);
    expect(layerOf('class="pcb-board-soldermask"')).toEqual(['layer:top-mask']);
    expect(layerOf('data-type="pcb_silkscreen_[a-z]+"')).toEqual(['layer:top-silkscreen']);
    expect(layerOf('data-type="pcb_courtyard_[a-z]+"')).toEqual(['layer:top-courtyard']);
    expect(layerOf('data-type="pcb_solder_paste"')).toEqual(['layer:top-paste']);
    expect(layerOf('data-type="pcb_fabrication_note_[a-z]+"')).toEqual(['layer:fabrication']);
    expect(layerOf('data-type="pcb_(?:board|background)"')).toEqual(['layer:edge']);
    const bottom = render(views['bottom, every layer drawn']);
    const bottomLayerOf = (pattern: string) => [
      ...new Set(tags(bottom, pattern).map((tag) => attribute(tag, electricalSvgAttributes.layer))),
    ];
    expect(bottomLayerOf('data-type="pcb_copper_pour"')).toEqual(['layer:bottom']);
    expect(bottomLayerOf('data-type="pcb_solder_paste"')).toEqual(['layer:bottom-paste']);
    expect(bottomLayerOf('class="pcb-board-soldermask"')).toEqual(['layer:bottom-mask']);
    expect(bottomLayerOf('data-type="pcb_silkscreen_[a-z]+"')).toEqual(['layer:bottom-silkscreen']);
  });

  it('maps board (0, 0) and two pad centres to where they are drawn, within 0.01 mm, on both sides', () => {
    for (const side of ['top', 'bottom'] as const) {
      const svg = render({ side });
      const matrix = /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(svg)![1]!.split(',').map(Number) as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const [a, b, c, d, translateX, translateY] = matrix;
      const scale = Math.hypot(a, b);
      const width = Number(attribute(svg.slice(0, svg.indexOf('>')), 'width'));
      // The bottom is drawn inside the mirror `matrix(-1 0 0 1 width 0)`.
      const drawnAt = ([x, y]: readonly [number, number]) => (side === 'bottom' ? [width - x, y] : [x, y]);
      const expectDrawn = (board: readonly [number, number], drawn: readonly [number, number]) => {
        const declared = [a * board[0] + c * board[1] + translateX, b * board[0] + d * board[1] + translateY];
        const [x, y] = drawnAt(drawn);
        expect(Math.hypot(declared[0]! - x!, declared[1]! - y!) / scale).toBeLessThan(0.01);
      };
      // The JST board is centred on its origin: board (0, 0) is the centre of its drawn edge.
      const edge = attribute(tags(svg, 'class="pcb-board"')[0]!, 'd')!
        .match(/-?[\d.]+/gu)!
        .map(Number);
      const xs = edge.filter((_, index) => index % 2 === 0);
      const ys = edge.filter((_, index) => index % 2 === 1);
      expectDrawn([0, 0], [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]);
      // The USB connector's two plated shell pads, drawn on both sides, at their centres in the circuit JSON.
      for (const [name, centre] of [
        [String.raw`J_USB\.EH1`, [4.325, 15.425]],
        [String.raw`J_USB\.EH2`, [-4.325, 15.425]],
      ] as const) {
        const ring = new RegExp(
          `data-pad-name="${name}"[^>]*><path [^>]*class="pcb-hole-outer"[^>]*transform="translate\\(([\\d.]+) ([\\d.]+)\\)`,
          'u',
        ).exec(svg);
        expect(ring, name).not.toBeNull();
        expectDrawn(centre, [Number(ring![1]), Number(ring![2])]);
      }
    }
  });

  it('changes nothing a renderer reads: without the additions the SVG is byte for byte the plain drawing', () => {
    const strip = (svg: string): string =>
      svg
        .replace(/<metadata data-tau-electrical="[^"]*">[^<]*<\/metadata>/u, '')
        .replaceAll(/ data-tau-(?:electrical|board|side|layer)="[^"]*"/gu, '');
    for (const options of Object.values(views)) {
      const svg = render(options);
      expect(strip(svg)).not.toBe(svg);
      expect(strip(svg)).toBe(strip(renderPcbView(board, options)));
    }
  });

  it('leaves the document out with a warning when admission would refuse it, and keeps the drawing', () => {
    const drawing = renderPcbView(board);
    admission.refuse = true;
    try {
      const { content, issues } = withElectricalDocument(drawing, { circuitJson: board, producer });
      expect(content).toBe(drawing);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ severity: 'warning', details: { kind: 'electrical-metadata' } });
    } finally {
      admission.refuse = false;
    }
  });

  it('adds nothing to a circuit without a board', () => {
    expect(withElectricalDocument('<svg width="1"></svg>', { circuitJson: [], producer })).toEqual({
      content: '<svg width="1"></svg>',
      issues: [],
    });
  });
});
