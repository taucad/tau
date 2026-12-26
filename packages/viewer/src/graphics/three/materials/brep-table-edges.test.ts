// @vitest-environment node
/*
 * The edge lines of the table view (W42) on the CPU: where the polylines are, that they follow the trims of a parameter
 * step, and which one is under the pointer. What they look like is in brep-table-interaction.browser.test.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { OrthographicCamera, PerspectiveCamera, Vector2, Vector3 } from 'three';
import type { Camera, InterleavedBufferAttribute, Mesh } from 'three';
import type { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { planPreview } from '@taucad/scalar-core';
import { readParametricArtifact } from '@taucad/brep-table-core';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { parseGltfBytes } from '#graphics/metadata/gltf-component-manifest.js';
import { brepTableEdgeAnchorSteps, brepTableEdgePlacer } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableEdgeAnchors } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { createBrepTableEdges } from '#graphics/three/materials/brep-table-edges.js';
import type { BrepTableEdges, BrepTableEdgesOptions } from '#graphics/three/materials/brep-table-edges.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack, BrepTableSliceClock } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { createBrepTablePreview, drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTablePreview } from '#graphics/three/materials/brep-table-preview.js';
import { createSectionClip, setSectionOpenSurfaces, writeSectionClip } from '#graphics/three/materials/section-clip.js';
import { resolveSectionPieces } from '#graphics/section-cuts.js';
import type { SectionCut } from '#graphics/section-cuts.js';

const pathOf = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const bytesOf = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(pathOf(path))));
const core = '../../../../../core/brep-table/src/fixtures/';

const packOf = (bytes: Uint8Array<ArrayBuffer>): BrepTablePack => {
  const load = loadBrepTable(bytes);
  if (!load.ok) {
    throw new Error(load.refusal.message);
  }
  return load.pack;
};

const tracedOf = (path: string): TracedArtifact => {
  const read = readParametricArtifact(bytesOf(path));
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error(`${path}: no traced artifact`);
  }
  return read.value;
};

/** A clock on which everything fits one slice, however slow the machine. */
const stopped: BrepTableSliceClock = {
  now: () => 0,
  later() {
    throw new Error('A second slice');
  },
};

/** A clock on which every step is a slice, and the slices that wait. */
const steppedClock = () => {
  let now = 0;
  const waiting: Array<() => void> = [];
  const clock: BrepTableSliceClock = {
    now() {
      now += 100;
      return now;
    },
    later(resume) {
      waiting.push(resume);
      return () => {
        waiting.splice(waiting.indexOf(resume), 1);
      };
    },
  };
  return {
    clock,
    waiting,
    /** Runs the slices that wait, and those they start. */
    run: () => {
      for (let resume = waiting.shift(); resume !== undefined; resume = waiting.shift()) {
        resume();
      }
    },
  };
};

const linesOf = (edges: BrepTableEdges): LineSegments2[] =>
  edges.group.children.filter(({ name }) => name === 'TauBrepTableEdge') as LineSegments2[];
const positionsOf = (line: LineSegments2): Float32Array =>
  (line.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute).data.array as Float32Array;

/** The same table with the two faces of every edge exchanged, so a follower starts from the other one. */
const otherSide = (table: FaceTable, part: number): FaceTable => ({
  ...table,
  words: (index, section) => {
    const words = table.words(index, section);
    if (index !== part || section !== 'edges') {
      return words;
    }
    const swapped = new Uint32Array(words);
    for (let at = 0; at < swapped.length; at += 4) {
      swapped.set([words[at + 1]!, words[at]!], at);
    }
    return swapped;
  },
});

const edgesIn = (table: FaceTable, part: number): number[] =>
  Array.from({ length: table.words(part, 'edges').length / 4 }, (_, edge) => edge);

const farthestApart = (a: Float32Array, b: Float32Array): number => {
  let farthest = 0;
  for (let at = 0; at < a.length; at += 3) {
    farthest = Math.max(farthest, Math.hypot(a[at]! - b[at]!, a[at + 1]! - b[at + 1]!, a[at + 2]! - b[at + 2]!));
  }
  return farthest;
};

