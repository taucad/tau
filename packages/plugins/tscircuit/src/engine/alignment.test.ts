/* eslint-disable @typescript-eslint/naming-convention -- circuit JSON field names are snake_case. */
import { NodeIO } from '@gltf-transform/core';
import { describe, expect, it } from 'vitest';

import {
  alignmentTolerance,
  distanceOutside,
  drillOf,
  measureAlignment,
  padOf,
  partCopper,
} from '#engine/alignment.js';
import type { BoardMesh, Mount, PartCopper } from '#engine/alignment.js';
import { packEntryAlignment, packEntryFailure } from '#kicad-pack-check.js';
import { loadKicadPack, loadPackFootprint, loadPackModel } from '#kicad-pack.js';

/** A 1.6 mm board's top surface. */
const top: Mount = { surface: 0.8, inward: -1, thickness: 1.6 };
const bottom: Mount = { surface: -0.8, inward: 1, thickness: 1.6 };

/** A closed box from `min` to `max` as twelve triangles. */
const box = (min: readonly number[], max: readonly number[]): BoardMesh => {
  const positions = Array.from({ length: 8 }, (_, index) =>
    [0, 1, 2].map((axis) => (Math.floor(index / 2 ** axis) % 2 === 1 ? max[axis]! : min[axis]!)),
  ).flat();
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return { positions, triangles: quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]) };
};

const merge = (...meshes: BoardMesh[]): BoardMesh => {
  const positions: number[] = [];
  const triangles: number[] = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    // The meshes here are built from plain arrays.
    positions.push(...(mesh.positions as readonly number[]));
    triangles.push(...(mesh.triangles as readonly number[]).map((index) => index + base));
  }
  return { positions, triangles };
};

/** Two 0.6 mm square leads from a body above the board through the board and 3 mm below it, at `x` and `x + 2.54`. */
const twoLeads = (x: number): BoardMesh =>
  merge(
    box([x - 1, -1, 2], [x + 3.54, 1, 5]),
    box([x - 0.3, -0.3, -3], [x + 0.3, 0.3, 2]),
    box([x + 2.24, -0.3, -3], [x + 2.84, 0.3, 2]),
  );

const twoHoles: PartCopper = {
  drills: [
    { shape: 'circle', x: 0, y: 0, radius: 0.5 },
    { shape: 'circle', x: 2.54, y: 0, radius: 0.5 },
  ],
  pads: [
    { shape: 'circle', x: 0, y: 0, radius: 0.85 },
    { shape: 'circle', x: 2.54, y: 0, radius: 0.85 },
  ],
};

const twoPads: PartCopper = {
  drills: [],
  pads: [
    { shape: 'rect', x: -1, y: 0, width: 0.8, height: 1.2, rotation: 0 },
    { shape: 'rect', x: 1, y: 0, width: 0.8, height: 1.2, rotation: 0 },
  ],
};

describe('distanceOutside', () => {
  it('should measure circles, turned rects, pills and polygons, zero inside', () => {
    expect(distanceOutside({ shape: 'circle', x: 1, y: 1, radius: 0.5 }, 1, 2)).toBeCloseTo(0.5);
    expect(distanceOutside({ shape: 'circle', x: 1, y: 1, radius: 0.5 }, 1.2, 1)).toBe(0);
    const turned = { shape: 'rect', x: 0, y: 0, width: 4, height: 1, rotation: 90 } as const;
    expect(distanceOutside(turned, 0, 1.9)).toBe(0);
    expect(distanceOutside(turned, 1.9, 0)).toBeCloseTo(1.4);
    const pill = { shape: 'pill', x: 0, y: 0, width: 3, height: 1, rotation: 0 } as const;
    expect(distanceOutside(pill, 1.4, 0)).toBe(0);
    expect(distanceOutside(pill, 2, 0)).toBeCloseTo(0.5);
    expect(distanceOutside(pill, 1, 1)).toBeCloseTo(0.5);
    const tab = {
      shape: 'polygon',
      points: [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 4, y: 1 },
        { x: 1, y: 1 },
        { x: 1, y: 3 },
        { x: 0, y: 3 },
      ],
    } as const;
    expect(distanceOutside(tab, 0.5, 2.5)).toBe(0);
    expect(distanceOutside(tab, 2, 2)).toBeCloseTo(1);
  });
});

