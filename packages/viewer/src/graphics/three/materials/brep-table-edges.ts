import { Group, Matrix4, Vector3 } from 'three';
import type { Camera, InstancedInterleavedBuffer, InterleavedBufferAttribute, PerspectiveCamera, Vector2 } from 'three';
import type { LineSegments2 } from 'three/addons/lines/webgpu/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { brepTableEdgePlacer } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableEdgeAnchors } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { startBrepTableEdgeAnchors } from '#graphics/three/materials/brep-table-loader.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { drawnInstancesOf, runInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack, BrepTableSliceClock } from '#graphics/three/materials/brep-table-pack.js';
import { drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import { brepHostTransformWords } from '#graphics/three/materials/brep-table-wgsl.js';
import {
  collectGltfFatLineMaterials,
  createWebGpuGltfFatLine,
  createWebGpuGltfFatLineMaterial,
  setGltfFatLineEmphasis,
  updateGltfEdgeColor,
} from '#graphics/three/materials/gltf-edges.js';
import { installSectionClip, removedSectionSpans } from '#graphics/three/materials/section-clip.js';
import type { SectionClip } from '#graphics/three/materials/section-clip.js';
import type { ModelComponentEmphasis } from '#graphics/three/materials/model-component-appearance.js';

/** Words of an edge record (face-table-v1.md § 5.8): its two faces, its first point and its point count. */
const edgeRecordWords = 4;

/** Floats a segment holds in a fat line's buffer: its two ends. */
const segmentFloats = 6;

/** How near the pointer an edge must pass to be picked, in CSS pixels. */
const pickRadius = 3;

/**
 * How many times a pixel's size a face can run away from the eye within a pixel of the pointer, for an edge of the face
 * under it to count as visible there: about 83 degrees of slope.
 */
const pickSlope = 8;

/**
 * Two edges whose distances from the pointer differ by less than this, in CSS pixels, lie over each other on screen: the
 * one nearer to the eye is meant, by more than a pixel of depth.
 */
const overlapDistance = 0.5;

/**
 * The most segments a step moves in the step itself, in a few milliseconds. The lines of a larger one are hidden, and come
 * back when the drag rests: placing them takes longer than a frame has.
 */
const stepSegments = 4096;

/** How long after the last step a drag rests, in milliseconds: lines that came and went between two steps would flicker. */
const restMilliseconds = 100;

/** The lines of one part: one buffer, drawn by each of its instances. */
type PartLines = Readonly<{
  geometry: LineSegmentsGeometry;
  /** The segments on screen, in the edges' order. */
  positions: Float32Array;
  /** The first segment of each edge, and the count of them all. */
  segments: Uint32Array;
  /** 1 for an edge a preview has taken off the screen: it is neither drawn nor picked. */
  hidden: Uint8Array<ArrayBuffer>;
  /** 1 for an edge a preview moved, for its end to put back. */
  moved: Uint8Array<ArrayBuffer>;
  /** 1 for an edge that is not where the words on screen put it yet. */
  waiting: Uint8Array<ArrayBuffer>;
}>;

/** An edge under the pointer. */
export type BrepTableEdgeHit = Readonly<{ instance: number; part: number; edge: number; distance: number }>;

/**
 * The edge lines of a table.
 *
 * @public
 */
export type BrepTableEdges = Readonly<{
  /** The lines, in table millimetres: a sibling of the presenter's mesh. */
  group: Group;
  /**
   * Show the edges of another pack, unemphasised, with the same materials: at once, or for a large table after some slices
   * with none on screen.
   */
  show: (pack: BrepTablePack) => void;
  /**
   * Find where the edges run on their faces, off the main thread or in slices: call it when a program is attached, so
   * the first step of a preview need not wait for it.
   */
  prepare: () => void;
  /**
   * End a search that `prepare` or a step started, for a table that is being replaced: nobody waits for its answer. None
   * is started until `prepare` or `show`; what was found already is kept.
   */
  abandon: () => void;
  /**
   * Follow a parameter step, or the end of a preview. An edge that moved is hidden until it is where the step put it:
   * while `prepare` runs, until the drag rests for a step that moves many, and as long as the preview lasts when no trim
   * of a face beside it was found to follow.
   */
  follow: (moved: BrepTableMoved) => void;
  /** Show or hide each instance's lines, and give them their component's emphasis. */
  present: (stateOf: (instance: number) => Readonly<{ visible: boolean; emphasis: ModelComponentEmphasis }>) => void;
  /** Tint the lines that are not emphasised. */
  setColor: (color: number) => void;
  /**
   * The edge nearest the pointer on screen, by the distance to its segments. Of edges that lie over each other there, the
   * one nearest the eye.
   *
   * @param at - The camera, the pointer in normalized device coordinates, the canvas size in CSS pixels, and the surface
   * under the pointer: an edge behind it is hidden.
   * @returns The edge, or `undefined` when none passes within 3 pixels.
   */
  pick: (
    at: Readonly<{
      camera: Camera;
      pointer: Vector2;
      width: number;
      height: number;
      surface: Readonly<{ point: Vector3; instance: number; face: number }>;
    }>,
  ) => BrepTableEdgeHit | undefined;
  /** How many edges a preview has taken off the screen. */
  hiddenEdges: () => number;
  dispose: () => void;
}>;

type StateOf = Parameters<BrepTableEdges['present']>[0];

/** What {@link createBrepTableEdges} needs beside the pack and the colour. */
export type BrepTableEdgesOptions = Readonly<{
  /** Called when lines change on screen after the call that asked for it returned. */
  onChange?: () => void;
  /** Finds where the edges run, as `startBrepTableEdgeAnchors` does. */
  startAnchors?: typeof startBrepTableEdgeAnchors;
  /** What the slices tell the time by. */
  clock?: BrepTableSliceClock;
  /** The viewer's section: it cuts the lines, and an edge it removes is not picked. */
  sectionClip?: SectionClip;
}>;

/** Writes the committed points of an edge as segments: a polyline of `n` points is `n - 1` of them. */
const writeCommitted = (
  { positions, segments }: Pick<PartLines, 'positions' | 'segments'>,
  { edges, points }: Readonly<{ edges: Uint32Array; points: Float32Array }>,
  edge: number,
): void => {
  let from = edges[edge * edgeRecordWords + 2]! * 3;
  const end = segments[edge + 1]! * segmentFloats;
  for (let to = segments[edge]! * segmentFloats; to < end; to += segmentFloats) {
    for (let float = 0; float < segmentFloats; float++) {
      positions[to + float] = points[from + float]!;
    }
    from += 3;
  }
};

const committedOf = (pack: BrepTablePack, part: number): Readonly<{ edges: Uint32Array; points: Float32Array }> => ({
  edges: pack.table.words(part, 'edges'),
  points: pack.table.floats(part, 'edgePoints'),
});

/** Puts a part's bounds around the edges it shows. */
const measure = ({ geometry, positions, segments, hidden }: PartLines): void => {
  let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const [edge, isHidden] of hidden.entries()) {
    if (isHidden === 1) {
      continue;
    }
    const end = segments[edge + 1]! * segmentFloats;
    for (let at = segments[edge]! * segmentFloats; at < end; at += 3) {
      const x = positions[at]!;
      const y = positions[at + 1]!;
      const z = positions[at + 2]!;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      z0 = Math.min(z0, z);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      z1 = Math.max(z1, z);
    }
  }
  geometry.boundingBox!.min.set(x0, y0, z0);
  geometry.boundingBox!.max.set(x1, y1, z1);
  geometry.boundingBox!.getBoundingSphere(geometry.boundingSphere!);
};

