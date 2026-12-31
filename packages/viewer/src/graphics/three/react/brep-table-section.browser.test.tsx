import '#test/browser.css';
/*
 * A section of the table view (BRep WGSL blueprint, W42) in the production viewer: its caps against the mesh view's and
 * the CPU reference's, its picks past the cut (A6), and no compile as it moves (A3).
 */
import { cleanup } from '@testing-library/react';
import { Raycaster, Vector3 } from 'three';
import type { PerspectiveCamera, Ray } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { intersectRay } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { boxesModel } from '#graphics/three/materials/brep-table.test-utils.js';
import type { ModelBox } from '#graphics/three/materials/brep-table.test-utils.js';
import type * as stencilCapsModule from '#graphics/three/utils/section-stencil-caps.js';
import { setRaycasterFromCamera } from '#graphics/three/utils/raycaster-from-camera.js';
import { resolveSectionPieces } from '#graphics/section-cuts.js';
import type { SectionCutValues, SectionPiece } from '#graphics/section-cuts.js';
import { preview } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import {
  canvasSize,
  setCanvasSize,
  sourceFile,
  unitId,
  isEvidenceKept,
  coreFixtures,
  readFixture,
  benchModel,
  tableOf,
  requireState,
  deviceOf,
  drawFrame,
  mountViewer,
  capture,
  saveCapture,
  pointerAt,
  pickRootOf,
  linePixels,
  countDevice,
  comparePicks,
  cameras,
  hollowBoxStep,
  boxes,
  keepEvidence,
} from '#graphics/three/react/brep-table-view.test-utils.jsx';
import type { Build, ViewKind, Triple, Look, Viewer } from '#graphics/three/react/brep-table-view.test-utils.jsx';

vi.mock('#graphics/three/renderer.js', async (importOriginal) => {
  const { readableRenderer } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return readableRenderer(await importOriginal());
});
vi.mock('#graphics/three/three-context.jsx', async (importOriginal) => {
  const { probedThreeContext } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return probedThreeContext(await importOriginal());
});
vi.mock('#graphics/three/react/brep-table-mesh.jsx', async (importOriginal) => {
  const { previewedTableMesh } = await import('#graphics/three/react/brep-table-view-mocks.test-utils.jsx');
  return previewedTableMesh(await importOriginal());
});

// The caps the viewer draws, in a flat colour of a part's own when a test measures which pixels are capped.
const capView = { isFlat: false, isHidden: false };
const capPalette = [0xff_00_ff, 0x00_ff_00, 0x00_ff_ff, 0xff_ff_00, 0x00_00_ff, 0xff_00_00] as const;
vi.mock('#graphics/three/utils/section-stencil-caps.js', async (importOriginal) => {
  const actual = await importOriginal<typeof stencilCapsModule>();
  return {
    ...actual,
    createSectionStencilCaps: (...parameters: Parameters<typeof actual.createSectionStencilCaps>) => {
      const caps = actual.createSectionStencilCaps(...parameters);
      return {
        ...caps,
        render(renderer, frame) {
          return caps.render(
            renderer,
            capView.isFlat || capView.isHidden
              ? {
                  ...frame,
                  outlineWidthPixels: 0,
                  stripes: { ...frame.stripes, stripeWidth: 0 },
                  sources: capView.isHidden
                    ? []
                    : frame.sources.map((source, index) => ({
                        ...source,
                        tintHex: capPalette[index % capPalette.length]!,
                      })),
                }
              : frame,
          );
        },
      } satisfies ReturnType<typeof actual.createSectionStencilCaps>;
    },
  };
});

const evidence = keepEvidence('section-results');

/**
 * The bench writer said nothing of closed parts, and every part of these builds is a closed solid: the table says so, in
 * the header and in the part's directory, as a producer's does.
 */
const closedBuild = async (model: string): Promise<Build> => {
  const { mesh, table } = await benchModel(model);
  const bytes = new Uint8Array(table);
  const text = new TextDecoder('latin1').decode(bytes);
  for (let at = text.indexOf('"closed":false'); at !== -1; at = text.indexOf('"closed":false', at + 1)) {
    bytes.set(new TextEncoder().encode('"closed": true'), at);
  }
  const { header, surfaceBlock } = tableOf(new Uint8Array(table));
  const words = new Uint32Array(bytes.buffer, surfaceBlock.byteOffset, 16 + 16 * header.parts.length);
  for (const part of header.parts.keys()) {
    words[16 + 16 * part + 11] = 1;
  }
  return { mesh, table: bytes };
};

/** Which pixels wear a cap, by the colour each part's caps are drawn flat in: 0 for none. */
const capOf = (pixels: Uint8ClampedArray): Uint8Array<ArrayBuffer> => {
  // oxlint-disable no-bitwise -- A colour's channels.
  const caps = new Uint8Array(canvasSize.width * canvasSize.height);
  for (let pixel = 0; pixel < caps.length; pixel++) {
    const [r, g, b] = pixels.subarray(pixel * 4, pixel * 4 + 3);
    // An overlay's line may lie over a cap, faintly.
    caps[pixel] =
      capPalette.findIndex((colour) =>
        [colour >> 16, (colour >> 8) & 255, colour & 255].every(
          (value, at) => Math.abs(value - [r!, g!, b!][at]!) <= 40,
        ),
      ) + 1;
  }
  // oxlint-enable no-bitwise
  return caps;
};
const capped = (caps: Uint8Array<ArrayBuffer>): number => caps.reduce((sum, cap) => sum + (cap > 0 ? 1 : 0), 0);

