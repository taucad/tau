/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { parseCssColor, solderMaskPresets, silkscreenPresets } from '#board-colors.js';
import { minimumLabelContrast, renderAssemblyView } from '#engine/assembly-view.js';
import { contrastRatio } from '#engine/pcb-view.js';
import { pcbSurroundColor } from '#svg-themes.js';

type Element = { type: string } & Record<string, unknown>;

// The JST programmer's board, parts, ports, pads and holes (see the fixture's `provenance`).
const jst = (
  JSON.parse(readFileSync(new URL('../fixtures/assembly-view/jst-programmer.json', import.meta.url), 'utf8')) as {
    circuitJson: Element[];
  }
).circuitJson;

// The synthetic arc board: a circular and a rounded-rectangle cutout (see the fixture's `provenance`).
const arcBoard = (
  JSON.parse(readFileSync(new URL('../fixtures/arcs/arc-board.json', import.meta.url), 'utf8')) as {
    circuitJson: Element[];
  }
).circuitJson;

const rootTag = (svg: string): string => svg.slice(0, svg.indexOf('>'));

const texts = (svg: string, className: string): string[] =>
  [...svg.matchAll(new RegExp(`<text\\b[^>]*\\bclass="${className}"[^>]*>([^<]*)</text>`, 'gu'))].map(
    ([, content]) => content ?? '',
  );

/** The declared matrix: `a`, `d`, `e` and `f`. */
const matrixOf = (svg: string): { a: number; d: number; translateX: number; translateY: number } => {
  const matrix = /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(svg)?.[1]?.split(',').map(Number) ?? [];
  return { a: matrix[0] ?? 0, d: matrix[3] ?? 0, translateX: matrix[4] ?? 0, translateY: matrix[5] ?? 0 };
};

/** Each part outline's centre in the drawing's pixels, before any mirroring, by the part's designator. */
const outlineCentres = (svg: string): Array<{ x: number; y: number }> =>
  [
    ...svg.matchAll(
      /<g transform="translate\(([-\d.e]+), ([-\d.e]+)\) scale\(1, -1\)"><path class="assembly-component"/gu,
    ),
  ].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));

