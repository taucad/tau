// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names. */

/**
 * Fabrication exports (PCB view audit WP8): the `gerber` zip of Gerber and Excellon drill files and the `pnp`
 * pick-and-place CSV, both from tscircuit's own exporters, read back through the public document API. Each Gerber file
 * is checked as a reader would parse it (format, units, apertures defined before use, coordinates, end of file), and
 * the silkscreen is measured against the views' stroke-font layout.
 * The assembly view, the fabrication drawing of where each part goes, is measured on the same board.
 */

import { esbuildBundler } from '@taucad/esbuild';
import { middleware } from '@taucad/middleware';
import { asKnownArtifact, defineRuntime } from '@taucad/runtime';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import { unzipSync } from 'fflate';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { fabricationFileName } from '#engine/fabrication.js';
import { blinker555 } from '#fixtures/breadboard/boards.js';
import { layoutStrokeText } from '#engine/stroke-font.js';
import { tscircuitKernel } from '#tscircuit.kernel.js';

/** Top and bottom parts, plated through holes, an unplated hole, a bottom-to-top trace and loose silkscreen text. */
const fabricationBoard = `
  export default () => (
    <board width="30mm" height="20mm">
      <resistor name="R1" resistance="1k" footprint="0402" pcbX={-8} pcbY={4} />
      <resistor name="R2" resistance="10k" footprint="0402" pcbX={-8} pcbY={-4} layer="bottom" pcbRotation={90} />
      <chip name="U1" footprint="soic8" pcbX={6} pcbY={0} layer="bottom" pcbRotation={45} />
      <pinheader name="J1" pinCount={3} pcbX={-2} pcbY={-6} />
      <hole diameter="3mm" pcbX={12} pcbY={7} />
      <silkscreentext text="TAU" pcbX={0} pcbY={8} fontSize={1} />
      <trace from=".R1 > .pin2" to=".U1 > .pin1" />
    </board>
  );
`;

/** Silkscreen text alone, so every stroke on the top silkscreen belongs to it. */
const textBoard = `
  export default () => (
    <board width="20mm" height="10mm">
      <silkscreentext text="HELL 41" pcbX={1} pcbY={-1} fontSize={1.5} />
    </board>
  );
`;

/** Ten copper layers: a via through the whole stack (`inner1` to `inner8`) and a blind via from the top to `inner2` (L1 to L3). */
const tenLayerBoard = `
  export default () => (
    <board width="20mm" height="10mm" layers={10}>
      <via pcbX={-4} pcbY={0} holeDiameter="0.3mm" outerDiameter="0.6mm" fromLayer="top" toLayer="bottom" />
      <via pcbX={4} pcbY={0} holeDiameter="0.3mm" outerDiameter="0.6mm" fromLayer="top" toLayer="inner2" />
    </board>
  );
`;

/** A trace with teardrops from a resistor to a via placed on its own, as a fan-out via is. */
const teardropBoard = `
  export default () => (
    <board width="20mm" height="10mm">
      <resistor name="R1" resistance="1k" footprint="0603" pcbX={-5} pcbY={0} />
      <via pcbX={2} pcbY={0} holeDiameter="0.3mm" outerDiameter="0.6mm" fromLayer="top" toLayer="bottom" connectsTo="net.GND" />
      <trace from=".R1 > .pin2" to="net.GND" thickness="0.15mm" pcbTeardrops pcbTeardropStart={false} pcbPath={[{ x: 7, y: 0 }]} />
    </board>
  );
`;

const schematicOnly = `
  export default () => (
    <group>
      <resistor name="R1" resistance="1k" schX={0} schY={0} />
    </group>
  );
`;

const fetchGuard = vi.fn((): never => {
  throw new Error('network access is not allowed during a tscircuit render');
});

const createRuntime = () =>
  defineRuntime({
    plugins: [middleware()],
    kernels: [tscircuitKernel({ parts: 'local' })],
    bundlers: [esbuildBundler()],
  });