/** How two caps differ: a hole is a pixel the table leaves open whose 8 neighbours the mesh caps, a stray the reverse. */
const compareCaps = (mesh: Uint8Array<ArrayBuffer>, table: Uint8Array<ArrayBuffer>) => {
  const around = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => dy * canvasSize.width + dx));
  let [differing, holes, strays] = [0, 0, 0];
  for (let pixel = 0; pixel < mesh.length; pixel++) {
    if (mesh[pixel] === table[pixel]) {
      continue;
    }
    differing += 1;
    holes += table[pixel] === 0 && around.every((step) => mesh[pixel + step]! > 0) ? 1 : 0;
    strays += around.every((step) => mesh[pixel + step] === 0) ? 1 : 0;
  }
  return { mesh: capped(mesh), table: capped(table), differing, share: differing / capped(mesh), holes, strays };
};

/** Draws until the cut on screen is committed and capped (a mesh's caps wait for its census), and reads the caps. */
const drawCaps = async (name?: string): Promise<Uint8Array<ArrayBuffer>> => {
  await vi.waitFor(
    async () => {
      await drawFrame();
      let completeness: Readonly<{ pendingSourceCount: number; admittedSourceCount: number }> | undefined;
      requireState().scene.traverse(({ userData }) => {
        completeness = (userData['sectionCapCompleteness'] as typeof completeness) ?? completeness;
      });
      expect(completeness?.admittedSourceCount).toBeGreaterThan(0);
      expect(completeness?.pendingSourceCount).toBe(0);
    },
    { timeout: 600_000, interval: 1 },
  );
  // The committed cut is drawn, and in the frame after it nothing has moved.
  if (isEvidenceKept && name !== undefined) {
    await saveCapture(`section-${name}`, await capture());
  }
  capView.isFlat = true;
  const flat = await capture();
  capView.isFlat = false;
  if (isEvidenceKept && name !== undefined) {
    await saveCapture(`section-${name}-flat`, flat);
  }
  return capOf(flat);
};

/** A table an instance, with the others hidden: where two parts touch, the reference answers one of the two hits. */
const instancesOf = (table: FaceTable): FaceTable[] => {
  const flags = table.words(-1, 'instances');
  const stride = flags.length / table.header.instances.length;
  return [...table.header.instances.keys()]
    .filter((instance) => flags[instance * stride + 1] === 0)
    .map((shown) => {
      const alone = flags.map((word, at) => (at % stride === 1 && at !== shown * stride + 1 ? 1 : word));
      return {
        ...table,
        words: (part, section) => (part === -1 && section === 'instances' ? alone : table.words(part, section)),
      };
    });
};

/** Whether the solid of a table's one instance holds a point, by the CPU reference's crossings of a ray from it. */
const isInstanceAt = (table: FaceTable, at: Vector3): boolean => {
  const along = new Vector3(0.531, 0.6173, 0.5805).normalize();
  const from = at.clone();
  let isInside = false;
  for (;;) {
    const hit = intersectRay(table, from.toArray(), along.toArray());
    if (hit === undefined) {
      return isInside;
    }
    isInside = !isInside;
    from.addScaledVector(along, hit.t + 1e-6);
  }
};

/** Where a ray is in what the pieces remove, in its order and without overlaps. */
const removedAlong = ({ origin, direction }: Ray, pieces: readonly SectionPiece[]): Array<[number, number]> => {
  const spans = pieces.flatMap(({ halfSpaces }): Array<[number, number]> => {
    let [from, to] = [0, Infinity];
    for (const { normal, constant } of halfSpaces) {
      const [past, rate] = [
        new Vector3(...normal).dot(origin) - constant * 1000,
        new Vector3(...normal).dot(direction),
      ];
      // Past the plane from there on, or up to there.
      [from, to] = rate > 0 ? [Math.max(from, -past / rate), to] : [from, Math.min(to, -past / rate)];
    }
    return from < to ? [[from, to]] : [];
  });
  const merged: Array<[number, number]> = [];
  for (const [from, to] of spans.sort(([a], [b]) => a - b)) {
    const last = merged.at(-1);
    if (last !== undefined && from <= last[1]) {
      last[1] = Math.max(last[1], to);
    } else {
      merged.push([from, to]);
    }
  }
  return merged;
};

/** Whether a ray shows a cap: it leaves what the section removes into the solid, with no surface kept in front. */
const isCapAlong = (
  { table, instances }: Readonly<{ table: FaceTable; instances: readonly FaceTable[] }>,
  ray: Ray,
  pieces: readonly SectionPiece[],
): boolean => {
  let from = 0;
  for (const [start, end] of removedAlong(ray, pieces)) {
    const hit = intersectRay(table, ray.at(from, new Vector3()).toArray(), ray.direction.toArray());
    if (end === Infinity || (hit !== undefined && from + hit.t < start)) {
      return false;
    }
    if (instances.some((instance) => isInstanceAt(instance, ray.at(end, new Vector3())))) {
      return true;
    }
    from = end;
  }
  return false;
};