/** A CSS colour of a rule's property in the view's theme. */
const themeColor = (svg: string, selector: string, property: string): string | undefined => {
  const css = /<style data-tau-assembly-theme="">([\s\S]*?)<\/style>/u.exec(svg)?.[1] ?? '';
  const rule = new RegExp(`(?:^|\\}|,)\\s*${selector.replaceAll('.', String.raw`\.`)}[^{]*\\{([^}]*)\\}`, 'u').exec(
    css,
  )?.[1];
  return rule === undefined ? undefined : new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`, 'u').exec(rule)?.[1]?.trim();
};

const placed = (circuitJson: readonly Element[], side: 'top' | 'bottom'): Element[] =>
  circuitJson.filter(
    (element) => element.type === 'pcb_component' && (element['layer'] === 'bottom' ? 'bottom' : 'top') === side,
  );

const designatorsOf = (circuitJson: readonly Element[], side: 'top' | 'bottom'): string[] => {
  const names = new Map(
    circuitJson
      .filter((element) => element.type === 'source_component')
      .map((element) => [element['source_component_id'], element['name']]),
  );
  return placed(circuitJson, side)
    .map((element) => String(names.get(element['source_component_id'])))
    .sort();
};

/** The JST board with one part, `U_SENSE`, and its pads turned over to the bottom at the same place. */
const withPartOnBottom = (circuitJson: readonly Element[], designator: string): Element[] => {
  const source = circuitJson.find((element) => element.type === 'source_component' && element['name'] === designator);
  const part = circuitJson.find(
    (element) => element.type === 'pcb_component' && element['source_component_id'] === source?.['source_component_id'],
  );
  const id = part?.['pcb_component_id'];
  return circuitJson.map((element) =>
    element['pcb_component_id'] === id && (element.type === 'pcb_component' || element.type === 'pcb_smtpad')
      ? { ...element, layer: 'bottom' }
      : element,
  );
};

describe('assembly view parts', () => {
  it('draws exactly one outline and one designator for each of the 63 parts on the JST top side', () => {
    const svg = renderAssemblyView(jst);
    expect(placed(jst, 'top')).toHaveLength(63);
    expect(outlineCentres(svg)).toHaveLength(63);
    expect(texts(svg, 'tau-assembly-designator').sort()).toEqual(designatorsOf(jst, 'top'));
  });

  it('draws no part on the JST bottom side, where no part is placed', () => {
    const svg = renderAssemblyView(jst, { side: 'bottom' });
    expect(placed(jst, 'bottom')).toHaveLength(0);
    expect(outlineCentres(svg)).toHaveLength(0);
    expect(texts(svg, 'tau-assembly-designator')).toHaveLength(0);
    // Its holes go through the board and show from below.
    expect(svg).toContain('class="assembly-hole-outer');
  });

  it("draws each side's parts and pads alone", () => {
    const turned = withPartOnBottom(jst, 'U_SENSE');
    const top = renderAssemblyView(turned);
    const bottom = renderAssemblyView(turned, { side: 'bottom' });
    expect(outlineCentres(top)).toHaveLength(62);
    expect(texts(top, 'tau-assembly-designator')).not.toContain('U_SENSE');
    expect(outlineCentres(bottom)).toHaveLength(1);
    expect(texts(bottom, 'tau-assembly-designator')).toEqual(['U_SENSE']);
    // U_SENSE's pads, and no top pad.
    const pads = turned.filter((element) => element.type === 'pcb_smtpad' && element['layer'] === 'bottom');
    expect(pads.length).toBeGreaterThan(0);
    expect(bottom.match(/class="assembly-pad"/gu)).toHaveLength(pads.length);
  });

  it('labels each part with its schematic value, else its manufacturer part number', () => {
    const values = texts(renderAssemblyView(jst), 'tau-assembly-value');
    expect(values).toHaveLength(63);
    expect(values).toContain('100kΩ');
    expect(values).toContain('12MHz / 12pF');
    expect(values).toContain('RP2040');
  });

  it("marks pin 1 in the outline's corner on its pin-1 side, turned or not", () => {
    const svg = renderAssemblyView(jst);
    const { a, d, translateX, translateY } = matrixOf(svg);
    const toScreen = ({ x, y }: { x: number; y: number }) => ({ x: a * x + translateX, y: d * y + translateY });
    const pinOne = new Set(
      jst
        .filter((element) => element.type === 'source_port' && element['pin_number'] === 1)
        .map((element) => element['source_port_id']),
    );
    const marks = [
      ...svg.matchAll(
        /<g transform="translate\(([-\d.e]+), ([-\d.e]+)\) scale\(1, -1\)">(?:(?!<\/g>).)*?<polygon class="assembly-pin1-indicator" points="([-\d.e]+),([-\d.e]+)[^"]*"([^>]*)>/gu,
      ),
    ];
    let checked = 0;
    for (const [, x, y, cornerX, cornerY, rest] of marks) {
      expect(rest).not.toContain('transform=');
      const centre = { x: Number(x), y: Number(y) };
      const part = placed(jst, 'top').find((element) => {
        const screen = toScreen(element['center'] as { x: number; y: number });
        return Math.hypot(screen.x - centre.x, screen.y - centre.y) < 1e-6;
      });
      const port = jst.find(
        (element) =>
          element.type === 'pcb_port' &&
          element['pcb_component_id'] === part?.['pcb_component_id'] &&
          pinOne.has(element['source_port_id']),
      );
      if (port === undefined) {
        continue;
      }
      const pin = toScreen(port as unknown as { x: number; y: number });
      // The mark's corner in the drawing: the group flips y.
      const corner = { x: centre.x + Number(cornerX), y: centre.y - Number(cornerY) };
      if (Math.abs(pin.x - centre.x) > 1) {
        expect(Math.sign(corner.x - centre.x)).toBe(Math.sign(pin.x - centre.x));
      }
      if (Math.abs(pin.y - centre.y) > 1) {
        expect(Math.sign(corner.y - centre.y)).toBe(Math.sign(pin.y - centre.y));
      }
      checked += 1;
    }
    // A mark on each of the 16 parts whose pins are not interchangeable; all but J_USB, whose ports carry no pin 1,
    // are checked against their pin 1.
    const marked = jst.filter((element) => element.type === 'source_component' && !element['are_pins_interchangeable']);
    expect(marks).toHaveLength(marked.length);
    expect(marked).toHaveLength(16);
    expect(checked).toBe(15);
  });
});

describe('assembly view sides and scale', () => {
  it('mirrors the bottom side: a part flips about the board centre, and the declared matrix reads it back', () => {
    const turned = withPartOnBottom(jst, 'U_SENSE');
    const part = placed(turned, 'bottom')[0]!;
    const { x: partX } = part['center'] as { x: number; y: number };
    const top = renderAssemblyView(turned);
    const bottom = renderAssemblyView(turned, { side: 'bottom' });
    const width = Number(/\swidth="([\d.]+)"/u.exec(rootTag(bottom))?.[1]);
    expect(bottom).toContain(`<g transform="matrix(-1 0 0 1 ${width} 0)">`);
    const [drawn] = outlineCentres(bottom);
    const shownX = width - drawn!.x;
    // Through the top side's matrix, the outline sits at the part's mirror image about the board's centre, x = 0.
    const unmirrored = matrixOf(top);
    expect((shownX - unmirrored.translateX) / unmirrored.a).toBeCloseTo(-partX, 2);
    // Through the bottom side's own (mirrored) matrix, the board readout gives the part's own x.
    const mirrored = matrixOf(bottom);
    expect(Math.abs((shownX - mirrored.translateX) / mirrored.a - partX)).toBeLessThan(0.01);
    // Its designator is drawn after the mirror, at the mirrored place, so it reads left to right.
    const label = /<text class="tau-assembly-designator" x="([-\d.e]+)"/u.exec(bottom)?.[1];
    expect(Number(label)).toBeCloseTo(shownX, 6);
  });

  it('declares the PCB view scale: millimetres to pixels, physical strokes and the board extent', () => {
    for (const side of ['top', 'bottom'] as const) {
      const svg = renderAssemblyView(jst, { side });
      const root = rootTag(svg);
      expect(root).toContain(' data-stroke-scaling="physical" ');
      expect(root).toContain(' data-tau-board-extent="-13 -21 13 21" ');
      const { a, d } = matrixOf(svg);
      expect(Math.abs(a)).toBeGreaterThan(0);
      expect(d).toBeCloseTo(-Math.abs(a), 9);
    }
  });

  it('draws on the PCB view surround with the board in its mask colour', () => {
    const svg = renderAssemblyView(jst);
    expect(svg).toContain(`class="tau-assembly-surround" fill="${pcbSurroundColor}"`);
    expect(themeColor(svg, '.pcb-board', 'fill')).toBe('rgb(34, 82, 31)');
    expect(svg).not.toContain('class="assembly-boundary"');
  });
});

describe('assembly view label contrast', () => {
  const measured = (svg: string): number => {
    const ink = parseCssColor(themeColor(svg, '.tau-assembly-designator', 'fill'), {});
    const halo = parseCssColor(themeColor(svg, '.tau-assembly-designator', 'stroke'), {});
    const board = parseCssColor(themeColor(svg, '.pcb-board', 'fill'), {});
    expect(halo).toEqual(board);
    return contrastRatio([ink!, halo!]);
  };

  it('keeps labels at 4.5:1 or more against the JST board mask', () => {
    expect(measured(renderAssemblyView(jst))).toBeGreaterThanOrEqual(minimumLabelContrast);
  });

  it.each(Object.keys(solderMaskPresets))('keeps 4.5:1 on a %s mask with each silkscreen colour', (mask) => {
    for (const silkscreen of Object.keys(silkscreenPresets)) {
      const board = jst.map((element) =>
        element.type === 'pcb_board' ? { ...element, solder_mask_color: mask, silkscreen_color: silkscreen } : element,
      );
      for (const side of ['top', 'bottom'] as const) {
        expect(
          measured(renderAssemblyView(board, { side })),
          `${mask} / ${silkscreen} / ${side}`,
        ).toBeGreaterThanOrEqual(minimumLabelContrast);
      }
    }
  });

  it('cuts the board’s cutouts through to the surround as true circles and rounded rectangles', () => {
    const svg = renderAssemblyView(arcBoard, { side: 'top' });
    const { a, d, translateX, translateY } = matrixOf(svg);
    const circle = /<circle class="tau-assembly-cutout" cx="([-\d.e]+)" cy="([-\d.e]+)" r="([-\d.e]+)"/u.exec(svg);
    expect(circle?.slice(1).map(Number)).toEqual([
      expect.closeTo(-14 * a + translateX, 6),
      expect.closeTo(8 * d + translateY, 6),
      expect.closeTo(3 * a, 6),
    ]);
    const rect = /<rect class="tau-assembly-cutout"[^>]*\brx="([-\d.e]+)"[^>]*transform="rotate\(([-\d.e]+) /u.exec(
      svg,
    );
    expect(rect?.slice(1).map(Number)).toEqual([expect.closeTo(1.5 * a, 6), -15]);
    // Drawn over the board and under every part: right after the board's edge.
    expect(svg.indexOf('tau-assembly-cutout')).toBeGreaterThan(svg.indexOf('class="pcb-board"'));
    expect(svg).toContain(`fill="${pcbSurroundColor}"`);
  });
});
