/*
 * Gate G2's agreement measure (electronics viewer charter, W4): for sample points on every pad, trace midpoint, via
 * and pour, the document's hit test against the element the browser finds drawn there. The board here is a synthetic
 * contract fixture drawn from its own document, because the producers that would draw a real board (W2, W3) are not
 * merged: it measures the hit test's geometry (rotation, corner radius, stroke caps, holes, layer order) against
 * Chromium's, not circuit-to-svg's conversion. G2 proper reruns this on the JST board once W3 draws it.
 */
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { admitElectrical, createElectricalHitIndex } from '@taucad/electrical';
import type { ElectricalPoint, TauElectricalPayload } from '@taucad/electrical';

const svgNamespace = 'http://www.w3.org/2000/svg';
const pixelsPerMillimetre = 12;

/** A deterministic sequence in [0, 1). */
const random = (() => {
  let seed = 7;
  return (): number => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
})();

const board = (): TauElectricalPayload => {
  const pads = Array.from({ length: 60 }, (_, index) => {
    const at = [-36 + (index % 10) * 8, -20 + Math.floor(index / 10) * 8] as const;
    const kind = index % 3;
    const shape =
      kind === 0
        ? { type: 'circle', at, diameter: 1.2 + random() }
        : {
            type: 'rect',
            at,
            size: [1 + 2 * random(), 0.8 + random()],
            rotation: Math.round(random() * 180),
            // Every second rectangle is a pill: its radius is half its smaller side.
            radius: kind === 2 ? 0.4 : 0.1,
          };
    return { id: `pad:u${index}.1`, component: 'component:u1', pin: '1', layers: ['layer:top'], shape };
  });
  const traces = Array.from({ length: 30 }, (_, index) => {
    const [x, y] = [-38 + random() * 70, -24 + random() * 44];
    return {
      id: `trace:${index}`,
      layer: index % 2 === 0 ? 'layer:top' : 'layer:bottom',
      width: 0.2 + random() * 0.4,
      points: [x, y, x + 3 + random() * 4, y, x + 6 + random() * 4, y + 2 + random() * 3],
    };
  });
  const vias = Array.from({ length: 12 }, (_, index) => ({
    id: `via:${index}`,
    at: [-34 + index * 6, 26],
    diameter: 0.8,
    drill: 0.4,
    layers: ['layer:top', 'layer:bottom'],
  }));
  const outcome = admitElectrical(
    JSON.stringify({
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      boards: [
        {
          id: 'board:0',
          outline: [[-40, -30, 40, -30, 40, 30, -40, 30]],
          thickness: 1.6,
          layers: [
            { id: 'layer:top', name: 'Top copper', kind: 'copper', side: 'top' },
            { id: 'layer:bottom', name: 'Bottom copper', kind: 'copper', side: 'bottom' },
          ],
        },
      ],
      nets: [],
      components: [{ id: 'component:u1', refdes: 'U1', side: 'top', at: [0, 0], rotation: 0 }],
      pads,
      traces,
      vias,
      pours: [
        {
          id: 'pour:0',
          layer: 'layer:bottom',
          rings: [
            [-39, -29, 39, -29, 39, 29, -39, 29],
            [-10, -5, 10, -5, 10, 5, -10, 5],
          ],
        },
      ],
      markers: [],
    }),
  );
  if (outcome.status !== 'admitted') {
    throw new Error(outcome.issues[0]?.message);
  }
  return outcome.payload;
};

const ringPath = (rings: ReadonlyArray<readonly number[]>): string =>
  rings
    .map((ring) => {
      const pairs = Array.from({ length: ring.length / 2 }, (_, index) => `${ring[2 * index]} ${ring[2 * index + 1]}`);
      return `M${pairs.join('L')}Z`;
    })
    .join('');

const element = (name: string, attributes: Record<string, string | number>): SVGElement => {
  const node = document.createElementNS(svgNamespace, name);
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, String(value));
  }
  return node;
};