/**
 * Creates the edge lines of a table: its edge polylines (face-table-v1.md § 5.8) as the fat lines the mesh view draws, one
 * object an instance, so hover, selection and theme colours are the mesh view's own.
 *
 * Three lines with no segments hold the materials' pipelines for as long as the presenter lives: emphasising a component,
 * and showing another table, compile nothing (I2).
 *
 * @param initial - The first pack.
 * @param color - The theme's edge colour, as an sRGB hex.
 * @param options - The host's callback, and a test's search and clock.
 * @returns The edges.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One set of lines: what it shows, how it follows a step, and its pick.
export const createBrepTableEdges = (
  initial: BrepTablePack,
  color: number,
  { onChange, startAnchors = startBrepTableEdgeAnchors, clock, sectionClip }: BrepTableEdgesOptions = {},
): BrepTableEdges => {
  const material = createWebGpuGltfFatLineMaterial(color);
  const group = new Group();
  group.name = 'TauBrepTableEdges';
  let pack = initial;
  let parts = new Map<number, PartLines>();
  let lines = new Map<number, LineSegments2>();
  let anchors: readonly BrepTableEdgeAnchors[] | undefined;
  /** Cancels the search for the anchors; `undefined` before it is started. */
  let stopAnchors: (() => void) | undefined;
  /** The table is being replaced: a step starts no search. */
  let isAbandoned = false;
  /** Cancels what is left of a step. */
  let stopPlacing = (): void => undefined;
  /** Cancels what is left of {@link BrepTableEdges.show}. */
  let stopShowing = (): void => undefined;
  /** The faces that moved while the lines were still being made; `undefined` once they are on screen. */
  let movedBefore: Array<BrepTableMoved['faces']> | undefined;
  let stateOf: StateOf | undefined;

  const holders = (['none', 'hover', 'selected'] as const).map((emphasis) => {
    const holder = createWebGpuGltfFatLine(
      new LineSegmentsGeometry().setPositions(new Float32Array(segmentFloats)),
      material,
    );
    holder.name = 'TauBrepTableEdgeMaterials';
    holder.geometry.instanceCount = 0;
    // Its box must not reach the stage's bounds; nothing of it is drawn.
    holder.frustumCulled = false;
    holder.geometry.boundingBox?.makeEmpty();
    setGltfFatLineEmphasis(holder, emphasis);
    group.add(holder);
    return holder;
  });
  if (sectionClip !== undefined) {
    // Before the first draw: a clip that came later would build the lines' pipelines again.
    for (const each of new Set(holders.flatMap((holder) => collectGltfFatLineMaterials(holder)))) {
      installSectionClip(each, sectionClip);
    }
  }

  const place = (instance: number): void => {
    const line = lines.get(instance);
    if (line === undefined) {
      return;
    }
    const { host } = pack;
    // Three axes, then the translation (face-table-v1.md § 7.1).
    const m = new Float32Array(host.buffer, host.byteOffset + (host[3]! + instance * brepHostTransformWords) * 4, 12);
    line.matrix.set(m[0]!, m[3]!, m[6]!, m[9]!, m[1]!, m[4]!, m[7]!, m[10]!, m[2]!, m[5]!, m[8]!, m[11]!, 0, 0, 0, 1);
    line.matrixWorldNeedsUpdate = true;
  };

  const presentLine = (instance: number, line: LineSegments2): void => {
    if (stateOf !== undefined) {
      const { visible, emphasis } = stateOf(instance);
      line.visible = visible;
      setGltfFatLineEmphasis(line, emphasis);
    }
  };

  const clear = (): void => {
    stopShowing();
    stopPlacing();
    stateOf = undefined;
    stopAnchors?.();
    stopAnchors = undefined;
    isAbandoned = false;
    anchors = undefined;
    for (const line of lines.values()) {
      group.remove(line);
    }
    for (const { geometry } of parts.values()) {
      geometry.dispose();
    }
    parts = new Map();
    lines = new Map();
  };

  const linesOfPart = (part: number): PartLines => {
    const committed = committedOf(pack, part);
    const count = committed.edges.length / edgeRecordWords;
    const segments = new Uint32Array(count + 1);
    for (let edge = 0; edge < count; edge++) {
      segments[edge + 1] = segments[edge]! + Math.max(committed.edges[edge * edgeRecordWords + 3]! - 1, 0);
    }
    const positions = new Float32Array(segments[count]! * segmentFloats);
    for (let edge = 0; edge < count; edge++) {
      writeCommitted({ positions, segments }, committed, edge);
    }
    return {
      geometry: new LineSegmentsGeometry().setPositions(positions),
      positions,
      segments,
      hidden: new Uint8Array(count),
      moved: new Uint8Array(count),
      waiting: new Uint8Array(count),
    };
  };

  /** Uploads the edges of a part that `isChanged` marks. */
  const upload = (partLines: PartLines, isChanged: Uint8Array<ArrayBuffer>): void => {
    const first = isChanged.indexOf(1);
    if (first === -1) {
      return;
    }
    const { geometry, segments } = partLines;
    const start = segments[first]! * segmentFloats;
    const end = segments[isChanged.lastIndexOf(1) + 1]! * segmentFloats;
    if (end > start) {
      const { data } = geometry.getAttribute('instanceStart') as InterleavedBufferAttribute;
      const buffer = data as InstancedInterleavedBuffer;
      buffer.addUpdateRange(start, end - start);
      buffer.needsUpdate = true;
    }
    measure(partLines);
  };

  /** Takes an edge off the screen: segments of no length draw nothing, and `hidden` keeps them from the pick and the bounds. */
  const hide = ({ positions, segments, hidden }: PartLines, edge: number): void => {
    hidden[edge] = 1;
    const end = segments[edge + 1]! * segmentFloats;
    for (let at = segments[edge]! * segmentFloats; at < end; at++) {
      positions[at] = 0;
    }
  };

  const hideWaiting = (): void => {
    for (const partLines of parts.values()) {
      const { hidden, waiting } = partLines;
      for (let edge = waiting.indexOf(1); edge !== -1; edge = waiting.indexOf(1, edge + 1)) {
        if (hidden[edge] === 0) {
          hide(partLines, edge);
        }
      }
    }
  };

  /** Puts the waiting edges where the words on screen have them: a step an edge. */
  function* placeSteps(): Generator<void, void, void> {
    const drawn = drawnBrepTable(pack);
    for (const [part, partLines] of parts) {
      const { positions, segments, hidden, waiting } = partLines;
      let edge = waiting.indexOf(1);
      if (edge === -1) {
        continue;
      }
      const placeEdge = brepTableEdgePlacer(drawn, part, anchors![part]!);
      for (; edge !== -1; edge = waiting.indexOf(1, edge + 1)) {
        if (placeEdge(edge, positions, segments[edge]! * segmentFloats)) {
          hidden[edge] = 0;
        } else {
          hide(partLines, edge);
        }
        waiting[edge] = 0;
        yield;
      }
    }
    for (const partLines of parts.values()) {
      upload(partLines, partLines.moved);
      yield;
    }
  }

  /** Whether few enough edges wait to place them now. */
  const isSmallStep = (): boolean => {
    let count = 0;
    for (const { segments, waiting } of parts.values()) {
      for (let edge = waiting.indexOf(1); edge !== -1; edge = waiting.indexOf(1, edge + 1)) {
        count += segments[edge + 1]! - segments[edge]!;
      }
    }
    return count <= stepSegments;
  };

  /** Places them in slices once the drag rests. */
  const placeAtRest = (): void => {
    const timer = setTimeout(() => {
      stopPlacing = runInSlices(
        placeSteps(),
        {
          done() {
            onChange?.();
          },
          failed(error) {
            console.error('The edge lines could not follow the preview', error);
          },
        },
        clock,
      );
    }, restMilliseconds);
    stopPlacing = () => {
      clearTimeout(timer);
    };
  };

  const placeWaiting = (): void => {
    stopPlacing();
    if (anchors !== undefined && isSmallStep()) {
      finishSteps(placeSteps());
    } else {
      hideWaiting();
      for (const partLines of parts.values()) {
        upload(partLines, partLines.moved);
      }
      if (anchors !== undefined) {
        placeAtRest();
      }
    }
  };

  /** Starts the search, unless it was. */
  const search = (): void => {
    if (stopAnchors !== undefined || pack.table.linesBlock === undefined) {
      return;
    }
    // Before the call: a small table's are found in it.
    stopAnchors = () => undefined;
    let [isStale, isLate] = [false, false];
    const stop = startAnchors(pack.table, (found) => {
      if (isStale) {
        return;
      }
      anchors = found;
      if (isLate) {
        placeWaiting();
        onChange?.();
      }
    });
    isLate = true;
    stopAnchors = () => {
      isStale = true;
      stop();
    };
  };

  const prepare = (): void => {
    isAbandoned = false;
    const hadAnchors = anchors !== undefined;
    search();
    // The edges of the steps taken while there was no search; one that ends later places them itself.
    if (!hadAnchors && anchors !== undefined && movedBefore === undefined) {
      placeWaiting();
    }
  };

  const abandon = (): void => {
    isAbandoned = true;
    if (anchors === undefined) {
      stopAnchors?.();
      stopAnchors = undefined;
    }
  };

  const followFaces = (faces: BrepTableMoved['faces']): void => {
    if (!isAbandoned) {
      search();
    }
    if (movedBefore !== undefined) {
      movedBefore.push(faces);
      return;
    }
    const changed = new Map<number, Uint8Array<ArrayBuffer>>();
    for (const [part, face] of faces) {
      let marks = changed.get(part);
      if (marks === undefined) {
        marks = new Uint8Array(pack.table.header.parts[part]!.counts.faces);
        changed.set(part, marks);
      }
      marks[face] = 1;
    }
    for (const [part, marks] of changed) {
      const partLines = parts.get(part);
      if (partLines === undefined) {
        continue;
      }
      const { moved, waiting } = partLines;
      const edges = pack.table.words(part, 'edges');
      for (let edge = 0; edge < moved.length; edge++) {
        // An edge of one face has `none` for the other, which is past the marks.
        if (marks[edges[edge * edgeRecordWords]!] === 1 || marks[edges[edge * edgeRecordWords + 1]!] === 1) {
          moved[edge] = 1;
          waiting[edge] = 1;
        }
      }
    }
    placeWaiting();
  };

  const restore = (): void => {
    stopPlacing();
    movedBefore &&= [];
    for (const [part, partLines] of parts) {
      const { hidden, moved, waiting } = partLines;
      const committed = committedOf(pack, part);
      for (let edge = moved.indexOf(1); edge !== -1; edge = moved.indexOf(1, edge + 1)) {
        writeCommitted(partLines, committed, edge);
      }
      hidden.fill(0);
      upload(partLines, moved);
      moved.fill(0);
      waiting.fill(0);
    }
  };

  /** Makes the lines of the pack: a step a line. They all come on screen with the last. */
  function* showSteps(): Generator<void, void, void> {
    const made = new Map<number, LineSegments2>();
    for (const { instance, part } of drawnInstancesOf(pack.table)) {
      const partLines = parts.get(part) ?? linesOfPart(part);
      parts.set(part, partLines);
      if (partLines.positions.length > 0) {
        const line = createWebGpuGltfFatLine(partLines.geometry, material);
        line.name = 'TauBrepTableEdge';
        line.matrixAutoUpdate = false;
        made.set(instance, line);
      }
      yield;
    }
    lines = made;
    for (const [instance, line] of lines) {
      place(instance);
      presentLine(instance, line);
      group.add(line);
    }
  }

  const show = (next: BrepTablePack): void => {
    clear();
    pack = next;
    movedBefore = [];
    let isLate = false;
    stopShowing = runInSlices(
      showSteps(),
      {
        done() {
          const missed = movedBefore!;
          movedBefore = undefined;
          if (missed.length > 0) {
            followFaces(missed.flat());
          }
          if (isLate) {
            onChange?.();
          }
        },
        failed(error) {
          console.error('The edge lines of the table could not be made', error);
        },
      },
      clock,
    );
    isLate = true;
  };
  show(initial);

  const toClip = new Matrix4();
  const toView = new Matrix4();
  const surfaceView = new Vector3();
  const [from, to] = [new Vector3(), new Vector3()];

  return {
    group,
    show,
    prepare,
    abandon,
    follow: ({ faces, instances, isCommitted }) => {
      if (isCommitted) {
        restore();
      } else if (faces.length > 0) {
        followFaces(faces);
      }
      for (const instance of instances) {
        place(instance);
      }
    },
    present: (next) => {
      stateOf = next;
      for (const [instance, line] of lines) {
        presentLine(instance, line);
      }
    },
    setColor: (next) => {
      updateGltfEdgeColor(group, next);
    },
    pick: ({ camera, pointer, width, height, surface }) => {
      if (!group.visible) {
        return undefined;
      }
      const at = [(pointer.x * width) / 2, (pointer.y * height) / 2] as const;
      const depth = -surfaceView.copy(surface.point).applyMatrix4(camera.matrixWorldInverse).z;
      const [xScale, yScale] = [width / 2, height / 2];
      const isPerspective = camera.projectionMatrix.elements[11] !== 0;
      const { near = 0 } = camera as Partial<Pick<PerspectiveCamera, 'near'>>;
      // A CSS pixel at the surface's distance.
      const pixel = (isPerspective ? depth : 1) / (camera.projectionMatrix.elements[5] * yScale);
      const passing: Array<BrepTableEdgeHit & Readonly<{ depth: number }>> = [];
      let least = pickRadius;
      for (const [instance, line] of lines) {
        if (!line.visible) {
          continue;
        }
        const { part } = pack.table.header.instances[instance]!;
        const { positions, segments, hidden } = parts.get(part)!;
        const records = pack.table.words(part, 'edges');
        toView.multiplyMatrices(camera.matrixWorldInverse, line.matrixWorld);
        toClip.multiplyMatrices(camera.projectionMatrix, toView);
        const c = toClip.elements;
        const v = toView.elements;
        const sag = (pack.table.header.tolerance.edge?.linear ?? 0) * toView.getMaxScaleOnAxis();
        for (const [edge, isHidden] of hidden.entries()) {
          if (isHidden === 1) {
            continue;
          }
          const isOnFace =
            instance === surface.instance &&
            (records[edge * edgeRecordWords] === surface.face || records[edge * edgeRecordWords + 1] === surface.face);
          const farthest = depth + sag + pixel * pickRadius * (isOnFace ? pickSlope : 1);
          for (let segment = segments[edge]!; segment < segments[edge + 1]!; segment++) {
            const p = segment * segmentFloats;
            let [ax, ay, az] = [positions[p]!, positions[p + 1]!, positions[p + 2]!];
            let [bx, by, bz] = [positions[p + 3]!, positions[p + 4]!, positions[p + 5]!];
            let aDepth = -(v[2] * ax + v[6] * ay + v[10] * az + v[14]);
            let bDepth = -(v[2] * bx + v[6] * by + v[10] * bz + v[14]);
            if (aDepth <= near && bDepth <= near) {
              continue;
            }
            // The near plane cuts a line as it is drawn.
            if (aDepth < near || bDepth < near) {
              const cut = (near - aDepth) / (bDepth - aDepth);
              const [x, y, z] = [ax + (bx - ax) * cut, ay + (by - ay) * cut, az + (bz - az) * cut];
              if (aDepth < near) {
                [ax, ay, az, aDepth] = [x, y, z, near];
              } else {
                [bx, by, bz, bDepth] = [x, y, z, near];
              }
            }
            const aw = c[3] * ax + c[7] * ay + c[11] * az + c[15];
            const bw = c[3] * bx + c[7] * by + c[11] * bz + c[15];
            const x0 = ((c[0] * ax + c[4] * ay + c[8] * az + c[12]) / aw) * xScale - at[0];
            const y0 = ((c[1] * ax + c[5] * ay + c[9] * az + c[13]) / aw) * yScale - at[1];
            const x1 = ((c[0] * bx + c[4] * by + c[8] * bz + c[12]) / bw) * xScale - at[0];
            const y1 = ((c[1] * bx + c[5] * by + c[9] * bz + c[13]) / bw) * yScale - at[1];
            const [dx, dy] = [x1 - x0, y1 - y0];
            const squared = dx * dx + dy * dy;
            let t = squared === 0 ? 0 : Math.min(Math.max(-(x0 * dx + y0 * dy) / squared, 0), 1);
            let distance = Math.hypot(x0 + dx * t, y0 + dy * t);
            if (distance > Math.min(least + overlapDistance, pickRadius)) {
              continue;
            }
            if (sectionClip !== undefined && sectionClip.settings.x > 0) {
              // The nearest point of what the section leaves of the segment. Shares of its length are not shares of it on
              // screen, and go there and back by its ends' distances.
              const along = t / bw / ((1 - t) / aw + t / bw);
              const removed = removedSectionSpans(
                sectionClip,
                [
                  from.set(ax, ay, az).applyMatrix4(line.matrixWorld),
                  to.set(bx, by, bz).applyMatrix4(line.matrixWorld),
                ],
                line.material,
              ).find(([low, high]) => low < along && along < high);
              if (removed !== undefined) {
                distance = Infinity;
                for (const end of removed) {
                  if (end >= 0 && end <= 1) {
                    const share = (end * bw) / ((1 - end) * aw + end * bw);
                    const away = Math.hypot(x0 + dx * share, y0 + dy * share);
                    if (away < distance) {
                      [t, distance] = [share, away];
                    }
                  }
                }
                if (distance > Math.min(least + overlapDistance, pickRadius)) {
                  continue;
                }
              }
            }
            // Depth is linear in 1/w along the screen.
            const edgeDepth = isPerspective ? 1 / ((1 - t) / aDepth + t / bDepth) : aDepth * (1 - t) + bDepth * t;
            if (edgeDepth <= farthest) {
              passing.push({ instance, part, edge, distance, depth: edgeDepth });
              least = Math.min(least, distance);
            }
          }
        }
      }
      let picked = passing.find(({ distance }) => distance === least);
      for (const hit of passing) {
        if (hit.distance <= least + overlapDistance && picked !== undefined && hit.depth < picked.depth - pixel) {
          picked = hit;
        }
      }
      if (picked === undefined) {
        return undefined;
      }
      const { instance, part, edge, distance } = picked;
      return { instance, part, edge, distance };
    },
    hiddenEdges: () =>
      [...parts.values()].reduce((sum, { hidden }) => sum + hidden.reduce((count, flag) => count + flag, 0), 0),
    dispose: () => {
      clear();
      for (const each of new Set(holders.flatMap((holder) => collectGltfFatLineMaterials(holder)))) {
        each.dispose();
      }
      for (const holder of holders) {
        holder.geometry.dispose();
      }
    },
  };
};