/** Of the pixels whose caps differ, how many each view has wrong by the CPU reference on the pixel's ray. */
const judge = (
  { mesh, table }: Readonly<Record<ViewKind, Uint8Array<ArrayBuffer>>>,
  shown: FaceTable,
  pieces: readonly SectionPiece[],
): Readonly<{ meshWrong: number; tableWrong: number; at: readonly string[] }> => {
  const toTable = pickRootOf('table').matrixWorld.clone().invert();
  const raycaster = new Raycaster();
  const reference = { table: shown, instances: instancesOf(shown) };
  let meshWrong = 0;
  const at: string[] = [];
  for (const [pixel, cap] of mesh.entries()) {
    if (cap !== table[pixel]) {
      const [x, y] = [pixel % canvasSize.width, Math.floor(pixel / canvasSize.width)];
      setRaycasterFromCamera(raycaster, pointerAt(x + 0.5, y + 0.5), requireState().camera);
      const isCap = isCapAlong(reference, raycaster.ray.clone().applyMatrix4(toTable), pieces);
      meshWrong += cap > 0 === isCap ? 0 : 1;
      if (table[pixel]! > 0 !== isCap) {
        at.push(`${x},${y}:${cap}/${table[pixel]}`);
      }
    }
  }
  return { meshWrong, tableWrong: at.length, at: at.slice(0, 20) };
};

/** How many pixels of a table's caps the CPU reference has otherwise, of every pixel of the canvas. */
const judgeAll = (caps: Uint8Array<ArrayBuffer>, shown: FaceTable, pieces: readonly SectionPiece[]) => {
  // Against caps nobody drew, so that every pixel differs.
  const { tableWrong, at } = judge({ mesh: new Uint8Array(caps.length).fill(255), table: caps }, shown, pieces);
  return { table: capped(caps), tableWrong, at };
};

const plane = (axes: 'xy' | 'xz' | 'yz', millimetres: number, isFlipped = false): SectionCutValues => ({
  kind: 'plane',
  plane: axes,
  offset: millimetres / 1000,
  isFlipped,
});
const cutaway = (start: number, sweep: number, origin: Triple = [0, 0, 0]): SectionCutValues => ({
  kind: 'revolution',
  axis: 'z',
  origin: origin.map((millimetres) => millimetres / 1000) as Triple,
  start,
  sweep,
});
const piecesOf = (cuts: readonly SectionCutValues[]): SectionPiece[] =>
  resolveSectionPieces(cuts.map((cut, index) => ({ ...cut, id: String(index) })));
const cutBy = (viewer: Viewer, cuts: readonly SectionCutValues[]): void => {
  viewer.actor.send({ type: 'adoptSectionView', section: { active: cuts.length > 0, cuts: [...cuts] } });
};

type SectionCase = Look & Readonly<{ name: string; model: string; cuts: readonly SectionCutValues[]; wall?: 'thin' }>;
/** Thin: the thinnest wall cut is under 8 pixels, where the two views' edges are most of what differs. */
const sectionCases: readonly SectionCase[] = [
  { name: 'box', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 40, wall: 'thin' },
  { name: 'box near', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 10, zoom: 5, target: [0, 18, 6] },
  // The eye is among the walls.
  { name: 'box from within', model: 'gridfinity-box', cuts: [plane('yz', 0)], fov: 40, zoom: 5, target: [0, 18, 6] },
  { name: 'arm x', model: 'six-axis-arm', cuts: [plane('yz', 150.5)], fov: 40 },
  { name: 'arm z', model: 'six-axis-arm', cuts: [plane('xy', 310)], fov: 40 },
  { name: 'arm quadrant', model: 'six-axis-arm', cuts: [cutaway(-90, 90)], fov: 40 },
  { name: 'arm orthographic', model: 'six-axis-arm', cuts: [plane('xz', 8, true)], fov: 0 },
  { name: 'glass', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 40, wall: 'thin' },
  { name: 'glass near', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 10, zoom: 4, target: [0, 25, 10] },
  { name: 'gear', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 40, wall: 'thin' },
  { name: 'gear near', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 10, zoom: 2.5, target: [15, -12, 0] },
  { name: 'gear orthographic', model: 'helical-gear', cuts: [plane('yz', 0.013)], fov: 0 },
  {
    name: 'gear, eight pieces',
    model: 'helical-gear',
    cuts: [
      cutaway(-145, 190),
      cutaway(-140, 185, [1, 1, 0]),
      cutaway(-150, 195, [-1, 0, 0]),
      cutaway(-147, 200, [0, -1, 0]),
    ],
    fov: 40,
  },
  // The eye is within the bounds of a part that is cut.
  { name: 'arm from within', model: 'six-axis-arm', cuts: [plane('yz', 0)], fov: 40, zoom: 8 },
  { name: 'arm low from within', model: 'six-axis-arm', cuts: [plane('yz', 0)], fov: 40, zoom: 5, target: [0, 0, 60] },
  {
    name: 'arm high from within',
    model: 'six-axis-arm',
    cuts: [plane('yz', 0)],
    fov: 40,
    zoom: 5,
    target: [0, 0, 300],
  },
  { name: 'gear from within', model: 'helical-gear', cuts: [plane('xy', 0.013)], fov: 40, zoom: 4 },
  { name: 'glass from within', model: 'drinking-glass', cuts: [plane('yz', 0)], fov: 40, zoom: 4, target: [0, 20, 10] },
];