/** Draws the top view as a PCB drawing does: bottom layer first, and on each layer pours, traces, vias, then pads. */
const draw = (payload: TauElectricalPayload): SVGSVGElement => {
  const svg = element('svg', { width: 80 * pixelsPerMillimetre, height: 60 * pixelsPerMillimetre }) as SVGSVGElement;
  svg.style.position = 'fixed';
  svg.style.inset = '0';
  const root = element('g', {
    transform: `matrix(${pixelsPerMillimetre},0,0,${-pixelsPerMillimetre},${40 * pixelsPerMillimetre},${30 * pixelsPerMillimetre})`,
  });
  svg.append(root);
  for (const layer of ['layer:bottom', 'layer:top']) {
    for (const pour of payload.pours.filter((candidate) => candidate.layer === layer)) {
      root.append(element('path', { 'data-tau-id': pour.id, d: ringPath(pour.rings), 'fill-rule': 'evenodd' }));
    }
    for (const trace of payload.traces.filter((candidate) => candidate.layer === layer)) {
      root.append(
        element('path', {
          'data-tau-id': trace.id,
          d: ringPath([trace.points]).replace('Z', ''),
          fill: 'none',
          stroke: 'black',
          'stroke-width': trace.width,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      );
    }
    if (layer === 'layer:top') {
      for (const via of payload.vias) {
        root.append(element('circle', { 'data-tau-id': via.id, cx: via.at[0], cy: via.at[1], r: via.diameter / 2 }));
      }
      for (const pad of payload.pads) {
        const { shape } = pad;
        if (shape.type === 'circle') {
          root.append(
            element('circle', { 'data-tau-id': pad.id, cx: shape.at[0], cy: shape.at[1], r: shape.diameter / 2 }),
          );
        } else if (shape.type === 'rect') {
          const [width, height] = shape.size;
          root.append(
            element('rect', {
              'data-tau-id': pad.id,
              x: -width / 2,
              y: -height / 2,
              width,
              height,
              rx: shape.radius ?? 0,
              transform: `translate(${shape.at[0]} ${shape.at[1]}) rotate(${shape.rotation ?? 0})`,
            }),
          );
        }
      }
    }
  }
  document.body.append(svg);
  return svg;
};

/** Points well inside every object: a pad's centre and four points toward its corners, trace midpoints, via centres and pour interior. */
const samples = (payload: TauElectricalPayload): ElectricalPoint[] => [
  ...payload.pads.flatMap(({ shape }) => {
    if (shape.type === 'circle') {
      const reach = shape.diameter * 0.3;
      return [shape.at, [shape.at[0] + reach, shape.at[1]], [shape.at[0], shape.at[1] - reach]] as ElectricalPoint[];
    }
    if (shape.type !== 'rect') {
      return [];
    }
    const angle = ((shape.rotation ?? 0) * Math.PI) / 180;
    const [halfWidth, halfHeight] = [shape.size[0] * 0.3, shape.size[1] * 0.3];
    return [
      [0, 0],
      [halfWidth, halfHeight],
      [-halfWidth, halfHeight],
      [halfWidth, -halfHeight],
      [-halfWidth, -halfHeight],
    ].map(
      ([x = 0, y = 0]): ElectricalPoint => [
        shape.at[0] + x * Math.cos(angle) - y * Math.sin(angle),
        shape.at[1] + x * Math.sin(angle) + y * Math.cos(angle),
      ],
    );
  }),
  ...payload.traces.flatMap(({ points }) =>
    Array.from(
      { length: points.length / 2 - 1 },
      (_, index): ElectricalPoint => [
        ((points[2 * index] ?? 0) + (points[2 * index + 2] ?? 0)) / 2,
        ((points[2 * index + 1] ?? 0) + (points[2 * index + 3] ?? 0)) / 2,
      ],
    ),
  ),
  ...payload.vias.map(({ at }) => at),
  ...Array.from({ length: 200 }, (): ElectricalPoint => [-38 + random() * 76, -28 + random() * 56]),
];

describe('electrical hit test agreement with the drawing (gate G2, contract fixture)', () => {
  it('names the same topmost object as the browser at 99.5 % of sampled points or more', async () => {
    // The whole board on screen: the browser finds nothing drawn outside the viewport.
    await page.viewport(80 * pixelsPerMillimetre + 40, 60 * pixelsPerMillimetre + 40);
    const payload = board();
    const svg = draw(payload);
    const index = createElectricalHitIndex(payload);
    const points = samples(payload);
    const disagreements: string[] = [];
    try {
      for (const point of points) {
        const screen = new DOMPoint(point[0], point[1]).matrixTransform(
          (svg.firstElementChild as SVGGraphicsElement).getScreenCTM()!,
        );
        const drawn = document
          .elementsFromPoint(screen.x, screen.y)
          .map((candidate) => (candidate instanceof SVGElement ? candidate.dataset['tauId'] : undefined))
          .find((id) => id !== undefined);
        const [hit] = index.hitTest(point, { side: 'top' });
        if (drawn !== hit?.id) {
          disagreements.push(`(${point[0].toFixed(3)}, ${point[1].toFixed(3)}): drawn ${drawn}, hit ${hit?.id}`);
        }
      }
    } finally {
      svg.remove();
    }
    const agreement = 1 - disagreements.length / points.length;
    console.info(
      `G2 agreement on the contract fixture: ${(agreement * 100).toFixed(2)} % of ${points.length} points`,
      disagreements,
    );

    expect(points.length).toBeGreaterThan(400);
    expect(agreement).toBeGreaterThanOrEqual(0.995);
  });
});