type Client = ReturnType<typeof createTestRuntimeClient<ReturnType<typeof createRuntime>>>;
const clients = new Set<Client>();

const open = (source: string) => {
  const client = createTestRuntimeClient({ runtime: createRuntime(), files: { 'main.tsx': source } });
  clients.add(client);
  return client.open({ source: { path: 'main.tsx' }, watch: false });
};
type Document = ReturnType<typeof open>;

const exportFile = async (
  document: Document,
  id: 'gerber' | 'pnp' | 'circuit',
): Promise<{ name: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> }> => {
  const result = await document.export(id);
  if (!result.success) {
    throw new Error(result.issues.map((issue) => issue.message).join('\n'));
  }
  expect(result.files).toHaveLength(1);
  return result.files[0];
};

type Element = Record<string, unknown> & { type: string };

const circuitOf = async (document: Document): Promise<Element[]> => {
  const file = await exportFile(document, 'circuit');
  return JSON.parse(new TextDecoder().decode(file.bytes)) as Element[];
};

const zipEntries = async (document: Document): Promise<Map<string, string>> => {
  const file = await exportFile(document, 'gerber');
  expect(file.name).toBe('gerbers.zip');
  expect(file.mimeType).toBe('application/zip');
  const decoder = new TextDecoder();
  return new Map(Object.entries(unzipSync(file.bytes)).map(([name, bytes]) => [name, decoder.decode(bytes)]));
};

type Point = readonly [x: number, y: number];
type Stroke = { readonly aperture: number; readonly from: Point; readonly to: Point };

/**
 * Parses a Gerber file as a reader must, failing on anything it could not plot: the coordinate format and units come
 * first, every aperture is defined before it is selected, every coordinate parses at the declared format, and the
 * file ends with `M02*`. Returns the apertures' diameters and every stroke and flash, in millimetres.
 */
const parseGerber = (name: string, text: string) => {
  const lines = text.trim().split('\n');
  expect(lines.at(-1), name).toBe('M02*');
  const format = lines.indexOf('%FSLAX46Y46*%');
  const units = lines.indexOf('%MOMM*%');
  const firstOperation = lines.findIndex((line) => /D0[123]\*$/u.test(line));
  expect(format, `${name} format`).toBeGreaterThanOrEqual(0);
  expect(units, `${name} units`).toBeGreaterThanOrEqual(0);
  if (firstOperation !== -1) {
    expect(format, name).toBeLessThan(firstOperation);
    expect(units, name).toBeLessThan(firstOperation);
  }
  const apertures = new Map<number, number | undefined>();
  const strokes: Stroke[] = [];
  const flashes: Array<{ aperture: number; at: Point }> = [];
  let current: number | undefined;
  let position: Point = [0, 0];
  for (const line of lines) {
    const definition = /^%ADD(\d+)([A-Za-z_]\w*)(?:,([\d.]+))?/u.exec(line);
    if (definition) {
      apertures.set(Number(definition[1]), definition[2] === 'C' ? Number(definition[3]) : undefined);
      continue;
    }
    const select = /^(?:G54)?D(\d+)\*$/u.exec(line);
    if (select && Number(select[1]) >= 10) {
      current = Number(select[1]);
      expect(apertures.has(current), `${name} selects undefined aperture D${current}`).toBe(true);
      continue;
    }
    const operation = /^(?:X(-?\d+))?(?:Y(-?\d+))?(?:I-?\d+J-?\d+)?D0([123])\*$/u.exec(line);
    if (operation) {
      // Leading zeros present, six decimals (FSLAX46Y46).
      const next: Point = [
        operation[1] === undefined ? position[0] : Number(operation[1]) / 1e6,
        operation[2] === undefined ? position[1] : Number(operation[2]) / 1e6,
      ];
      expect(Number.isFinite(next[0]) && Number.isFinite(next[1]), `${name}: ${line}`).toBe(true);
      if (operation[3] === '1' && current !== undefined) {
        strokes.push({ aperture: current, from: position, to: next });
      } else if (operation[3] === '3') {
        expect(current, `${name} flashes with no aperture`).toBeDefined();
        flashes.push({ aperture: current ?? -1, at: next });
      }
      position = next;
    }
  }
  return { apertures, strokes, flashes };
};

