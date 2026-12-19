/*
 * Gate G2 of the electronics viewer charter on the JST programmer board: for sample points on every pad, trace
 * midpoint, via and pour, the electrical document's hit test against the copper element Chromium finds drawn there in
 * the PCB view, by type and layer. The view is drawn here, at test time, from the board's trimmed circuit JSON, so the
 * measure follows the plugin's conversion. D5 stands while at least 99.5 % agree, on each side and overall.
 */
import { admitElectrical, createElectricalHitIndex } from '@taucad/electrical';
import type { ElectricalPoint, TauElectricalPayload } from '@taucad/electrical';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';

import { renderPcbView, withElectricalDocument } from '#engine/pcb-view.js';
import copper from '#fixtures/electrical-model/jst-programmer.json';
import layers from '#fixtures/pcb-view/jst-programmer-layers.json';
import outline from '#fixtures/pcb-view/jst-programmer.json';

type Side = 'top' | 'bottom';
type Kind = 'pad' | 'trace' | 'via' | 'pour';
type Element = { type: string } & Record<string, unknown>;

/** The JST board as the trimmed fixtures hold it: every element the PCB view draws. */
const board: Element[] = [
  ...(copper.circuitJson as Element[]),
  ...(outline.circuitJson as Element[]).filter(({ type }) => /^pcb_(?:silkscreen|fabrication)/u.test(type)),
  ...(layers.circuitJson as Element[]),
];

/** The copper class of each circuit-to-svg `data-type`. */
const kindOf: ReadonlyMap<string, Kind> = new Map([
  ['pcb_smtpad', 'pad'],
  ['pcb_plated_hole', 'pad'],
  ['pcb_plated_hole_drill', 'pad'],
  ['pcb_trace', 'trace'],
  ['pcb_trace_soldermask', 'trace'],
  ['pcb_via', 'via'],
  ['pcb_copper_pour', 'pour'],
]);

/** A deterministic sequence in [0, 1). */
const randomFrom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

type Sample = { readonly sampleClass: Kind | 'random'; readonly point: ElectricalPoint };

/** Pads (centre and four inner points), trace segment midpoints, vias and 200 random points on the board. */
const samplesOf = (document: TauElectricalPayload, visible: ReadonlySet<string>): Sample[] => {
  const samples: Sample[] = [];
  const shown = (layerIds: readonly string[]): boolean => layerIds.some((layer) => visible.has(layer));
  for (const pad of document.pads) {
    const { shape } = pad;
    if (!shown(pad.layers) || (shape.type !== 'rect' && shape.type !== 'circle')) {
      continue;
    }
    const angle = ((shape.type === 'rect' ? (shape.rotation ?? 0) : 0) * Math.PI) / 180;
    const [halfX, halfY] =
      shape.type === 'rect' ? [shape.size[0] * 0.3, shape.size[1] * 0.3] : [shape.diameter * 0.3, 0];
    for (const [x, y] of [
      [0, 0],
      [halfX, halfY],
      [-halfX, halfY],
      [halfX, -halfY],
      [-halfX, -halfY],
    ] as const) {
      samples.push({
        sampleClass: 'pad',
        point: [
          shape.at[0] + x * Math.cos(angle) - y * Math.sin(angle),
          shape.at[1] + x * Math.sin(angle) + y * Math.cos(angle),
        ],
      });
    }
  }
  for (const trace of document.traces) {
    if (!shown([trace.layer])) {
      continue;
    }
    for (let index = 0; index + 3 < trace.points.length; index += 2) {
      samples.push({
        sampleClass: 'trace',
        point: [
          (trace.points[index]! + trace.points[index + 2]!) / 2,
          (trace.points[index + 1]! + trace.points[index + 3]!) / 2,
        ],
      });
    }
  }
  for (const via of document.vias) {
    samples.push({ sampleClass: 'via', point: via.at });
  }
  const ring = document.boards[0]!.outline[0] ?? [];
  const xs = ring.filter((_, index) => index % 2 === 0);
  const ys = ring.filter((_, index) => index % 2 === 1);
  const [minX, minY, maxX, maxY] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const random = randomFrom(7);
  for (let index = 0; index < 200; index++) {
    samples.push({
      sampleClass: 'random',
      point: [minX + 0.5 + random() * (maxX - minX - 1), minY + 0.5 + random() * (maxY - minY - 1)],
    });
  }
  return samples;
};

type Agreement = {
  readonly agreed: number;
  readonly total: number;
  /** Agreed and total per sample class. */
  readonly perClass: Record<string, [number, number]>;
  /** Disagreements by what is drawn against what the document hits. */
  readonly disagreements: Record<string, number>;
};

/**
 * The topmost copper element Chromium finds at a page point: its class and the layer it names.
 *
 * @param at - The point, in page pixels.
 * @returns The element's class and layer, or `undefined` when no copper is there.
 */
