import { BufferAttribute, BufferGeometry, Group, LineSegments, Matrix4, Vector2, Vector3 } from 'three';
import type { Camera, InstancedInterleavedBuffer, InterleavedBufferAttribute, PerspectiveCamera } from 'three';
import type { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { createBrepTableEdgeFollower } from '#graphics/three/materials/brep-table-edge-anchors.js';
import type { BrepTableEdgeFollower } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { drawnInstancesOf } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import { brepHostTransformWords } from '#graphics/three/materials/brep-table-wgsl.js';
import {
  applyFatLineSegments,
  collectGltfFatLineMaterials,
  createWebGpuGltfFatLineMaterial,
  setGltfFatLineEmphasis,
  updateGltfEdgeColor,
} from '#graphics/three/materials/gltf-edges.js';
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

/** The lines of one part: one buffer, drawn by each of its instances. */
type PartLines = Readonly<{
  geometry: LineSegments2['geometry'];
  /** The segments on screen, in the edges' order. */
  positions: Float32Array;
  /** The first segment of each edge, and the count of them all. */
  segments: Uint32Array;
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
  /** Show the edges of another pack, unemphasised, with the same materials. */
  show: (pack: BrepTablePack) => void;
  /** Follow a parameter step, or the end of a preview. */
  follow: (moved: BrepTableMoved) => void;
  /** Show or hide each instance's lines, and give them their component's emphasis. */
  present: (stateOf: (instance: number) => Readonly<{ visible: boolean; emphasis: ModelComponentEmphasis }>) => void;
  /** Tint the lines that are not emphasised. */
  setColor: (color: number) => void;
  /**
   * The edge nearest the pointer on screen, by the distance to its segments.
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
  /** The edges a preview has taken off the screen, because no trim of a face beside them was found to follow. */
  lostEdges: () => number;
  dispose: () => void;
}>;

/** Writes one edge's points as segments: a polyline of `n` points is `n - 1` of them. */
const writeSegments = (positions: Float32Array, firstSegment: number, points: Float32Array): void => {
  let at = firstSegment * segmentFloats;
  for (let point = 0; point + 3 < points.length; point += 3) {
    positions.set(points.subarray(point, point + segmentFloats), at);
    at += segmentFloats;
  }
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
 * @returns The edges.
 * @public
 */
export const createBrepTableEdges = (initial: BrepTablePack, color: number): BrepTableEdges => {
  const material = createWebGpuGltfFatLineMaterial(color);
  const group = new Group();
  group.name = 'TauBrepTableEdges';
  let pack = initial;
  let parts = new Map<number, PartLines>();
  let lines = new Map<number, LineSegments2>();
  const followers = new Map<number, BrepTableEdgeFollower>();
  /** Edges a preview moved, by part, for its end to put back. */
  const moved = new Map<number, Set<number>>();
  const lost = new Map<number, Set<number>>();

  /** Fat lines of segment buffers, which the mesh view's own path builds and registers for emphasis. */
  const fatLinesOf = (sources: readonly BufferGeometry[]): readonly LineSegments2[] => {
    const scene = new Group();
    for (const source of sources) {
      scene.add(new LineSegments(source));
    }
    applyFatLineSegments({ scene }, { backend: 'webgpu', resolution: new Vector2(), material });
    return [...scene.children] as LineSegments2[];
  };

  const holders = fatLinesOf(
    Array.from({ length: 3 }, () =>
      new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(segmentFloats), 3)),
    ),
  );
  for (const [index, holder] of holders.entries()) {
    holder.name = 'TauBrepTableEdgeMaterials';
    holder.geometry.instanceCount = 0;
    // Its box must not reach the stage's bounds; nothing of it is drawn.
    holder.frustumCulled = false;
    holder.geometry.boundingBox?.makeEmpty();
    setGltfFatLineEmphasis(holder, (['none', 'hover', 'selected'] as const)[index]!);
    group.add(holder);
  }

  const committedPoints = (part: number, edge: number): Float32Array => {
    const at = edge * edgeRecordWords;
    const edges = pack.table.words(part, 'edges');
    const first = edges[at + 2]! * 3;
    return pack.table.floats(part, 'edgePoints').subarray(first, first + edges[at + 3]! * 3);
  };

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

  const clear = (): void => {
    for (const line of lines.values()) {
      group.remove(line);
    }
    for (const { geometry } of parts.values()) {
      geometry.dispose();
    }
    parts = new Map();
    lines = new Map();
    followers.clear();
    moved.clear();
    lost.clear();
  };

  const show = (next: BrepTablePack): void => {
    clear();
    pack = next;
    const { table } = next;
    const sources = new Map<number, Readonly<{ geometry: BufferGeometry; segments: Uint32Array }>>();
    const drawn: number[] = [];
    const geometries: BufferGeometry[] = [];
    for (const { instance, part } of drawnInstancesOf(table)) {
      if (!sources.has(part)) {
        const edges = table.words(part, 'edges');
        const segments = new Uint32Array(edges.length / edgeRecordWords + 1);
        for (let edge = 0; edge + 1 < segments.length; edge++) {
          segments[edge + 1] = segments[edge]! + Math.max(edges[edge * edgeRecordWords + 3]! - 1, 0);
        }
        const positions = new Float32Array(segments.at(-1)! * segmentFloats);
        for (let edge = 0; edge + 1 < segments.length; edge++) {
          writeSegments(positions, segments[edge]!, committedPoints(part, edge));
        }
        sources.set(part, {
          geometry: new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)),
          segments,
        });
      }
      const { geometry, segments } = sources.get(part)!;
      if (segments.at(-1)! > 0) {
        drawn.push(instance);
        geometries.push(geometry);
      }
    }
    for (const [index, line] of fatLinesOf(geometries).entries()) {
      const instance = drawn[index]!;
      const { part } = table.header.instances[instance]!;
      line.name = 'TauBrepTableEdge';
      line.matrixAutoUpdate = false;
      lines.set(instance, line);
      const attribute = line.geometry.getAttribute('instanceStart') as InterleavedBufferAttribute;
      parts.set(part, {
        geometry: line.geometry,
        positions: attribute.data.array as Float32Array,
        segments: sources.get(part)!.segments,
      });
      place(instance);
      group.add(line);
    }
  };
  show(initial);

  /** Uploads the segments of some edges of a part, and moves the bounds the lines are culled by. */
  const upload = ({ geometry, segments }: PartLines, edges: Iterable<number>): void => {
    const { data } = geometry.getAttribute('instanceStart') as InterleavedBufferAttribute;
    const buffer = data as InstancedInterleavedBuffer;
    let [first, last] = [Infinity, 0];
    for (const edge of edges) {
      first = Math.min(first, segments[edge]!);
      last = Math.max(last, segments[edge + 1]!);
    }
    if (last > first) {
      buffer.addUpdateRange(first * segmentFloats, (last - first) * segmentFloats);
      buffer.needsUpdate = true;
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
  };

  const followFaces = (faces: BrepTableMoved['faces']): void => {
    const byPart = new Map<number, number[]>();
    for (const [part, face] of faces) {
      byPart.set(part, [...(byPart.get(part) ?? []), face]);
    }
    const drawn = drawnBrepTable(pack);
    for (const [part, changed] of byPart) {
      const partLines = parts.get(part);
      if (partLines === undefined) {
        continue;
      }
      const follower = followers.get(part) ?? createBrepTableEdgeFollower(pack.table, part);
      followers.set(part, follower);
      const edges = follower.edgesOf(changed);
      const lostHere = lost.get(part) ?? new Set();
      lost.set(part, lostHere);
      for (const [edge, points] of follower.pointsOf(drawn, edges)) {
        const [first, end] = [partLines.segments[edge]!, partLines.segments[edge + 1]!];
        if (points === undefined) {
          // An edge left where it was would be a line off the model.
          partLines.positions.fill(0, first * segmentFloats, end * segmentFloats);
          lostHere.add(edge);
        } else {
          writeSegments(partLines.positions, first, points);
        }
      }
      upload(partLines, edges);
      moved.set(part, new Set([...(moved.get(part) ?? []), ...edges]));
    }
  };

  const restore = (): void => {
    for (const [part, edges] of moved) {
      const partLines = parts.get(part)!;
      for (const edge of edges) {
        writeSegments(partLines.positions, partLines.segments[edge]!, committedPoints(part, edge));
      }
      upload(partLines, edges);
    }
    moved.clear();
    lost.clear();
  };

  const toClip = new Matrix4();
  const toView = new Matrix4();
  const surfaceView = new Vector3();

  return {
    group,
    show,
    follow: ({ faces, instances, isCommitted }) => {
      if (isCommitted) {
        restore();
      } else {
        followFaces(faces);
      }
      for (const instance of instances) {
        place(instance);
      }
    },
    present: (stateOf) => {
      for (const [instance, line] of lines) {
        const { visible, emphasis } = stateOf(instance);
        line.visible = visible;
        setGltfFatLineEmphasis(line, emphasis);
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
      let nearest: BrepTableEdgeHit | undefined;
      for (const [instance, line] of lines) {
        if (!line.visible) {
          continue;
        }
        const { part } = pack.table.header.instances[instance]!;
        const { positions, segments } = parts.get(part)!;
        const records = pack.table.words(part, 'edges');
        toView.multiplyMatrices(camera.matrixWorldInverse, line.matrixWorld);
        toClip.multiplyMatrices(camera.projectionMatrix, toView);
        const c = toClip.elements;
        const v = toView.elements;
        const sag = (pack.table.header.tolerance.edge?.linear ?? 0) * toView.getMaxScaleOnAxis();
        for (let edge = 0; edge + 1 < segments.length; edge++) {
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
            const t = squared === 0 ? 0 : Math.min(Math.max(-(x0 * dx + y0 * dy) / squared, 0), 1);
            const distance = Math.hypot(x0 + dx * t, y0 + dy * t);
            if (distance > pickRadius || distance >= (nearest?.distance ?? Infinity)) {
              continue;
            }
            // Depth is linear in 1/w along the screen.
            const edgeDepth = isPerspective ? 1 / ((1 - t) / aDepth + t / bDepth) : aDepth * (1 - t) + bDepth * t;
            if (edgeDepth <= farthest) {
              nearest = { instance, part, edge, distance };
            }
          }
        }
      }
      return nearest;
    },
    lostEdges: () => [...lost.values()].reduce((sum, edges) => sum + edges.size, 0),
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