/**
 * Parses an Excellon file: `M48` header, metric units, tools defined before use, one hit per coordinate line, `M30`.
 *
 * @returns Hits per tool diameter in millimetres.
 */
const parseDrill = (name: string, text: string): Array<{ diameter: number; at: Point }> => {
  const lines = text.trim().split('\n');
  expect(lines[0], name).toBe('M48');
  expect(lines.at(-1), name).toBe('M30');
  expect(
    lines.some((line) => line.startsWith('METRIC')),
    `${name} units`,
  ).toBe(true);
  const tools = new Map<string, number>();
  const hits: Array<{ diameter: number; at: Point }> = [];
  let tool: string | undefined;
  for (const line of lines) {
    const definition = /^(T\d+)C([\d.]+)/u.exec(line);
    if (definition) {
      tools.set(definition[1] ?? '', Number(definition[2]));
      continue;
    }
    if (/^T\d+$/u.test(line)) {
      tool = line;
      expect(tools.has(line), `${name} uses undefined tool ${line}`).toBe(true);
      continue;
    }
    const hit = /^X(-?[\d.]+)Y(-?[\d.]+)$/u.exec(line);
    if (hit) {
      expect(tool, `${name} drills with no tool`).toBeDefined();
      hits.push({ diameter: tools.get(tool ?? '') ?? Number.NaN, at: [Number(hit[1]), Number(hit[2])] });
    }
  }
  return hits;
};

const csvRows = (text: string): string[][] =>
  text
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.split(',').map((cell) => cell.replaceAll('"', '')));

beforeAll(() => {
  vi.stubGlobal('fetch', fetchGuard);
});