describe('a section of the table view', () => {
  it.runIf(isEvidenceKept).each(['gridfinity-box', 'six-axis-arm', 'drinking-glass', 'helical-gear'])(
    'should cap %s as the mesh view does (A6)',
    async (model) => {
      const build = await closedBuild(model);
      const cases = sectionCases.filter((one) => one.model === model);
      // The size of S7's comparison, which the bound is from.
      setCanvasSize(1024, 768);
      const viewer = await mountViewer(build, cases[0]!);
      const meshCaps = new Map<string, Uint8Array<ArrayBuffer>>();
      const failed: string[] = [];
      for (const kind of ['mesh', 'table'] as const) {
        // oxlint-disable no-await-in-loop -- One view after the other.
        cutBy(viewer, []);
        // Without the edge lines, which cross the caps and tint them.
        await viewer.show({ kind, enableLines: false });
        for (const { name, cuts, wall = 'thick', ...look } of cases) {
          await viewer.look(look);
          cutBy(viewer, cuts);
          const caps = await drawCaps(`${name.replaceAll(/[ ,]+/g, '-')}-${kind}`);
          if (kind === 'mesh') {
            meshCaps.set(name, caps);
            continue;
          }
          const mesh = meshCaps.get(name)!;
          const result = {
            wall,
            ...compareCaps(mesh, caps),
            ...judge({ mesh, table: caps }, tableOf(build.table), piecesOf(cuts)),
          };
          evidence[`section caps ${name}`] = result;
          console.info(`W42-3 ${name} ${JSON.stringify(result)}`);
          // The reference says which view is wrong: the table's in at most one pixel of a thousand, at any wall. `share`
          // counts what the mesh's facets have wrong, too, so over a hundredth of it needs a cause and is no failure.
          if (result.mesh < 500 || result.holes > 0 || result.tableWrong / result.mesh > 0.001) {
            failed.push(name);
          }
        }
        // oxlint-enable no-await-in-loop
      }
      setCanvasSize(512, 384);
      viewer.stop();
      expect(failed).toEqual([]);
    },
    // The glass near takes the software adapter most of an hour.
    5_400_000,
  );

  it('should cut, cap and pick as the section moves, and compile nothing for it (A3, A6)', async () => {
    const build = await closedBuild('gridfinity-box');
    // Small, for the software adapter; the walls of the corner in the middle are over 8 pixels.
    setCanvasSize(128, 128);
    const near = { fov: 10, zoom: 10, target: [0, 18, 6] } satisfies Look;
    const cuts = [plane('yz', 0)];
    const viewer = await mountViewer(build, near);
    await viewer.show({ kind: 'mesh' });
    cutBy(viewer, cuts);
    const mesh = await drawCaps();
    cutBy(viewer, []);

    await viewer.show({ kind: 'table' });
    const errors: string[] = [];
    (deviceOf() as unknown as EventTarget).addEventListener('uncapturederror', (event) => {
      errors.push((event as unknown as Readonly<{ error: Error }>).error.message);
    });
    const uncut = await capture();
    cutBy(viewer, cuts);
    const table = await drawCaps();
    const caps = { ...compareCaps(mesh, table), ...judge({ mesh, table }, tableOf(build.table), piecesOf(cuts)) };
    const compiled = countDevice();
    const picks = await comparePicks(tableOf(build.table), undefined, piecesOf(cuts));
    // As the handle of a cut moves it, and is pointed at.
    const moved = [plane('yz', 5)];
    const [cut] = viewer.actor.getSnapshot().context.sectionCuts;
    viewer.actor.send({ type: 'hoverSectionCut', payload: cut!.id });
    await drawFrame();
    viewer.actor.send({ type: 'updateSectionCut', payload: { id: cut!.id, patch: { offset: 0.005 } } });
    const movedCaps = capped(await drawCaps());
    const movedPicks = await comparePicks(tableOf(build.table), undefined, piecesOf(moved));
    const compiledMoving = { ...compiled };
    cutBy(viewer, []);
    await drawFrame();
    const uncutAgain = await capture();
    const results = {
      caps,
      movedCaps,
      picked: [picks, movedPicks].map(({ interior, wrong }) => [interior, wrong.length]),
      compiled: compiledMoving,
    };
    evidence['section moves'] = results;
    console.info(`W42-3 moves ${JSON.stringify(results)}`);

    // Boxes in and through each other, some of them faded: each its own cap, and a mark where two overlap.
    const middle = { fov: 0 } satisfies Look;
    const through = [plane('xz', 20, true)];
    const model = boxesModel(boxes);
    await viewer.load(model, { kind: 'table' });
    await viewer.look(middle);
    cutBy(viewer, through);
    const faded = await drawCaps('boxes-table');
    await viewer.load(model, { kind: 'mesh' });
    await viewer.look(middle);
    cutBy(viewer, through);
    const boxCaps = compareCaps(await drawCaps('boxes-mesh'), faded);
    evidence['section boxes'] = boxCaps;
    console.info(`W42-3 boxes ${JSON.stringify(boxCaps)}`);
    viewer.stop();
    setCanvasSize(512, 384);

    expect(caps.mesh).toBeGreaterThan(500);
    // The mesh's edges are the rasteriser's, a sixteenth of a pixel coarse here: the reference says who is right.
    expect(caps.share).toBeLessThan(0.03);
    expect(caps.tableWrong / caps.mesh).toBeLessThan(0.005);
    expect(caps.holes).toBe(0);
    expect(movedCaps).toBeGreaterThan(100);
    for (const { interior, wrong } of [picks, movedPicks]) {
      expect(interior).toBeGreaterThan(50);
      expect(wrong).toEqual([]);
    }
    expect(compiledMoving).toEqual({ shaderModules: 0, pipelines: 0 });
    expect(uncutAgain).toEqual(uncut);
    expect(boxCaps.mesh).toBeGreaterThan(500);
    expect(boxCaps.share).toBeLessThan(0.02);
    expect(boxCaps.holes).toBe(0);
    // Two models one after the other in one renderer: no pass was dropped for a buffer of the one before.
    expect(errors).toEqual([]);
  }, 300_000);

  it('should cap every part when the eye is within the bounds of one, in what the section opened (A6)', async () => {
    setCanvasSize(256, 192);
    // A millimetre apart, so they share a round of the caps; the wedge's planes run on through both.
    const apart = [
      { name: 'over', min: [-100, 21, -30], max: [120, 100, 30], colour: [0.7, 0.4, 0.2], opacity: 1 },
      { name: 'under', min: [-60, -60, -30], max: [60, 20, 30], colour: [0.2, 0.4, 0.7], opacity: 1 },
    ] satisfies readonly ModelBox[];
    const corner = { fov: 70, target: [0, 30, 0], direction: [0.8, 0.55, 0.25], zoom: 2.4 } satisfies Look;
    const wedge = [cutaway(0, 90)];
    const model = boxesModel(apart);
    const viewer = await mountViewer(model, corner);
    const caps: Partial<Record<ViewKind, Uint8Array<ArrayBuffer>>> = {};
    for (const kind of ['mesh', 'table'] as const) {
      // oxlint-disable no-await-in-loop -- One view after the other.
      cutBy(viewer, []);
      await viewer.show({ kind, enableLines: false });
      await viewer.look(corner);
      cutBy(viewer, wedge);
      caps[kind] = await drawCaps(`wedge-from-within-${kind}`);
      // oxlint-enable no-await-in-loop
    }
    const [mesh, table] = [caps.mesh!, caps.table!];
    const boxCaps = { ...compareCaps(mesh, table), ...judge({ mesh, table }, tableOf(model.table), piecesOf(wedge)) };

    // The gear's flanks meet along many joints, which one ray in some hundreds slips through. Without its lines, which
    // cross the caps.
    const gear = await closedBuild('helical-gear');
    const across = [plane('xy', 0.013)];
    cutBy(viewer, []);
    await viewer.load(gear, { kind: 'table', enableLines: false });
    await viewer.look({ fov: 60, zoom: 5, target: [10, -8, 0] });
    cutBy(viewer, across);
    const gearCaps = judgeAll(await drawCaps('gear-from-within'), tableOf(gear.table), piecesOf(across));
    const results = { boxCaps, gearCaps };
    evidence['section from within'] = results;
    console.info(`W42-3 from within ${JSON.stringify(results)}`);
    viewer.stop();
    setCanvasSize(512, 384);

    expect(boxCaps.mesh).toBeGreaterThan(10_000);
    expect(boxCaps.holes).toBe(0);
    expect(boxCaps.tableWrong / boxCaps.mesh).toBeLessThan(0.001);
    expect(gearCaps.table).toBeGreaterThan(10_000);
    expect(gearCaps.tableWrong / gearCaps.table).toBeLessThan(0.0003);
  }, 300_000);

  it('should leave no hole where two rays of a pixel both slip through a joint (A6)', async () => {
    setCanvasSize(32, 24);
    const gear = await closedBuild('helical-gear');
    const { cuts, ...look } = sectionCases.find(({ name }) => name === 'gear from within')!;
    const viewer = await mountViewer(gear, look);
    await viewer.show({ kind: 'table', enableLines: false });
    await viewer.look(look);
    const results: Record<string, unknown> = {};
    const camera = requireState().camera as PerspectiveCamera;
    // The two holes that two rays left in the 1024 x 768 picture: each is drawn in a window of that picture, by its rays.
    for (const [x, y] of [
      [144, 378],
      [1007, 454],
    ] as const) {
      // oxlint-disable no-await-in-loop -- One window after the other.
      cutBy(viewer, []);
      camera.setViewOffset(
        1024,
        768,
        x - canvasSize.width / 2,
        y - canvasSize.height / 2,
        canvasSize.width,
        canvasSize.height,
      );
      await drawFrame();
      cutBy(viewer, cuts);
      const caps = await drawCaps();
      // oxlint-enable no-await-in-loop
      results[`${x}, ${y}`] = judgeAll(caps, tableOf(gear.table), piecesOf(cuts));
    }
    camera.clearViewOffset();
    viewer.stop();
    setCanvasSize(512, 384);
    evidence['section where two rays slip'] = results;
    console.info(`W42-3 slips ${JSON.stringify(results)}`);
    expect(Object.values(results)).toEqual([
      { table: 32 * 24, tableWrong: 0, at: [] },
      { table: 32 * 24, tableWrong: 0, at: [] },
    ]);
  }, 300_000);

  it('should compile nothing and name no part as the plane leaves the model and comes back', async () => {
    setCanvasSize(128, 128);
    const viewer = await mountViewer(await closedBuild('gridfinity-box'), { fov: 40 });
    await viewer.show({ kind: 'table' });
    cutBy(viewer, [plane('yz', 5)]);
    await drawCaps();
    const compiled = countDevice();
    const [cut] = viewer.actor.getSnapshot().context.sectionCuts;
    const move = async (offset: number): Promise<void> => {
      viewer.actor.send({ type: 'updateSectionCut', payload: { id: cut!.id, patch: { offset: offset / 1000 } } });
      await drawCaps();
    };
    await move(5000);
    await move(5);
    const compiledMoving = { ...compiled };

    cutBy(viewer, []);
    await viewer.load(await benchModel('gridfinity-box'), { kind: 'table' });
    const noticeAt = async (offset: number): Promise<string | undefined> => {
      cutBy(viewer, [plane('yz', offset)]);
      await drawCaps();
      return document.querySelector('[role="status"]')?.textContent ?? undefined;
    };
    const [through, past] = [await noticeAt(5), await noticeAt(5000)];
    console.info(`W42-3 leaves ${JSON.stringify({ compiledMoving, through, past })}`);
    viewer.stop();
    setCanvasSize(512, 384);

    expect(compiledMoving).toEqual({ shaderModules: 0, pipelines: 0 });
    expect(through).toContain('TABLE_PART_NOT_CLOSED');
    expect(past ?? '').not.toContain('TABLE_PART_NOT_CLOSED');
  }, 300_000);

  it('should give a plane that lies on a face to the solid it keeps, in both views', async () => {
    setCanvasSize(256, 192);
    const model = boxesModel([
      { name: 'low', min: [0, 0, 0], max: [60, 50, 20], colour: [0.7, 0.4, 0.2], opacity: 1 },
      { name: 'high', min: [0, 0, 20], max: [60, 50, 40], colour: [0.2, 0.4, 0.7], opacity: 1 },
    ]);
    const below = { fov: 40, direction: [0.5, -0.6, -0.6] } satisfies Look;
    const cases = [
      { name: 'between', cuts: [plane('xy', 20)], look: { fov: 40 } satisfies Look },
      { name: 'between, from below', cuts: [plane('xy', 20, true)], look: below },
      { name: 'on the top', cuts: [plane('xy', 40)], look: { fov: 40 } satisfies Look },
      { name: 'on a side', cuts: [plane('yz', 60)], look: { fov: 40 } satisfies Look },
    ];
    const viewer = await mountViewer(model, { fov: 40 });
    const caps = new Map<string, Uint8Array<ArrayBuffer>>();
    for (const kind of ['mesh', 'table'] as const) {
      // oxlint-disable no-await-in-loop -- One view after the other.
      cutBy(viewer, []);
      await viewer.show({ kind, enableLines: false });
      for (const { name, cuts, look } of cases) {
        await viewer.look(look);
        cutBy(viewer, cuts);
        caps.set(`${kind} ${name}`, await drawCaps(`${name.replaceAll(/[ ,]+/g, '-')}-${kind}`));
      }
      // oxlint-enable no-await-in-loop
    }
    viewer.stop();
    const results = Object.fromEntries(
      cases.map(({ name }) => {
        const [mesh, table] = [caps.get(`mesh ${name}`)!, caps.get(`table ${name}`)!];
        const parts = [...new Set([...mesh, ...table])].filter((part) => part > 0).sort((a, b) => a - b);
        return [name, { parts, ...compareCaps(mesh, table) }];
      }),
    );
    evidence['section on a face'] = results;
    console.info(`W42-3 on a face ${JSON.stringify(results)}`);
    setCanvasSize(512, 384);

    // A section keeps what is behind its plane: a solid that only touches the plane from the open side has no cap.
    expect(cases.map(({ name }) => results[name]!.parts)).toEqual([[1], [2], [2], [1, 2]]);
    for (const { name } of cases) {
      const { mesh, share, holes } = results[name]!;
      expect(mesh).toBeGreaterThan(1000);
      expect(share).toBeLessThan(0.01);
      expect(holes).toBe(0);
    }
  }, 300_000);

  it('should cap a small part of a large model as it does the part alone, on its faces and through it', async () => {
    setCanvasSize(128, 96);
    const look = { colour: [0.7, 0.4, 0.2], opacity: 1 } as const;
    /** A part of `size` at `at` along every axis, and how far the model it is in goes on the other side. */
    const parts = [
      { size: 4, at: 0, far: 1500 },
      { size: 5, at: 1003.7, far: 12_000 },
      ...(isEvidenceKept
        ? [
            { size: 12, at: 1003.7, far: 1500 },
            { size: 5, at: 1003.7, far: 1500 },
            { size: 40, at: 0, far: 1500 },
          ]
        : []),
    ];
    const results: Record<string, unknown> = {};
    const failed: string[] = [];
    let viewer: Viewer | undefined;
    for (const { size, at, far } of parts) {
      const [top, middle] = [at + size, at + size / 2];
      const part = { name: 'part', min: [at, at, at], max: [top, top, top], ...look } satisfies ModelBox;
      const thin = { ...part, max: [top, top, at + 0.1] } satisfies ModelBox;
      // Two that touch, each half as high.
      const lower = { ...part, max: [top, top, middle] } satisfies ModelBox;
      const upper = { ...part, name: 'upper', min: [at, at, middle] } satisfies ModelBox;
      const large = {
        name: 'large',
        min: [-far, -far, -far],
        max: [-far / 3, -far / 3, -far / 3],
        ...look,
      } satisfies ModelBox;
      const above: Triple = [0.55, -0.65, 0.5];
      const behind: Triple = [0.55, 0.65, 0.5];
      const sets = [
        {
          solids: [part],
          cuts: [
            { name: 'x face', cut: plane('yz', top), direction: above },
            { name: 'y face', cut: plane('xz', top), direction: behind },
            { name: 'z face', cut: plane('xy', top), direction: above },
            // Further from the face than a small part's bounds are grown, and nearer than a large model's cut reaches.
            { name: 'over the z face', cut: plane('xy', top + 0.01), direction: above },
            { name: 'under the z face', cut: plane('xy', top - 0.01), direction: above },
            { name: 'through', cut: plane('xy', middle), direction: above },
          ],
        },
        { solids: [thin], cuts: [{ name: 'a thin wall', cut: plane('xy', at + 0.05), direction: above }] },
        { solids: [lower, upper], cuts: [{ name: 'two that touch', cut: plane('xy', middle), direction: above }] },
      ];
      for (const kind of ['mesh', 'table'] as const) {
        for (const { solids, cuts } of sets) {
          const shown = [solids, [...solids, large]].map((all) => boxesModel(all));
          const caps = new Map<string, Array<Uint8Array<ArrayBuffer>>>();
          for (const model of shown) {
            const { bounds } = tableOf(model.table).header;
            const span = Math.hypot(...bounds.slice(3).map((value, axis) => value - bounds[axis]!));
            const near = { fov: 40, target: [middle, middle, middle], zoom: span / (size * 2.2) } satisfies Look;
            // oxlint-disable no-await-in-loop -- One model after the other.
            viewer ??= await mountViewer(model, near);
            cutBy(viewer, []);
            await viewer.load(model, { kind, enableLines: false });
            for (const { name, cut, direction } of cuts) {
              await viewer.look({ ...near, direction });
              cutBy(viewer, [cut]);
              const drawn = caps.get(name) ?? [];
              drawn.push(
                await drawCaps(`small-${size}-of-${far}-${name.replaceAll(' ', '-')}-${kind}-${drawn.length}`),
              );
              caps.set(name, drawn);
            }
            // oxlint-enable no-await-in-loop
          }
          for (const [name, [alone, within]] of caps) {
            const { differing, holes } = compareCaps(alone!, within!);
            const key = `${size} mm of ${far}, ${kind}, ${name}`;
            const [wanted, got] = [capped(alone!), capped(within!)];
            results[key] = [wanted, got, differing, holes];
            // Alone the part ends under that plane; the cut of a large model may reach its face, and then caps all of it.
            const isRight =
              name === 'over the z face'
                ? got === 0 || got > 700
                : wanted > 700 && Math.abs(got - wanted) <= wanted * 0.02 && differing <= wanted * 0.1 && holes === 0;
            if (!isRight) {
              failed.push(key);
            }
          }
        }
      }
    }
    viewer?.stop();
    setCanvasSize(512, 384);
    evidence['section of a small part'] = results;
    console.info(`W42-3 small ${JSON.stringify({ failed, results })}`);
    expect(failed).toEqual([]);
  }, 600_000);

  it('should leave the faces of open parts that lie on the plane, in both views', async () => {
    setCanvasSize(256, 192);
    const grey = { colour: [0.7, 0.4, 0.2], opacity: 1 } as const;
    const [min, max]: [Triple, Triple] = [
      [0, 0, 0],
      [60, 50, 40],
    ];
    const models = [
      { name: 'a side missing', boxes: [{ name: 'box', min, max, ...grey, faces: [1, 2, 3, 4, 5] }] },
      { name: 'a sheet', boxes: [{ name: 'sheet', min, max, ...grey, faces: [4] }] },
    ] satisfies ReadonlyArray<Readonly<{ name: string; boxes: readonly ModelBox[] }>>;
    const results: Record<string, number> = {};
    let viewer: Viewer | undefined;
    for (const { name, boxes: open } of models) {
      const model = boxesModel(open);
      // oxlint-disable-next-line no-await-in-loop -- One viewer for all.
      viewer ??= await mountViewer(model, { fov: 40 });
      for (const kind of ['mesh', 'table'] as const) {
        // oxlint-disable no-await-in-loop -- One view after the other.
        cutBy(viewer, []);
        await viewer.load(model, { kind, enableLines: false });
        await viewer.look({ fov: 40 });
        // A micrometre over the top face and on it: neither has anything past it to remove.
        const pictures: Uint8ClampedArray[] = [];
        for (const top of [40.001, 40]) {
          cutBy(viewer, [plane('xy', top)]);
          await drawCaps();
          await drawFrame();
          pictures.push(await capture());
        }
        const key = `${name}, ${kind}`;
        if (isEvidenceKept) {
          await saveCapture(`open-${key.replaceAll(/[ ,]+/g, '-')}`, pictures[1]!);
        }
        results[key] = linePixels(pictures[0]!, pictures[1]!, 8).reduce((sum, pixel) => sum + pixel, 0);
        // oxlint-enable no-await-in-loop
      }
    }
    // A kernel's table that does not say its part is closed, with its edge lines.
    const box = await benchModel('gridfinity-box');
    const end = tableOf(box.table).header.bounds[3];
    cutBy(viewer!, []);
    await viewer!.load(box, { kind: 'table' });
    const ends: Uint8ClampedArray[] = [];
    for (const at of [end + 0.001, end]) {
      // oxlint-disable no-await-in-loop -- One cut after the other.
      cutBy(viewer!, [plane('yz', at)]);
      await drawCaps();
      await drawFrame();
      ends.push(await capture());
      // oxlint-enable no-await-in-loop
    }
    if (isEvidenceKept) {
      await saveCapture('open-gridfinity-box', ends[1]!);
    }
    results['a kernel box, lines'] = linePixels(ends[0]!, ends[1]!, 8).reduce((sum, pixel) => sum + pixel, 0);
    viewer?.stop();
    setCanvasSize(512, 384);
    evidence['section on an open face'] = results;
    console.info(`W42-3 open ${JSON.stringify(results)}`);
    for (const [name, differing] of Object.entries(results)) {
      expect(differing, name).toBeLessThan(20);
    }
  }, 300_000);

  it.runIf(isEvidenceKept)(
    'should cut and cap instances, an open part and a parameter preview, in both themes',
    async () => {
      setCanvasSize(512, 384);
      const { content, plan, fresh } = await hollowBoxStep();
      const viewer = await mountViewer({ table: content }, { fov: 40 });
      await viewer.show({ kind: 'table' });
      const { bounds: box } = tableOf(content).header;
      const [x, y] = [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2];
      const across = [plane('xz', y + 0.3, true), cutaway(100, 60, [x, y, 0])];
      cutBy(viewer, across);
      const results: Record<string, unknown> = {};
      results['hollow box'] = judgeAll(await drawCaps('preview-before'), tableOf(content), piecesOf(across));
      const compiled = countDevice();
      expect(preview.show({ content, plan })).toBe('drawn');
      results['preview'] = judgeAll(await drawCaps('preview-step'), fresh, piecesOf(across));
      const previewed = { ...compiled };
      preview.clear();

      const posed = await readFixture(`${coreFixtures}corpus/positive/posed-instance.tft1.gz`);
      cutBy(viewer, []);
      await viewer.load({ table: posed }, { kind: 'table' });
      for (const { camera, fov } of cameras) {
        // oxlint-disable no-await-in-loop -- One camera after the other.
        await viewer.look({ fov });
        const { bounds } = tableOf(posed).header;
        const through = [plane('xz', (bounds[1] + bounds[4]) / 2, true)];
        cutBy(viewer, through);
        results[`instances ${camera}`] = judgeAll(
          await drawCaps(`instances-${camera}`),
          tableOf(posed),
          piecesOf(through),
        );
        // oxlint-enable no-await-in-loop
      }

      // A part not said to be closed: cut, not capped, and named.
      cutBy(viewer, []);
      await viewer.load(await benchModel('gridfinity-box'), { kind: 'table' });
      await viewer.look({ fov: 40 });
      cutBy(viewer, [plane('yz', 0)]);
      const open = capped(await drawCaps('open-part'));
      const status = document.querySelector('[role="status"]')?.textContent;
      viewer.stop();
      cleanup();

      const arm = await closedBuild('six-axis-arm');
      const quarter = [cutaway(-90, 90, [0.4, 0.3, 0])];
      for (const colorScheme of ['light', 'dark'] as const) {
        // oxlint-disable no-await-in-loop -- One theme after the other.
        const themed = await mountViewer(arm, { fov: 40, colorScheme });
        const { componentIds } = createBrepTableComponents(tableOf(arm.table), { sourceFile });
        const caps: Partial<Record<ViewKind, Uint8Array<ArrayBuffer>>> = {};
        for (const kind of ['mesh', 'table'] as const) {
          await themed.show({ kind, enableLines: false });
          for (const instance of [1, 3]) {
            const componentId = componentIds.get(instance)!;
            themed.actor.send({
              type: 'setModelComponentOpacity',
              unitId,
              componentId,
              opacity: 0.4,
              source: 'viewer',
            });
          }
          cutBy(themed, quarter);
          caps[kind] = await drawCaps(`faded-${colorScheme}-${kind}`);
        }
        const views = { mesh: caps.mesh!, table: caps.table! };
        results[`faded ${colorScheme}`] = {
          ...compareCaps(views.mesh, views.table),
          ...judge(views, tableOf(arm.table), piecesOf(quarter)),
        };
        themed.stop();
        cleanup();
        // oxlint-enable no-await-in-loop
      }
      evidence['section variants'] = { ...results, previewed, open, status };
      console.info(`W42-3 variants ${JSON.stringify(evidence['section variants'])}`);
      expect(previewed).toEqual({ shaderModules: 0, pipelines: 0 });
      expect(open).toBe(0);
      expect(status).toContain('TABLE_PART_NOT_CLOSED');
    },
    1_800_000,
  );
});