describe('copper', () => {
  it('should read drills and pads of every plated-hole form, offsets and turns included', () => {
    expect(
      drillOf({
        type: 'pcb_plated_hole',
        shape: 'circular_hole_with_rect_pad',
        x: 1,
        y: 2,
        hole_diameter: 1,
        hole_offset_x: 0.5,
        rect_pad_width: 2,
        rect_pad_height: 2,
      }),
    ).toEqual({ shape: 'circle', x: 1.5, y: 2, radius: 0.5 });
    expect(drillOf({ type: 'pcb_plated_hole', shape: 'pill', x: 0, y: 0, hole_width: 2, hole_height: 1 })).toEqual({
      shape: 'pill',
      x: 0,
      y: 0,
      width: 2,
      height: 1,
      rotation: 0,
    });
    expect(drillOf({ type: 'pcb_hole', hole_shape: 'circle', x: 3, y: 4, hole_diameter: 0.9 })).toEqual({
      shape: 'circle',
      x: 3,
      y: 4,
      radius: 0.45,
    });
    expect(
      padOf({ type: 'pcb_plated_hole', shape: 'pill', x: 0, y: 0, outer_width: 2, outer_height: 2, ccw_rotation: 90 }),
    ).toEqual({ shape: 'circle', x: 0, y: 0, radius: 1 });
    expect(
      padOf({ type: 'pcb_smtpad', shape: 'rotated_rect', x: 0, y: 0, width: 2, height: 1, ccw_rotation: 45 }),
    ).toEqual({ shape: 'rect', x: 0, y: 0, width: 2, height: 1, rotation: 45 });
  });

  it('should not judge a part with copper of a shape it cannot read', () => {
    const circuit = [
      { type: 'pcb_smtpad', pcb_component_id: 'pcb_1', shape: 'rect', x: 0, y: 0, width: 1, height: 1 },
      { type: 'pcb_smtpad', pcb_component_id: 'pcb_2', shape: 'blob', x: 0, y: 0 },
    ];

    expect(partCopper(circuit.slice(0, 1))?.pads).toHaveLength(1);
    expect(partCopper(circuit)).toBeUndefined();
  });
});