/** Every face of a table, as a step that moves all of them reports it. */
const everyFace = (table: FaceTable): Array<readonly [number, number]> =>
  [...table.header.parts.keys()].flatMap((part) =>
    Array.from({ length: table.words(part, 'faces').length / 16 }, (_, face) => [part, face] as const),
  );

/** An edge's points as the placer puts them, or `undefined` when it cannot. */
const placedPoints = (
  drawn: FaceTable,
  part: number,
  { anchors, edge }: Readonly<{ anchors: BrepTableEdgeAnchors; edge: number }>,
): Float32Array | undefined => {
  const count = anchors.firsts[edge + 1]! - anchors.firsts[edge]!;
  const segments = new Float32Array(Math.max(count - 1, 0) * 6);
  if (!brepTableEdgePlacer(drawn, part, anchors)(edge, segments, 0)) {
    return undefined;
  }
  const points = new Float32Array(count * 3);
  points.set(segments.subarray(0, 3));
  for (let segment = 0; segment < count - 1; segment++) {
    points.set(segments.subarray(segment * 6 + 3, segment * 6 + 6), (segment + 1) * 3);
  }
  return points;
};

describe('brepTableEdgeAnchorSteps', () => {
  // An edge of one face, drawn across it (the seam of a face that needs none), has no trim: the arm has two.
  it.each([
    { model: 'gridfinity-box', seams: 0 },
    { model: 'drinking-glass', seams: 0 },
    { model: 'helical-gear', seams: 0 },
    { model: 'six-axis-arm', seams: 2 },
    { model: 'bottle', seams: 0 },
  ])('should find every point of every edge on a trim of a face beside it, $model', ({ model, seams }) => {
    const { table } = packOf(bytesOf(`../../../bench/brep-gh/fixtures/${model}.table.bin.gz`));
    let farthest = 0;
    let withoutTrim = 0;
    for (const [part, anchors] of finishSteps(brepTableEdgeAnchorSteps(table)).entries()) {
      const records = table.words(part, 'edges');
      const committed = table.floats(part, 'edgePoints');
      for (const edge of edgesIn(table, part)) {
        const points = placedPoints(table, part, { anchors, edge });
        const first = records[edge * 4 + 2]! * 3;
        if (points === undefined) {
          withoutTrim += 1;
        } else {
          farthest = Math.max(farthest, farthestApart(points, committed.subarray(first, first + points.length)));
        }
      }
    }
    expect(withoutTrim).toBe(seams);
    expect(farthest).toBeLessThan(0.001);
  });
});