const drawnAt = (at: DOMPoint): { kind: Kind; layer: string } | undefined => {
  for (const element of document.elementsFromPoint(at.x, at.y)) {
    const typed = element.closest<SVGElement>('[data-type]');
    const kind = kindOf.get(typed?.dataset['type'] ?? '');
    if (typed && kind) {
      const layer = element instanceof SVGElement ? element.dataset['tauLayer'] : undefined;
      return { kind, layer: layer ?? typed.dataset['tauLayer'] ?? '' };
    }
  }
  return undefined;
};

/**
 * Draws one side of the board and compares, at each sample, the topmost copper element drawn there with the
 * document's first hit: the same kind, and the same layer unless the drawing names the element `through` or `drill`
 * (a via or plated hole drawn once for the whole stack).
 */
const agreementOf = (side: Side): Agreement => {
  const producer = { name: 'tscircuit', version: 'test' };
  const { content } = withElectricalDocument(renderPcbView(board, { side }), { circuitJson: board, producer });
  const host = document.createElement('div');
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.innerHTML = content;
  document.body.append(host);
  try {
    const svg = host.querySelector('svg')!;
    const outcome = admitElectrical(svg.querySelector('metadata')!.textContent);
    if (outcome.status !== 'admitted') {
      throw new Error('The PCB view carries no admissible electrical document.');
    }
    // The layers the view draws, as the document declares them.
    const drawnLayers = new Set(
      [...svg.querySelectorAll<SVGElement>('[data-tau-layer]')].map((element) => element.dataset['tauLayer']),
    );
    const visible = new Set(
      outcome.payload.boards[0]!.layers.filter(({ id }) => drawnLayers.has(id)).map(({ id }) => id),
    );
    const index = createElectricalHitIndex(outcome.payload);
    const matrix = /matrix\(([^)]*)\)/u.exec(svg.dataset['realToScreenTransform']!)![1]!;
    const boardToSvg = new DOMMatrix(matrix.split(',').map(Number));
    const svgToPage = svg.getScreenCTM()!;
    const perClass: Record<string, [number, number]> = {};
    const disagreements: Record<string, number> = {};
    for (const { sampleClass, point } of samplesOf(outcome.payload, visible)) {
      const at = new DOMPoint(point[0], point[1]).matrixTransform(boardToSvg).matrixTransform(svgToPage);
      const drawn = drawnAt(at);
      const [hit] = index.hitTest(point, { side, visibleLayers: visible });
      const through = drawn?.layer === 'layer:through' || drawn?.layer === 'layer:drill';
      const agree =
        drawn === undefined
          ? hit === undefined
          : hit !== undefined && hit.kind === drawn.kind && (through || hit.layer === drawn.layer);
      perClass[sampleClass] ??= [0, 0];
      const tally = perClass[sampleClass];
      tally[1]++;
      if (agree) {
        tally[0]++;
      } else {
        const key = `${sampleClass}: drawn ${drawn ? `${drawn.kind}@${drawn.layer}` : 'nothing'}, document ${hit ? `${hit.kind}@${hit.layer}` : 'nothing'}`;
        disagreements[key] = (disagreements[key] ?? 0) + 1;
      }
    }
    const counts = Object.values(perClass);
    return {
      agreed: counts.reduce((sum, [agreed]) => sum + agreed, 0),
      total: counts.reduce((sum, [, total]) => sum + total, 0),
      perClass,
      disagreements,
    };
  } finally {
    host.remove();
  }
};

const percent = (agreed: number, total: number): string => `${((agreed / total) * 100).toFixed(2)} %`;

describe('gate G2: the PCB view hit-tests as it is drawn (electronics viewer charter, D5)', () => {
  it('agrees with the electrical document on at least 99.5 % of the JST board, on each side and overall', async () => {
    await page.viewport(820, 1270);
    const sides = { top: agreementOf('top'), bottom: agreementOf('bottom') };
    for (const [side, { agreed, total, perClass, disagreements }] of Object.entries(sides)) {
      console.info(
        `G2 JST ${side}: ${agreed}/${total} = ${percent(agreed, total)}`,
        JSON.stringify(perClass),
        JSON.stringify(disagreements),
      );
    }
    const agreed = sides.top.agreed + sides.bottom.agreed;
    const total = sides.top.total + sides.bottom.total;
    console.info(`G2 JST overall: ${agreed}/${total} = ${percent(agreed, total)}`);

    // Every sample class is measured on the side that draws it: the top has the pads, both have traces and vias, and
    // the bottom has the pour.
    expect(Object.keys(sides.top.perClass).toSorted()).toEqual(['pad', 'random', 'trace', 'via']);
    expect(Object.keys(sides.bottom.perClass)).toContain('trace');
    for (const { agreed: sideAgreed, total: sideTotal } of Object.values(sides)) {
      expect(sideAgreed / sideTotal).toBeGreaterThanOrEqual(0.995);
    }
    expect(agreed / total).toBeGreaterThanOrEqual(0.995);
  });
});
