// @vitest-environment node
/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON's own field names. */

import { describe, expect, it } from 'vitest';

import { boardSurfacesOf } from '#board-geometry.js';
import type { BoardSurface } from '#engine/board-units.js';
import { UnitCache } from '#unit-cache.js';

type Element = { type: string } & Record<string, unknown>;

const board: Element = {
  type: 'pcb_board',
  pcb_board_id: 'b',
  center: { x: 0, y: 0 },
  width: 20,
  height: 12,
  thickness: 1.6,
  num_layers: 2,
};
const pad = (x: number, y: number, size: Partial<Record<'width' | 'height', number>> = {}): Element => ({
  type: 'pcb_smtpad',
  shape: 'rect',
  layer: 'top',
  x,
  y,
  width: 0.6,
  height: 0.8,
  ...size,
});
const via = (x: number, y: number): Element => ({
  type: 'pcb_via',
  x,
  y,
  outer_diameter: 0.6,
  hole_diameter: 0.3,
  layers: ['top', 'bottom'],
});
const trace = (...points: ReadonlyArray<readonly [number, number]>): Element => ({
  type: 'pcb_trace',
  route: points.map(([x, y]) => ({ route_type: 'wire', layer: 'top', width: 0.2, x, y })),
});
const line = (...points: ReadonlyArray<readonly [number, number]>): Element => ({
  type: 'pcb_silkscreen_path',
  layer: 'top',
  stroke_width: 0.1,
  route: points.map(([x, y]) => ({ x, y })),
});

/** Builds boards from one memory and says what each made, by kind. */
const builder = () => {
  const built: Record<string, number> = {};
  const held = new UnitCache('', Number.POSITIVE_INFINITY);
  const units = Object.assign(Object.create(held) as UnitCache, {
    unit: (async (kind, inputs, build) =>
      held.unit(kind, inputs, async () => {
        built[kind] = (built[kind] ?? 0) + 1;
        return build();
      })) satisfies UnitCache['unit'],
  });
  return async (
    elements: readonly Element[],
    on: Element = board,
  ): Promise<{ surfaces: BoardSurface[]; built: Record<string, number> }> => {
    for (const kind of Object.keys(built)) {
      // oxlint-disable-next-line typescript/no-dynamic-delete -- The counts of the build before.
      delete built[kind];
    }
    const surfaces = await boardSurfacesOf([on, ...elements], on, { units });
    return { surfaces, built: { ...built } };
  };
};

type Triangle = ReadonlyArray<readonly [number, number, number]>;

const maskSurfaces: ReadonlySet<BoardSurface['surface']> = new Set(['mask', 'maskOverCopper', 'maskOverHole']);

/** The triangles of one side's mask, in the scene's Y-up millimetres. */
const maskTriangles = (surfaces: readonly BoardSurface[], side: 'top' | 'bottom'): Triangle[] =>
  surfaces
    .filter((surface) => surface.side === side && maskSurfaces.has(surface.surface))
    .flatMap(({ positions, indices }) => {
      const vertexAt = (index: number) => {
        const at = indices[index]! * 3;
        return [positions[at]!, positions[at + 1]!, positions[at + 2]!] as const;
      };
      return Array.from({ length: indices.length / 3 }, (_, triangle) =>
        [0, 1, 2].map((corner) => vertexAt(triangle * 3 + corner)),
      );
    });

/** The mask's height at a point of the board, where it is highest. */
const heightAt = (triangles: readonly Triangle[], [x, y]: readonly [number, number]): number => {
  let highest = Number.NEGATIVE_INFINITY;
  for (const [a, b, c] of triangles) {
    const [ax, ay, bx, by, cx, cy] = [-a![0], a![2], -b![0], b![2], -c![0], c![2]];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
    const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
    if (area !== 0 && u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) {
      highest = Math.max(highest, a![1] + u * (b![1] - a![1]) + v * (c![1] - a![1]));
    }
  }
  return highest;
};