describe('the edge ids', () => {
  it.each(['gridfinity-box', 'drinking-glass', 'helical-gear', 'six-axis-arm'])(
    'should be those of the same edges in the glTF, %s',
    (model) => {
      const { table } = packOf(bytesOf(`../../../bench/brep-gh/fixtures/${model}.table.bin.gz`));
      const { json, bin } = parseGltfBytes(bytesOf(`../../../bench/brep-gh/fixtures/${model}.glb.gz`));
      let compared = 0;
      for (const [part, mesh] of json.meshes!.entries()) {
        const { attributes, indices, extras } = mesh.primitives!.find(({ mode }) => mode === 1)!;
        expect(indices).toBeUndefined();
        const accessor = json.accessors![attributes!['POSITION']!]!;
        const at = (json.bufferViews![accessor.bufferView!]!.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        const points = new Float32Array(bin.slice(at, at + accessor.count * 12).buffer);
        const records = table.words(part, 'edges');
        const lines = table.floats(part, 'edgePoints');
        const groups = extras!['edgeGroups'] as unknown as ReadonlyArray<
          Readonly<{ edgeId: number; start: number; count: number }>
        >;
        expect(groups.map(({ edgeId }) => edgeId)).toEqual(edgesIn(table, part));
        // The groups end with the last vertex: they count vertices in the older files, and scalars, three a vertex, since.
        const scalars = Math.max(...groups.map(({ start, count }) => start + count)) / accessor.count;
        expect([1, 3]).toContain(scalars);
        for (const { edgeId, ...group } of groups) {
          const [start, count] = [group.start / scalars, group.count / scalars];
          // The ends of the line are what both have.
          const ends = [start, start + count - 1].map((vertex) => {
            const [x, y, z] = points.subarray(vertex * 3, vertex * 3 + 3);
            return new Vector3(x! * 1000, -z! * 1000, y! * 1000);
          });
          const [first, length] = records.subarray(edgeId * 4 + 2, edgeId * 4 + 4);
          for (const [index, end] of ends.entries()) {
            const point = new Vector3().fromArray(lines, (first! + index * (length! - 1)) * 3);
            expect(point.distanceTo(end), `part ${part} edge ${edgeId}`).toBeLessThan(0.01);
          }
          compared += 1;
        }
      }
      expect(compared).toBeGreaterThan(3);
    },
  );
});

describe('createBrepTableEdges', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The example artifacts carry no edges; the tables of the same builds do.
  const parametric = [
    {
      model: 'hollow-box',
      path: 'brep-table-fixtures/hollow-box.tpa0.gz',
      table: `${core}tables/hollow-box.tft1.gz`,
    },
    {
      model: 'drinking-glass',
      path: 'brep-table-fixtures/drinking-glass.tpa0.gz',
      table: `${core}tables/drinking-glass.tft1.gz`,
    },
  ] as const;

  /** Edges over a pack, once their places on the faces are known. */
  const preparedEdges = (pack: BrepTablePack, options?: BrepTableEdgesOptions): BrepTableEdges => {
    const found = finishSteps(brepTableEdgeAnchorSteps(pack.table));
    const edges = createBrepTableEdges(pack, 0, {
      clock: stopped,
      startAnchors: (_, onAnchors) => {
        onAnchors(found);
        return () => undefined;
      },
      ...options,
    });
    edges.prepare();
    return edges;
  };

  const stageOf = ({ path, table, model }: (typeof parametric)[number]) => {
    const artifact = tracedOf(path);
    const pack = packOf(bytesOf(table));
    const presenter = createBrepTablePresenter(pack);
    const edges = preparedEdges(pack);
    const preview: BrepTablePreview = createBrepTablePreview(presenter, artifact.outputs, { onMoved: edges.follow });
    const manifest = JSON.parse(readFileSync(pathOf('brep-table-fixtures/manifest.json'), 'utf8')) as Record<
      string,
      ReadonlyArray<Readonly<{ values: Readonly<Record<string, number>> }>>
    >;
    const step = manifest[model]!.at(-1)!.values;
    const plan = planPreview(
      artifact,
      Object.fromEntries(Object.entries(step).map(([name, value]) => [`/${name}`, value])),
    );
    if (plan.lane !== 'program') {
      throw new Error(`${model}: the kernel lane`);
    }
    return { pack, edges, preview, plan };
  };

  it.each(parametric)('should move the edges with the trims of both their faces in a step, and back, $model', (row) => {
    const { pack, edges, preview, plan } = stageOf(row);
    const [line] = linesOf(edges);
    const committed = new Float32Array(positionsOf(line!));
    const { matrix } = line!;
    expect(preview.draw(plan)).toBe('drawn');
    expect(edges.hiddenEdges()).toBe(0);
    expect(positionsOf(line!)).not.toEqual(committed);
    expect(line!.matrix).toBe(matrix);

    // The other face of each edge, asked at the words on screen, puts it in the same place: the model stays closed.
    const [other] = finishSteps(brepTableEdgeAnchorSteps(otherSide(pack.table, 0)));
    let first = 0;
    for (const edge of edgesIn(pack.table, 0)) {
      const points = placedPoints(drawnBrepTable(pack), 0, { anchors: other!, edge });
      expect(points, `edge ${edge}`).toBeDefined();
      const drawn = new Float32Array(points!.length);
      const segments = points!.length / 3 - 1;
      for (let segment = 0; segment < segments; segment++) {
        drawn.set(positionsOf(line!).subarray((first + segment) * 6, (first + segment + 1) * 6), segment * 3);
      }
      first += segments;
      expect(farthestApart(drawn, points!), `edge ${edge}`).toBeLessThan(0.02);
    }

    preview.clear();
    expect(positionsOf(line!)).toEqual(committed);
    edges.dispose();
  });

  it('should draw one line an instance over one buffer a part, and none for a hidden or an operand instance', () => {
    const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/six-axis-arm.table.bin.gz'));
    const edges = createBrepTableEdges(pack, 0, { clock: stopped });
    const lines = linesOf(edges);
    expect(lines).toHaveLength(pack.counts.drawnInstances);
    const parts = new Set(pack.table.header.instances.map(({ part }) => part));
    expect(new Set(lines.map(({ geometry }) => geometry)).size).toBe(parts.size);
    expect(new Set(lines.map(({ material }) => material)).size).toBe(1);

    const cube = packOf(bytesOf(`${core}corpus/positive/posed-instance.tft1.gz`));
    edges.show(cube);
    const [posed] = linesOf(edges);
    const transform = cube.table.floats(-1, 'instances').subarray(4, 16);
    expect(posed!.matrix.elements.filter((_, index) => index % 4 !== 3)).toEqual([...transform]);
    edges.dispose();
  });

  it('should make the lines of a large table in slices, as they are to be shown by then, and drop those of a table replaced meanwhile', () => {
    const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/six-axis-arm.table.bin.gz'));
    const { clock, waiting, run } = steppedClock();
    const onChange = vi.fn<() => void>();
    const edges = createBrepTableEdges(pack, 0, { clock, onChange });
    expect(waiting).toHaveLength(1);
    expect(linesOf(edges)).toHaveLength(0);
    edges.present((instance) => ({ visible: instance !== 2, emphasis: 'none' }));
    // A step that comes meanwhile is followed when they are there.
    edges.follow({ faces: [[0, 0]], instances: [], isCommitted: false });
    waiting.shift()!();
    expect(linesOf(edges)).toHaveLength(0);
    run();
    expect(onChange).toHaveBeenCalled();
    const lines = linesOf(edges);
    expect(lines).toHaveLength(pack.counts.drawnInstances);
    expect(lines.filter(({ visible }) => !visible)).toHaveLength(1);
    expect(edges.hiddenEdges()).toBeGreaterThan(0);

    edges.show(pack);
    edges.show(packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`)));
    expect(waiting).toHaveLength(1);
    run();
    expect(linesOf(edges)).toHaveLength(1);
    expect(edges.hiddenEdges()).toBe(0);
    edges.dispose();
  });

  it('should give a line its component emphasis and take its place back', () => {
    const pack = packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`));
    const edges = createBrepTableEdges(pack, 0x12_34_56, { clock: stopped });
    const [line] = linesOf(edges);
    const base = line!.material;
    edges.present(() => ({ visible: true, emphasis: 'hover' }));
    const hover = line!.material;
    edges.present(() => ({ visible: true, emphasis: 'selected' }));
    expect(new Set([base, hover, line!.material]).size).toBe(3);
    edges.setColor(0x65_43_21);
    edges.present(() => ({ visible: false, emphasis: 'none' }));
    expect(line!.material).toBe(base);
    expect(line!.material.color.getHex()).toBe(0x65_43_21);
    expect(line!.visible).toBe(false);
    edges.dispose();
  });

  describe('in a preview', () => {
    const boundsOf = (line: LineSegments2): number[] => {
      const { min, max } = line.geometry.boundingBox!;
      return [...min.toArray(), ...max.toArray()];
    };
    const allMoved = (table: FaceTable) => ({ faces: everyFace(table), instances: [], isCommitted: false });

    it('should hide the edges that move until it is known where they run, and show them then', () => {
      const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/gridfinity-box.table.bin.gz'));
      const { table } = pack;
      const onChange = vi.fn<() => void>();
      let found: ((anchors: readonly BrepTableEdgeAnchors[]) => void) | undefined;
      const stop = vi.fn<() => void>();
      const startAnchors = vi.fn<NonNullable<BrepTableEdgesOptions['startAnchors']>>((_, onAnchors) => {
        found = onAnchors;
        return stop;
      });
      const edges = createBrepTableEdges(pack, 0, { onChange, startAnchors, clock: stopped });
      const [line] = linesOf(edges);
      const committed = new Float32Array(positionsOf(line!));
      const records = table.words(0, 'edges');
      const beside = edgesIn(table, 0).filter((edge) => records.subarray(edge * 4, edge * 4 + 2).includes(3));
      const firstOf = (edge: number): number =>
        records.subarray(0, edge * 4).reduce((sum, word, at) => sum + (at % 4 === 3 ? word - 1 : 0), 0) * 6;

      // A step of one face: its own edges go, the others stay.
      edges.follow({ faces: [[0, 3]], instances: [], isCommitted: false });
      expect(edges.hiddenEdges()).toBe(beside.length);
      const isDrawn = (edge: number): boolean =>
        positionsOf(line!)
          .subarray(firstOf(edge), firstOf(edge) + 6)
          .some((value, at) => value !== positionsOf(line!)[firstOf(edge) + (at % 3)]);
      expect(edgesIn(table, 0).filter((edge) => !isDrawn(edge))).toEqual(beside);
      edges.follow(allMoved(table));
      expect(edges.hiddenEdges()).toBe(records.length / 4);
      expect(startAnchors).toHaveBeenCalledTimes(1);
      expect(onChange).not.toHaveBeenCalled();

      found!(finishSteps(brepTableEdgeAnchorSteps(table)));
      expect(edges.hiddenEdges()).toBe(0);
      expect(onChange).toHaveBeenCalled();
      expect(farthestApart(positionsOf(line!), committed)).toBeLessThan(0.001);

      // Another table cancels the search, and an answer that comes after it says nothing.
      edges.show(pack);
      expect(stop).toHaveBeenCalledTimes(1);
      edges.follow(allMoved(table));
      const late = found!;
      edges.show(pack);
      onChange.mockClear();
      late([]);
      expect(onChange).not.toHaveBeenCalled();
      edges.dispose();
    });

    it('should end its search while the table is being replaced, and start it again once the table stays', () => {
      const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/gridfinity-box.table.bin.gz'));
      const step = { faces: [[0, 3] as const], instances: [], isCommitted: false };
      const answers: Array<(anchors: readonly BrepTableEdgeAnchors[]) => void> = [];
      const stop = vi.fn<() => void>();
      const startAnchors = vi.fn<NonNullable<BrepTableEdgesOptions['startAnchors']>>((_, onAnchors) => {
        answers.push(onAnchors);
        return stop;
      });
      const edges = createBrepTableEdges(pack, 0, { startAnchors, clock: stopped });
      const anchors = finishSteps(brepTableEdgeAnchorSteps(pack.table));
      edges.prepare();
      edges.abandon();
      expect(stop).toHaveBeenCalledTimes(1);
      answers[0]!(anchors);
      // The drag goes on over the old table: its edges stay hidden, and it asks for no search.
      edges.follow(step);
      expect(edges.hiddenEdges()).toBeGreaterThan(0);
      expect(startAnchors).toHaveBeenCalledTimes(1);

      // Found within the call, as a small table's are.
      startAnchors.mockImplementation((_, onAnchors) => {
        onAnchors(anchors);
        return stop;
      });
      edges.prepare();
      expect(startAnchors).toHaveBeenCalledTimes(2);
      expect(edges.hiddenEdges()).toBe(0);

      // What was found is kept.
      edges.abandon();
      edges.follow({ ...step, faces: [], isCommitted: true });
      edges.follow(step);
      expect(edges.hiddenEdges()).toBe(0);
      expect(startAnchors).toHaveBeenCalledTimes(2);

      // Another table is searched again.
      edges.show(pack);
      edges.follow(step);
      expect(startAnchors).toHaveBeenCalledTimes(3);
      edges.dispose();
    });

    it('should hide the lines of a step that moves many, and place them in slices once the drag rests', () => {
      const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/spur-gearbox.table.bin.gz'));
      const { table } = pack;
      const onChange = vi.fn<() => void>();
      const { clock, waiting, run } = steppedClock();
      const edges = preparedEdges(pack, { onChange, clock });
      run();
      onChange.mockClear();
      const lines = linesOf(edges);
      const committed = lines.map((line) => new Float32Array(positionsOf(line)));
      const edgeCount = table.header.parts.reduce((sum, _, part) => sum + edgesIn(table, part).length, 0);
      const farthest = (): number =>
        Math.max(...lines.map((line, index) => farthestApart(positionsOf(line), committed[index]!)));

      // One part's edges are few enough to follow each step.
      edges.follow({ ...allMoved(table), faces: everyFace(table).filter(([part]) => part === 1) });
      expect(edges.hiddenEdges()).toBe(0);

      vi.useFakeTimers();
      for (let step = 0; step < 3; step++) {
        edges.follow(allMoved(table));
        expect(edges.hiddenEdges()).toBe(edgeCount);
        // The next step comes before the drag rests.
        vi.advanceTimersByTime(60);
      }
      expect(onChange).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(waiting).toHaveLength(1);
      run();
      expect(onChange).toHaveBeenCalledTimes(1);
      // Two seams are on no trim.
      expect(edges.hiddenEdges()).toBe(2);

      // The end of the preview does not wait for a step that is still to be placed, nor does that step come after it.
      edges.follow(allMoved(table));
      edges.follow({ faces: [], instances: [], isCommitted: true });
      vi.runAllTimers();
      run();
      expect(edges.hiddenEdges()).toBe(0);
      expect(farthest()).toBe(0);
      expect(onChange).toHaveBeenCalledTimes(1);
      edges.dispose();
    });

    it('should leave no edge that has no trim to follow under the pointer at the part’s origin, or in the bounds', () => {
      // Two seams of the arm are on no trim.
      const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/six-axis-arm.table.bin.gz'));
      const { table } = pack;
      const edges = preparedEdges(pack);
      edges.group.updateMatrixWorld(true);
      const camera = new OrthographicCamera(-100, 100, 100, -100, 0.1, 5000);
      camera.position.set(0, 0, 1000);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld(true);
      const atOrigin = (): ReturnType<BrepTableEdges['pick']> =>
        edges.pick({
          camera,
          pointer: new Vector2(0.004, 0.003),
          width: 512,
          height: 512,
          surface: { point: new Vector3(), instance: 7, face: 0 },
        });
      const lines = linesOf(edges);
      const before = lines.map((line) => boundsOf(line));
      expect(atOrigin()).toBeUndefined();
      edges.follow(allMoved(table));
      expect(edges.hiddenEdges()).toBe(2);
      expect(atOrigin()).toBeUndefined();
      for (const [index, line] of lines.entries()) {
        // A seam that is gone can only shrink them.
        const after = boundsOf(line);
        expect(after.every((value, axis) => (axis < 3 ? 1 : -1) * (value - before[index]![axis]!) > -0.01)).toBe(true);
      }
      edges.dispose();
    });
  });

  describe('pick', () => {
    it('should answer no edge a section removes, and the one behind it at the same place', () => {
      const pack = packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`));
      const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
      const sectionClip = createSectionClip('webgpu');
      const edges = createBrepTableEdges(pack, 0, { clock: stopped, sectionClip });
      edges.group.updateMatrixWorld(true);
      const half = (x1 - x0) * 0.75;
      const camera = new OrthographicCamera(-half, half, half, -half, 0.1, 1e6);
      camera.up.set(0, 1, 0);
      camera.position.set((x0 + x1) / 2, (y0 + y1) / 2, z1 + 1000);
      camera.lookAt((x0 + x1) / 2, (y0 + y1) / 2, z1);
      camera.updateMatrixWorld(true);
      // Beside the middle of the side at x1: its top edge and its bottom edge lie over each other.
      const pickBehind = (z: number): ReturnType<BrepTableEdges['pick']> => {
        const point = new Vector3(x1 - half / 256, (y0 + y1) / 2, z);
        const { x, y } = point.clone().project(camera);
        return edges.pick({
          camera,
          pointer: new Vector2(x, y),
          width: 512,
          height: 512,
          surface: { point, instance: 0, face: 0 },
        });
      };
      const top = pickBehind(z0);
      expect(top).toBeDefined();
      const cutBy = (cuts: readonly SectionCut[]): void => {
        writeSectionClip(sectionClip, resolveSectionPieces(cuts));
      };
      cutBy([{ id: 'top', kind: 'plane', plane: 'xy', offset: (z0 + z1) / 2, isFlipped: false }]);
      const bottom = pickBehind(z0);
      expect(bottom).toBeDefined();
      expect(bottom!.edge).not.toBe(top!.edge);
      cutBy([{ id: 'side', kind: 'plane', plane: 'yz', offset: (x0 + x1) / 2, isFlipped: false }]);
      expect(pickBehind(z0)).toBeUndefined();
      // A plane across the edge, a pixel or five before the pointer: the kept part ends within reach of it, or does not.
      const across = (pixels: number, isFlipped = false): SectionCut => ({
        id: 'across',
        kind: 'plane',
        plane: 'xz',
        offset: (y0 + y1) / 2 - (pixels * half) / 256,
        isFlipped,
      });
      cutBy([across(1)]);
      expect(pickBehind(z0)).toMatchObject({ edge: top!.edge, distance: expect.closeTo(Math.SQRT2, 3) as number });
      cutBy([across(-1, true)]);
      expect(pickBehind(z0)).toMatchObject({ edge: top!.edge, distance: expect.closeTo(Math.SQRT2, 3) as number });
      cutBy([across(5)]);
      expect(pickBehind(z0)).toBeUndefined();
      // A plane on the top face takes its edges with it, unless they are drawn there because a part has no cap.
      const onTop: SectionCut = { id: 'on-top', kind: 'plane', plane: 'xy', offset: z1, isFlipped: false };
      writeSectionClip(sectionClip, resolveSectionPieces([onTop]), -1e-4);
      expect(pickBehind(z0)?.edge).toBe(bottom!.edge);
      setSectionOpenSurfaces(
        sectionClip,
        edges.group.children.flatMap((line) => (line as Mesh).material),
      );
      expect(pickBehind(z0)?.edge).toBe(top!.edge);
      setSectionOpenSurfaces(sectionClip, []);
      cutBy([]);
      expect(pickBehind(z0)).toEqual(top);
      edges.dispose();
    });

    it.each([2, 2.9])(
      'should answer the nearer of two edges that lie over each other on a part %s pixels thick',
      (thickness) => {
        const pack = packOf(bytesOf('../../../bench/brep-gh/fixtures/hollow-box.table.bin.gz'));
        const [x0, y0, z0, x1, y1, z1] = pack.table.header.bounds;
        const edges = createBrepTableEdges(pack, 0, { clock: stopped });
        edges.group.updateMatrixWorld(true);
        const records = pack.table.words(0, 'edges');
        const points = pack.table.floats(0, 'edgePoints');
        const canvas = { width: 512, height: 512 };
        const half = (canvas.width / 2) * ((z1 - z0) / thickness);
        for (const side of [1, -1]) {
          const near = side > 0 ? z1 : z0;
          const camera = new OrthographicCamera(-half, half, half, -half, 0.1, 1e6);
          camera.up.set(0, 1, 0);
          camera.position.set((x0 + x1) / 2, (y0 + y1) / 2, near + side * 10_000);
          camera.lookAt((x0 + x1) / 2, (y0 + y1) / 2, near);
          camera.updateMatrixWorld(true);
          // A pixel inside the outline, along the middle half of a side.
          for (const share of [0.3, 0.5, 0.7]) {
            const point = new Vector3(x1 - half / 256, y0 + (y1 - y0) * share, near);
            const { x, y } = point.clone().project(camera);
            const hit = edges.pick({
              camera,
              pointer: new Vector2(x, y),
              ...canvas,
              surface: { point, instance: 0, face: 99_999 },
            });
            const height = points[records[hit!.edge * 4 + 2]! * 3 + 2]!;
            expect(Math.abs(height - near), `from ${side}, edge ${hit!.edge}`).toBeLessThan((z1 - z0) / 2);
          }
        }
        edges.dispose();
      },
    );

    const cubePack = packOf(bytesOf(`${core}corpus/positive/cube.tft1.gz`));
    const [x0, y0, z0, x1, y1, z1] = cubePack.table.header.bounds;
    const centre = new Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const size = x1 - x0;

    const cameras: ReadonlyArray<readonly [string, () => Camera]> = [
      ['perspective', () => new PerspectiveCamera(40, 1, size / 10, size * 20)],
      ['orthographic', () => new OrthographicCamera(-size, size, size, -size, size / 10, size * 20)],
    ];

    it.each(cameras)(
      'should answer the nearest edge in 3 pixels and none that is behind the face, %s',
      (_name, make) => {
        const edges = createBrepTableEdges(cubePack, 0, { clock: stopped });
        // The top face from above, its far side straight behind it.
        const camera = make();
        camera.up.set(0, 1, 0);
        camera.position.set(centre.x, centre.y, z1 + size * 4);
        camera.lookAt(centre);
        camera.updateMatrixWorld();
        edges.group.updateMatrixWorld(true);
        const canvas = { width: 800, height: 800 };
        const records = cubePack.table.words(0, 'edges');
        const boxes = cubePack.table.floats(0, 'faceBoxes');
        const topFace = [0, 1, 2, 3, 4, 5].find((face) => boxes[face * 6 + 2] === z1)!;
        const askAt = (point: Vector3): ReturnType<BrepTableEdges['pick']> => {
          const { x, y } = point.clone().project(camera);
          return edges.pick({
            camera,
            pointer: new Vector2(x, y),
            ...canvas,
            surface: { point, instance: 0, face: topFace },
          });
        };
        const pixel = new Vector3(x1, centre.y, z1).project(camera).x * (canvas.width / 2);
        const perPixel = (x1 - centre.x) / pixel;

        const hit = askAt(new Vector3(x1 - perPixel * 2, centre.y + size / 5, z1));
        expect(hit?.distance).toBeCloseTo(2, 1);
        expect([...records.subarray(hit!.edge * 4, hit!.edge * 4 + 2)]).toContain(topFace);
        expect(askAt(new Vector3(x1 - perPixel * 4, centre.y + size / 5, z1))).toBeUndefined();
        expect(askAt(centre.clone().setZ(z1))).toBeUndefined();

        // The far edge of the bottom face, seen through the top one in perspective: hidden.
        const behind = new Vector3(x1, centre.y, z0).project(camera);
        const ray = new Vector3(behind.x, behind.y, 0).unproject(camera).sub(camera.position);
        const through = camera.position.clone().addScaledVector(ray, (camera.position.z - z1) / -ray.z);
        if (camera instanceof PerspectiveCamera) {
          expect(askAt(through)).toBeUndefined();
        }

        // The near plane cuts the top face's edges away as it cuts their picture.
        const besideEdge = new Vector3(x1 - perPixel * 2, centre.y + size / 5, z1);
        const cameraWithPlanes = camera as PerspectiveCamera | OrthographicCamera;
        cameraWithPlanes.near = size * 4.5;
        cameraWithPlanes.updateProjectionMatrix();
        expect(askAt(besideEdge)?.edge).not.toBe(hit!.edge);
        cameraWithPlanes.near = size / 10;
        cameraWithPlanes.updateProjectionMatrix();
        expect(askAt(besideEdge)?.edge).toBe(hit!.edge);

        edges.present(() => ({ visible: false, emphasis: 'none' }));
        expect(askAt(new Vector3(x1 - perPixel * 2, centre.y, z1))).toBeUndefined();
        edges.dispose();
      },
    );
  });
});