describe('measureAlignment', () => {
  it('should pass leads through their holes and refuse leads beside them by their distance outside', () => {
    expect(measureAlignment(twoLeads(0), twoHoles, top)).toEqual({ rule: 'tht', residual: 0, aligned: true });
    // Half a pitch off: the first lead's far corner (-1.57, 0.3) stands hypot(1.57, 0.3) - 0.5 mm outside its drill.
    expect(measureAlignment(twoLeads(-1.27), twoHoles, top)).toEqual({ rule: 'tht', residual: 1.1, aligned: false });
  });

  it('should judge a straight lead by where it crosses the board, not by its ends, and ignore splayed legs', () => {
    // A lead with no vertex inside the board, whose tip splays 1 mm outward below it.
    const splayed: BoardMesh = merge(box([-0.3, -0.3, -0.9], [0.3, 0.3, 3]), box([0.4, -0.3, -3], [1.6, 0.3, -1.2]));

    expect(measureAlignment(splayed, twoHoles, top)).toEqual({ rule: 'tht', residual: 0, aligned: true });
    expect(measureAlignment(box([3.5, -0.3, -0.9], [4.1, 0.3, 3]), twoHoles, top)).toMatchObject({
      rule: 'tht',
      aligned: false,
    });
  });

  it('should judge a lead by every edge that crosses the board, whichever way its vertices are numbered', () => {
    // A wall no other triangle shares an edge with: it crosses the board at x = 0.45 and, back up, at x = 0.9.
    const positions = [0.9, 0, 3, 0, 0, -3, 0.9, 0, -3];
    for (const triangles of [
      [0, 1, 2],
      [2, 1, 0],
    ]) {
      expect(measureAlignment({ positions, triangles }, twoHoles, top)).toMatchObject({ rule: 'tht', residual: 0.4 });
    }
  });

  it('should refuse a model that sinks into a board without holes', () => {
    expect(measureAlignment(box([-1.5, -1, 0.3], [1.5, 1, 1.5]), twoPads, top)).toEqual({
      rule: 'tht',
      residual: 0.5,
      aligned: false,
    });
  });

  it('should land contacts on every pad, through faces that span them, and refuse a model off its pads', () => {
    expect(measureAlignment(box([-1.6, -0.7, 0.8], [1.6, 0.7, 1.7]), twoPads, top)).toEqual({
      rule: 'smd',
      residual: 0,
      aligned: true,
    });
    const shifted = measureAlignment(box([0, -0.7, 0.8], [3.2, 0.7, 1.7]), twoPads, top);
    expect(shifted).toEqual({ rule: 'smd', residual: 0.6, aligned: false });
    expect(0.6).toBeGreaterThan(alignmentTolerance.smd);
  });

  it('should read a bottom-layer part from the bottom surface down', () => {
    expect(measureAlignment(box([-1.6, -0.7, -1.7], [1.6, 0.7, -0.8]), twoPads, bottom)).toMatchObject({
      rule: 'smd',
      aligned: true,
    });
    expect(
      measureAlignment(
        merge(
          box([-1, -1, -5], [3.54, 1, -2]),
          box([-0.3, -0.3, -2], [0.3, 0.3, 3]),
          box([2.24, -0.3, -2], [2.84, 0.3, 3]),
        ),
        twoHoles,
        bottom,
      ),
    ).toEqual({ rule: 'tht', residual: 0, aligned: true });
  });

  it('should not judge a part with no copper or no vertices', () => {
    expect(measureAlignment(box([0, 0, 0.8], [1, 1, 1]), { drills: [], pads: [] }, top)).toEqual({
      rule: 'unjudged',
      reason: 'no-copper',
    });
    expect(measureAlignment({ positions: [], triangles: [] }, twoPads, top)).toEqual({
      rule: 'unjudged',
      reason: 'no-vertices',
    });
  });
});

describe('the KiCad pack', () => {
  const noFetch: typeof globalThis.fetch = async () => {
    throw new Error('pack assets load from disk in Node');
  };

  // The pack build's check (A4), over every shipped entry: each model, in KiCad's frame (Z-up millimetres, the
  // footprint origin at the origin), sits on its own footprint's copper. So a `kicad:` part placed in its footprint's
  // frame is never refused (A3 has no false positive), and a fitted part can only be misplaced by its placement.
  it('should hold models that sit on their own footprint in its frame', { timeout: 120_000 }, async () => {
    const pack = await loadKicadPack();
    const io = new NodeIO();
    const failures: string[] = [];
    for (const entry of pack.entries) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one model at a time keeps the heap small.
      const [footprint, glb] = await Promise.all([loadPackFootprint(entry, noFetch), loadPackModel(entry, noFetch)]);
      // oxlint-disable-next-line eslint/no-await-in-loop -- as above.
      const failure = packEntryFailure(entry.name, footprint as unknown[], await io.readBinary(glb));
      if (failure) {
        failures.push(failure);
      }
    }

    expect(failures).toEqual([]);
  });

  it('should fail an entry whose model is off its footprint or whose copper it cannot read', async () => {
    const pack = await loadKicadPack();
    const entry = pack.entry('Package_TO_SOT_THT/TO-92_Inline')!;
    const [footprint, glb] = await Promise.all([loadPackFootprint(entry, noFetch), loadPackModel(entry, noFetch)]);
    const document = await new NodeIO().readBinary(glb);
    expect(packEntryAlignment(footprint as unknown[], document)).toMatchObject({ rule: 'tht', aligned: true });
    // The same model, 1.27 mm along its pin row: a lead lands between two holes.
    for (const node of document.getRoot().listNodes()) {
      const [x, y, z] = node.getTranslation();
      node.setTranslation([x + 1.27, y, z]);
    }
    expect(packEntryFailure(entry.name, footprint as unknown[], document)).toMatch(
      /^Package_TO_SOT_THT\/TO-92_Inline: tht residual /u,
    );
    expect(packEntryFailure(entry.name, [], document)).toBe('Package_TO_SOT_THT/TO-92_Inline: not judged (no-copper)');
  });
});