afterEach(async () => {
  await Promise.all([...clients].map(async (client) => client.shutdown()));
  clients.clear();
  expect(fetchGuard).not.toHaveBeenCalled();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('fabricationFileName', () => {
  it.each([
    ['F_Cu.gbr', 'board-F_Cu.gtl'],
    ['B_Cu.gbr', 'board-B_Cu.gbl'],
    ['In1_Cu.gbr', 'board-In1_Cu.g1'],
    ['In2_Cu.gbr', 'board-In2_Cu.g2'],
    ['F_Mask.gbr', 'board-F_Mask.gts'],
    ['B_Mask.gbr', 'board-B_Mask.gbs'],
    ['F_Paste.gbr', 'board-F_Paste.gtp'],
    ['B_Paste.gbr', 'board-B_Paste.gbp'],
    ['F_SilkScreen.gbr', 'board-F_Silkscreen.gto'],
    ['B_SilkScreen.gbr', 'board-B_Silkscreen.gbo'],
    ['Edge_Cuts.gbr', 'board-Edge_Cuts.gm1'],
    ['F_Fab.gbr', 'board-F_Fab.gbr'],
    ['drill-L1-L4.drl', 'board-PTH.drl'],
    ['drill-L1-L2.drl', 'board-L1-L2-PTH.drl'],
    ['drill_npth.drl', 'board-NPTH.drl'],
    ['unknown.gbr', 'board-unknown.gbr'],
  ])('should name %s as KiCad writes it with Protel extensions (%s on four layers)', (name, expected) => {
    expect(fabricationFileName(name, 4)).toBe(expected);
  });
});

describe('gerber export', () => {
  it('should zip every layer and drill file for a two-layer board, each one a well-formed Gerber or Excellon file', async () => {
    const document = open(fabricationBoard);
    const entries = await zipEntries(document);

    expect([...entries.keys()].sort()).toEqual(
      [
        'board-B_Cu.gbl',
        'board-B_Mask.gbs',
        'board-B_Paste.gbp',
        'board-B_Silkscreen.gbo',
        'board-Edge_Cuts.gm1',
        'board-F_Cu.gtl',
        'board-F_Mask.gts',
        'board-F_Paste.gtp',
        'board-F_Silkscreen.gto',
        'board-NPTH.drl',
        'board-PTH.drl',
      ].sort(),
    );
    for (const [name, text] of entries) {
      if (name.endsWith('.drl')) {
        parseDrill(name, text);
      } else {
        parseGerber(name, text);
      }
    }
    // Each layer names its own function for the fabricator (Gerber X2).
    expect(entries.get('board-F_Cu.gtl')).toContain('%TF.FileFunction,Copper,L1,Top');
    expect(entries.get('board-B_Cu.gbl')).toContain('%TF.FileFunction,Copper,L2,Bot');
    expect(entries.get('board-B_Silkscreen.gbo')).toContain('%TF.FileFunction,Legend,Bot');
  });

  it('should drill one hit per plated hole and via and one per unplated hole, at their sizes and positions', async () => {
    const document = open(fabricationBoard);
    const [entries, circuit] = await Promise.all([zipEntries(document), circuitOf(document)]);

    const plated = circuit.filter((element) => element.type === 'pcb_plated_hole' || element.type === 'pcb_via');
    const unplated = circuit.filter((element) => element.type === 'pcb_hole');
    expect(plated.length).toBeGreaterThanOrEqual(3);
    expect(unplated).toHaveLength(1);

    const platedHits = parseDrill('PTH', entries.get('board-PTH.drl') ?? '');
    const unplatedHits = parseDrill('NPTH', entries.get('board-NPTH.drl') ?? '');
    expect(platedHits).toHaveLength(plated.length);
    expect(unplatedHits).toEqual([{ diameter: 3, at: [12, 7] }]);
    for (const hole of plated) {
      const diameter = Number(hole['hole_diameter']);
      const hit = platedHits.find(
        ({ at }) => Math.abs(at[0] - Number(hole['x'])) < 1e-3 && Math.abs(at[1] - Number(hole['y'])) < 1e-3,
      );
      expect(hit?.diameter, JSON.stringify(hole)).toBeCloseTo(diameter, 3);
    }
  });

  it('should plot silkscreen text at the views’ stroke-font metrics: stroke width and extent', async () => {
    const document = open(textBoard);
    const [entries, circuit] = await Promise.all([zipEntries(document), circuitOf(document)]);
    const text = circuit.find((element) => element.type === 'pcb_silkscreen_text');
    expect(text?.['text']).toBe('HELL 41');

    const layout = layoutStrokeText('HELL 41', 1.5, 'center');
    const { apertures, strokes } = parseGerber('F_Silkscreen', entries.get('board-F_Silkscreen.gto') ?? '');
    expect(strokes.length).toBeGreaterThan(0);
    // One stroke width for all the text: the stroke font's.
    const widths = new Set(strokes.map(({ aperture }) => apertures.get(aperture)));
    expect([...widths]).toHaveLength(1);
    expect([...widths][0]).toBeCloseTo(layout.strokeWidth, 5);

    // The plotted strokes cover the same box as the views' layout about the text's anchor. These glyphs are straight
    // strokes, so the views' curve refinement changes nothing.
    const anchor = text?.['anchor_position'] as { x: number; y: number };
    const box = (points: readonly Point[]) => ({
      minX: Math.min(...points.map(([x]) => x)),
      maxX: Math.max(...points.map(([x]) => x)),
      minY: Math.min(...points.map(([, y]) => y)),
      maxY: Math.max(...points.map(([, y]) => y)),
    });
    const plotted = box(strokes.flatMap(({ from, to }) => [from, to]));
    const expected = box(layout.segments.flat().map(([x, y]) => [x + anchor.x, y + anchor.y] as const));
    for (const key of ['minX', 'maxX', 'minY', 'maxY'] as const) {
      expect(plotted[key], key).toBeCloseTo(expected[key], 3);
    }
  });

  it('should plot a teardrop at a free-standing via as a region that widens to the taper’s end', async () => {
    const document = open(teardropBoard);
    const [entries, circuit] = await Promise.all([zipEntries(document), circuitOf(document)]);

    const route = circuit.find((element) => element.type === 'pcb_trace')?.['route'] as Element[];
    const taper = route.find((point) => point['width_interpolation_mode'] !== undefined);
    // Curved sides that settle onto the trace 1.4 pad diameters from the 0.6 mm pad's centre.
    expect(taper).toMatchObject({ start_width: 0.15, width_interpolation_mode: 'quadratic' });
    expect(taper?.['x']).toBeCloseTo(2 - 0.84, 6);
    const wide = route[route.indexOf(taper!) + 1]!;
    const [inset, halfWidth] = [2 - Number(wide['x']), Number(taper?.['end_width']) / 2];
    expect(Math.hypot(inset, halfWidth)).toBeCloseTo(0.3, 6);
    // The parabola's slope at its wide end is the circle's own there, so the side runs off the pad without a corner.
    expect((2 * (halfWidth - 0.075)) / (0.84 - inset)).toBeCloseTo(inset / halfWidth, 6);

    const copper = entries.get('board-F_Cu.gtl') ?? '';
    parseGerber('F_Cu', copper);
    const regions = [...copper.matchAll(/G36\*\n([\s\S]*?)G37\*/gu)].map(([, body]) =>
      [...body!.matchAll(/X(-?\d+)Y(-?\d+)D0[12]\*/gu)].map(([, x, y]): Point => [Number(x) / 1e6, Number(y) / 1e6]),
    );
    expect(regions).toHaveLength(1);
    const [outline] = regions;
    expect(outline!.at(0)).toEqual(outline!.at(-1));
    expect(Math.min(...outline!.map(([x]) => x))).toBeCloseTo(2 - 0.84 - 0.075, 2);
    expect(Math.max(...outline!.map(([, y]) => y))).toBeCloseTo(halfWidth, 3);
    // Still well over half the pad's width where it leaves the pad, then close to the trace's by the end.
    const widthAt = (at: number) => Math.max(...outline!.filter(([x]) => Math.abs(x - at) < 0.02).map(([, y]) => y));
    expect(widthAt(2 - 0.3)).toBeGreaterThan(0.17);
    expect(widthAt(2 - 0.6)).toBeLessThan(0.11);
    // All the copper past the taper's wide end lies under the pad.
    const underPad = outline!.filter(([x]) => x > Number(wide['x']) + 1e-6);
    expect(underPad.length).toBeGreaterThan(0);
    expect(Math.max(...underPad.map(([x, y]) => Math.hypot(x - 2, y)))).toBeLessThan(0.3 + 1e-3);
  });

  it('should drill a ten-layer board: a through via in the stack file and a blind via in its own span', async () => {
    const document = open(tenLayerBoard);
    const [entries, circuit] = await Promise.all([zipEntries(document), circuitOf(document)]);

    const vias = circuit.filter((element) => element.type === 'pcb_via');
    expect(vias).toHaveLength(2);
    // Core lists every copper layer a through via passes, `inner7` and `inner8` included.
    expect(vias.map((via) => via['layers'])).toContainEqual(expect.arrayContaining(['inner7', 'inner8']));
    for (let layer = 1; layer <= 8; layer++) {
      expect(entries.has(`board-In${layer}_Cu.g${layer}`), `In${layer}_Cu`).toBe(true);
    }
    expect(parseDrill('PTH', entries.get('board-PTH.drl') ?? '')).toEqual([{ diameter: 0.3, at: [-4, 0] }]);
    expect(parseDrill('L1-L3', entries.get('board-L1-L3-PTH.drl') ?? '')).toEqual([{ diameter: 0.3, at: [4, 0] }]);
  });

  it('should offer fabrication exports only for a circuit with a board', async () => {
    const document = open(schematicOnly);
    const results = await Promise.all([document.export('gerber'), document.export('pnp')]);
    for (const result of results) {
      expect(result.success ? [] : result.issues.map((issue) => issue.code)).toEqual(['EXPORT_UNKNOWN']);
    }
  });
});

describe('pnp export', () => {
  it('should list one row per placed part with its side and rotation, a bottom part as its pads lie', async () => {
    const document = open(fabricationBoard);
    const [file, circuit] = await Promise.all([exportFile(document, 'pnp'), circuitOf(document)]);
    expect(file.name).toBe('pnp.csv');
    expect(file.mimeType).toBe('text/csv');

    const [header, ...rows] = csvRows(new TextDecoder().decode(file.bytes));
    expect(header).toEqual(['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation']);
    expect(rows).toHaveLength(circuit.filter((element) => element.type === 'pcb_component').length);
    expect(rows).toEqual([
      ['R1', '-8.000', '4.000', 'top', '0'],
      ['R2', '-8.000', '-4.000', 'bottom', '90'],
      ['U1', '6.000', '0.000', 'bottom', '45'],
      ['J1', '-2.000', '-6.000', 'top', '0'],
    ]);

    // The rotation is counter-clockwise seen from the top, of the footprint mirrored onto the bottom: R2's pin 1, at
    // R1's unrotated pin-1 offset mirrored in X and turned by R2's rotation, lands where core put it.
    const componentId = (name: string) => {
      const source = circuit.find((element) => element.type === 'source_component' && element['name'] === name);
      return circuit.find(
        (element) =>
          element.type === 'pcb_component' && element['source_component_id'] === source?.['source_component_id'],
      )?.['pcb_component_id'];
    };
    const pin1 = (name: string) =>
      circuit.find(
        (element) =>
          element.type === 'pcb_smtpad' &&
          element['pcb_component_id'] === componentId(name) &&
          Array.isArray(element['port_hints']) &&
          element['port_hints'].includes('1'),
      ) as { x: number; y: number; layer: string } | undefined;
    const reference = pin1('R1');
    const bottom = pin1('R2');
    expect(bottom?.layer).toBe('bottom');
    const local = [-((reference?.x ?? 0) - -8), (reference?.y ?? 0) - 4] as const;
    const turn = (Number(rows[1]?.[4]) * Math.PI) / 180;
    expect(bottom?.x).toBeCloseTo(-8 + local[0] * Math.cos(turn) - local[1] * Math.sin(turn), 6);
    expect(bottom?.y).toBeCloseTo(-4 + local[0] * Math.sin(turn) + local[1] * Math.cos(turn), 6);
  });

  it('should leave the bill of materials on its own export ID now that two exports write CSV', async () => {
    const document = open(fabricationBoard);
    const ambiguous = await document.export('csv');
    expect(ambiguous.success).toBe(false);
    expect(ambiguous.success ? [] : ambiguous.issues.map((issue) => issue.code)).toContain('EXPORT_AMBIGUOUS');
    const bom = await document.export('bom');
    expect(bom.success && bom.files[0].name).toBe('bom.csv');
  });
});

describe('assembly view', () => {
  const renderView = async (document: Document, side: 'top' | 'bottom'): Promise<string> => {
    const view = document.view('assembly', { options: { side } });
    const outcome = await view.rendering();
    view.close();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`The ${side} assembly view did not render`);
    }
    const artifact = asKnownArtifact(outcome.rendering.artifact);
    if (artifact?.mimeType !== 'image/svg+xml') {
      throw new TypeError('The assembly view returned no SVG');
    }
    return artifact.content;
  };

  const designators = (svg: string): string[] =>
    [...svg.matchAll(/<text class="tau-assembly-designator"[^>]*>([^<]*)<\/text>/gu)].map(([, name]) => name ?? '');

  it("should draw each side's parts alone, the bottom mirrored about the board's centre", async () => {
    const document = open(fabricationBoard);
    const [circuit, top, bottom] = await Promise.all([
      circuitOf(document),
      renderView(document, 'top'),
      renderView(document, 'bottom'),
    ]);
    const names = new Map(
      circuit
        .filter((element) => element.type === 'source_component')
        .map((element) => [element['source_component_id'], element['name']]),
    );
    const placed = (side: 'top' | 'bottom') =>
      circuit
        .filter((element) => element.type === 'pcb_component' && element['layer'] === side)
        .map((element) => String(names.get(element['source_component_id'])))
        .sort((first, second) => first.localeCompare(second));
    expect(placed('top')).toEqual(['J1', 'R1']);
    expect(placed('bottom')).toEqual(['R2', 'U1']);
    expect(designators(top).sort()).toEqual(placed('top'));
    expect(designators(bottom).sort()).toEqual(placed('bottom'));
    expect(top.match(/class="assembly-component"/gu)).toHaveLength(2);
    expect(bottom.match(/class="assembly-component"/gu)).toHaveLength(2);

    // U1 sits at x = 6 mm on the 30 mm board centred on x = 0. Seen from below, its label lies where x = -6 mm lies
    // from above, and the bottom view's own matrix reads it as x = 6 mm.
    const matrix = (svg: string) =>
      /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(svg)?.[1]?.split(',').map(Number) ?? [];
    const [topA = 0, topE = 0] = [matrix(top)[0], matrix(top)[4]];
    const [bottomA = 0, bottomE = 0] = [matrix(bottom)[0], matrix(bottom)[4]];
    const labelX = Number(/<text class="tau-assembly-designator" x="([-\d.e]+)"[^>]*>U1</u.exec(bottom)?.[1]);
    expect(Math.abs((labelX - topE) / topA - -6)).toBeLessThan(0.01);
    expect(Math.abs((labelX - bottomE) / bottomA - 6)).toBeLessThan(0.01);
  });

  it('should offer the assembly view only for a circuit with a board', async () => {
    const evaluated = await open(schematicOnly).evaluation();
    if (evaluated.superseded || !evaluated.evaluation.success) {
      throw new Error('The schematic did not evaluate');
    }
    expect(evaluated.evaluation.views.map(({ id }) => id)).toEqual(['schematic', 'breadboard']);
    const board = await open(fabricationBoard).evaluation();
    if (board.superseded || !board.evaluation.success) {
      throw new Error('The board did not evaluate');
    }
    expect(board.evaluation.views.map(({ id }) => id)).toContain('assembly');
  });
});

describe('breadboard view', () => {
  it('should build a circuit on the breadboard through the kernel, offered with or without a board', async () => {
    const document = open(blinker555);
    const evaluated = await document.evaluation();
    if (evaluated.superseded || !evaluated.evaluation.success) {
      throw new Error('The 555 blinker did not evaluate');
    }
    expect(evaluated.evaluation.views.map(({ id }) => id)).toContain('breadboard');
    const view = document.view('breadboard', { options: {} });
    const outcome = await view.rendering();
    view.close();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error('The breadboard view did not render');
    }
    const artifact = asKnownArtifact(outcome.rendering.artifact);
    if (artifact?.mimeType !== 'image/svg+xml') {
      throw new TypeError('The breadboard view returned no SVG');
    }
    expect(artifact.content).toContain('data-tau-breadboard="BB400"');
    expect(artifact.content).toContain('>NE555P<');
    expect(outcome.rendering.issues.filter((issue) => issue.message.includes('breadboard'))).toEqual([]);
  });
});