describe('building a board piece by piece', () => {
  const parts = [pad(-6, 0), pad(-4, 0), pad(4, 2), via(0, 3), via(0, -3), trace([-4, 0], [-1, 0], [0, 3]), pad(-1, 0)];
  const wide = (parts[5]!['route'] as Element[]).map((point) => ({ ...point, width: 0.3 }));
  const thinTrace: Element = {
    type: 'pcb_trace',
    route: [6, 8].map((x) => ({ route_type: 'wire', layer: 'top', width: 0.04, x, y: -5 })),
  };
  const silk = [line([-7, 1], [-3, 1]), line([3, -4], [5, -4])];

  it('should build equal features once, wherever they lie', async () => {
    const build = builder();
    const { built } = await build([pad(-6, 0), pad(-4, 0), pad(4, 2.5), via(4, -3), via(6, -3)]);
    // One pad, one via's top and one via's bottom; one barrel; a field for each side.
    expect(built).toEqual({ laminate: 1, bore: 1, cluster: 3, field: 2 });
  });

  it('should build only the pieces an edit touches, and nothing for an edit undone', async () => {
    const build = builder();
    const ledger = async (result: ReturnType<typeof build>) => {
      const { built } = await result;
      return built;
    };
    const elements = [...parts, ...silk];
    const first = await build(elements);
    expect(await ledger(build(elements))).toEqual({});

    const moved = elements.with(2, pad(5, 2));
    expect(await ledger(build(moved))).toEqual({ field: 1 });
    expect(await ledger(build(elements.with(2, pad(4, 2, { width: 0.9 }))))).toEqual({ cluster: 1, field: 1 });
    // The trace's cluster; the bottom has nothing of it.
    expect(await ledger(build(elements.with(5, trace([-4, 0], [-1, 1], [0, 3]))))).toEqual({ cluster: 1, field: 1 });
    // A via is drilled through everything, and shapes nothing but its own surroundings.
    expect(await ledger(build([...elements, via(6, -2)]))).toEqual({ laminate: 1, bore: 1, cluster: 2, field: 2 });
    expect(await ledger(build(elements.with(8, line([3, -4], [6, -4]))))).toEqual({ silkscreen: 1 });

    const undone = await build(elements);
    expect(undone.built).toEqual({});
    expect(undone.surfaces).toEqual(first.surfaces);
  });

  // Each changes one thing the pieces around it are built from, and leaves the rest of their outlines as they were.
  it.each([
    { name: 'a trace bent', edit: { 5: trace([-4, 0], [-2, 1], [0, 3]) } },
    { name: 'a trace widened', edit: { 5: { ...parts[5]!, route: wide } } },
    { name: 'a pad covered with mask', edit: { 6: { ...pad(-1, 0), is_covered_with_solder_mask: true } } },
    { name: 'a pad’s opening widened', edit: { 6: { ...pad(-1, 0), soldermask_margin: 0.1 } } },
    { name: 'a via exposed on one side', edit: { 3: { ...via(0, 3), tented_on_top: false } } },
    { name: 'a via drilled wider', edit: { 3: { ...via(0, 3), hole_diameter: 0.4 } } },
    { name: 'a narrower trace elsewhere', edit: { 7: thinTrace } },
    {
      name: 'a mask opening of its own',
      edit: { 7: { type: 'pcb_soldermask_opening', shape: 'rect', layer: 'top', x: -8, y: -5, width: 1, height: 1 } },
    },
    { name: 'copper under the ink', edit: { 7: trace([-5, 0.5], [-5, 2]) } },
  ])('should give what building from nothing gives after $name', async ({ edit }) => {
    const build = builder();
    const elements = [...parts, line([-9, -5], [-8, -5]), ...silk];
    await build(elements);
    const edited = elements.map((element, index) => (Reflect.get(edit, index) as Element | undefined) ?? element);
    const [incremental, whole] = [await build(edited), await builder()(edited)];
    expect(incremental.surfaces).toEqual(whole.surfaces);
  });

  it('should tell the openings of a side apart by width, and leave a clearance’s geometry as it was', async () => {
    const build = builder();
    const opening = (width: number): Element => ({
      type: 'pcb_soldermask_opening',
      shape: 'rect',
      layer: 'top',
      x: 6,
      y: -4,
      width,
      height: 2,
    });
    const faces = ({ surfaces }: { surfaces: readonly BoardSurface[] }) =>
      surfaces
        .filter(({ surface }) => surface === 'laminateFace')
        .map(({ side, opening: seen }) => [side, seen?.order, seen?.width]);
    const plain = await build([pad(-6, 0)]);
    // Both sides joined, for one colour, and apart, for two.
    expect(faces(plain)).toEqual([
      [undefined, 0, 0.05],
      ['top', 0, 0.05],
      ['bottom', 0, 0.05],
    ]);

    const opened = await build([pad(-6, 0), opening(0.5), { ...opening(4), y: 4 }]);
    expect(opened.built).toEqual({ cluster: 2, field: 1, 'laminate-face': 1 });
    expect(faces(opened)).toEqual([
      ['top', 1, 0.4],
      ['top', 2, 1.33],
      ['top', 0, 0.05],
      ['bottom', 0, 0.05],
    ]);

    // Another clearance’s width is another colour and the same triangles.
    const wider = await build([pad(-6, 0), { ...pad(-4, 0), soldermask_margin: 0.07 }]);
    const [before, after] = [plain, wider].map(({ surfaces }) =>
      surfaces.find(({ surface, side }) => surface === 'laminateFace' && side === 'top'),
    );
    expect(after!.opening!.width).toBe(0.06);
    expect(after!.key).toBe(before!.key);
  });

  it('should follow the board’s edge and thickness', async () => {
    const build = builder();
    const elements = [...parts, pad(9.9, -2), via(9.8, 2), ...silk];
    await build(elements);
    for (const other of [
      { ...board, width: 20.3 },
      { ...board, thickness: 1 },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- One build after another, as edits come.
      const [incremental, whole] = [await build(elements, other), await builder()(elements, other)];
      expect(incremental.surfaces).toEqual(whole.surfaces);
    }
  });

  it.each([
    { gap: 0.121, name: 'beyond' },
    { gap: 0.119, name: 'within' },
  ])('should shape the mask between two pads $name each other’s reach as it does in one cluster', async ({ gap }) => {
    const pair = [pad(-0.3 - gap / 2, 0), pad(0.3 + gap / 2, 0)];
    const apart = await builder()([...pair, line([-9, -5], [-8, -5])]);
    // The same two pads, joined far enough above to leave the gap between them as it is.
    const linked = await builder()([
      ...pair,
      trace([-0.3 - gap / 2, 0], [-0.3 - gap / 2, 3], [0.3 + gap / 2, 3], [0.3 + gap / 2, 0]),
    ]);
    const [own, joined] = [apart, linked].map(({ surfaces }) => maskTriangles(surfaces, 'top'));
    // Across the gap and past the pads' corners.
    for (let step = 0; step <= 40; step++) {
      const x = -gap / 2 - 0.05 + ((gap + 0.1) * step) / 40;
      for (const y of [-0.45, -0.2, 0.013]) {
        expect(heightAt(own!, [x, y])).toBeCloseTo(heightAt(joined!, [x, y]), 6);
      }
    }
  });

  it('should close the level mask to every cluster exactly, with no crack and no vertex on another’s edge', async () => {
    // Clusters inside the board, one across its edge and one around a drill near another.
    const { surfaces } = await builder()([...parts, pad(9.9, -2), via(1, 3.1), pad(-9, 5.95, { width: 3 }), ...silk]);
    for (const side of ['top', 'bottom'] as const) {
      const triangles = maskTriangles(surfaces, side);
      const edges = new Map<string, number>();
      for (const triangle of triangles) {
        for (const [index, from] of triangle.entries()) {
          const to = triangle[(index + 1) % 3]!;
          const [key, reversed] = [`${from.join(',')} ${to.join(',')}`, `${to.join(',')} ${from.join(',')}`];
          const other = edges.get(reversed);
          if (other === undefined) {
            edges.set(key, (edges.get(key) ?? 0) + 1);
          } else if (other === 1) {
            edges.delete(reversed);
          } else {
            edges.set(reversed, other - 1);
          }
        }
      }
      // The level mask stands 22 µm above the core face, on both sides of every rim.
      const open = [...edges.keys()].filter((edge) =>
        edge.split(' ').every((point) => Math.abs(Math.abs(Number(point.split(',')[1])) - 0.822) < 1e-6),
      );
      expect(open).toEqual([]);
    }
  });
});
