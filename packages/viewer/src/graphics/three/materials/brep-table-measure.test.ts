import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { partWordsOf, readFaceTable, writeFaceTable } from '@taucad/brep-table-core';
import type { FaceTable, Transform } from '@taucad/brep-table-core';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import {
  buildGltfComponentManifest,
  buildGltfMeasurementFeatures,
  parseGltfBytes,
} from '#graphics/metadata/gltf-component-manifest.js';
import { finishSteps } from '#graphics/three/materials/brep-table-grids.js';
import { shellPoints } from '#graphics/three/materials/brep-table-measure-inside.js';
import { readBrepPartShape } from '#graphics/three/materials/brep-table-measure-shape.js';
import { readTrim } from '#graphics/three/materials/brep-table-measure-trims.js';
import type { ShapePiece } from '#graphics/three/materials/brep-table-measure-shape.js';
import { nearestBodySteps } from '#graphics/three/materials/brep-table-measure-bodies.js';
import type { BodyFaces } from '#graphics/three/materials/brep-table-measure-bodies.js';
import { nearestSteps, placeShape } from '#graphics/three/materials/brep-table-measure-solve.js';
import type { MeasuredShape } from '#graphics/three/materials/brep-table-measure-solve.js';
import { createBrepTableMeasure } from '#graphics/three/materials/brep-table-measure.js';
import type { BrepTableMeasure } from '#graphics/three/materials/brep-table-measure.js';
import {
  findMeasurementTargets,
  getLineMeasurementFeatures,
  getMeasurementSource,
  getMeshMeasurementFeatures,
  measureFeature,
  measurementSurfacesOf,
  measureTargetPair,
} from '#graphics/three/utils/measurement-features.js';
import type {
  EdgeFeature,
  FeatureMeasurement,
  MeasurementCarrier,
  MeasurementTarget,
  MeshFeature,
  MeshFeatureGraph,
} from '#graphics/three/utils/measurement-features.js';

const pathOf = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const bytesOf = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(pathOf(path))));
const bench = '../../../bench/brep-gh/fixtures/';

const tableOf = (path: string): FaceTable => {
  const read = readFaceTable(bytesOf(path));
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

type Placement = Readonly<{ part: number; transform: Transform }>;
/** The transform that moves a part. */
const at = (x: number, y: number, z: number): Transform => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z];

/** A table of the same parts, put somewhere else, those named in `open` no solids to the kernel. */
const rewritten = (table: FaceTable, instances: readonly Placement[], open: readonly string[] = []): FaceTable => {
  // A record is several words, so there are at least as many as before.
  const materialCount = table.words(-1, 'materials').length;
  const written = writeFaceTable({
    build: { kernel: 'test', kernelVersion: '1', extractor: 'test', extractorVersion: '1' },
    parts: table.header.parts.map(({ name, componentId, selector }, part) => ({
      name,
      componentId,
      selector,
      closed: !open.includes(name),
      material: 0,
      sections: {
        faces: table.words(part, 'faces'),
        surfaces: table.words(part, 'surfaces'),
        loops: table.words(part, 'loops'),
        curves: table.words(part, 'curves'),
        trimPoles: table.floats(part, 'trimPoles'),
        edges: table.words(part, 'edges'),
        edgePoints: table.floats(part, 'edgePoints'),
      },
      tolerance: { surfaceFit: 0, trimApproximation: 0 },
    })),
    edgeTolerance: table.header.tolerance.edge ?? undefined,
    instances,
    materials: Array.from({ length: materialCount }, () => ({
      authored: true,
      colour: [0.7, 0.7, 0.7],
      opacity: 1,
      roughness: 0.5,
      metallic: 0,
    })),
  });
  const read = written.ok ? readFaceTable(written.value) : written;
  if (!read.ok) {
    throw new Error(read.issues[0].message);
  }
  return read.value;
};

/** The scene's group draws table millimetres in metres. */
const millimetre = 0.001;

type Shown = Readonly<{
  table: FaceTable;
  measure: BrepTableMeasure;
  root: THREE.Group;
  carrierOf: (part: number) => MeasurementCarrier;
}>;

const show = async (table: FaceTable): Promise<Shown> => {
  const { componentIds } = createBrepTableComponents(table, { sourceFile: 'main.ts' });
  const measure = createBrepTableMeasure(table, componentIds);
  const root = new THREE.Group();
  root.scale.setScalar(millimetre);
  root.add(...measure.carriers.values());
  root.updateMatrixWorld(true);
  await Promise.all(
    [...measure.carriers.values()].map(async (carrier) => getMeasurementSource(carrier)!.prepare(carrier)),
  );
  return {
    table,
    measure,
    root,
    carrierOf: (part) => measure.carriers.get(table.header.instances.findIndex((instance) => instance.part === part))!,
  };
};

type Kind = 'face' | 'edge' | 'body';

const graphOf = (carrier: MeasurementCarrier): MeshFeatureGraph => getMeasurementSource(carrier)!.graph(carrier)!;

const targetOf = (
  sourceMesh: MeasurementCarrier,
  feature: MeshFeature | undefined,
  kind: MeasurementTarget['kind'],
): MeasurementTarget => {
  if (feature === undefined) {
    throw new Error('There is no such feature.');
  }
  sourceMesh.updateWorldMatrix(true, false);
  const localPosition = feature.kind === 'face' ? feature.centroid : feature.points[0]!;
  return {
    id: feature.id,
    featureId: feature.id,
    kind,
    position: localPosition.clone().applyMatrix4(sourceMesh.matrixWorld),
    localPosition,
    evidence: feature.evidence,
    distancePx: 0,
    label: '',
    feature,
    sourceMesh,
    revision: '',
  };
};

const featureOf = (graph: MeshFeatureGraph, kind: Kind, index: number): MeshFeature | undefined =>
  graph.features.find(
    (feature) =>
      feature.kind === kind &&
      (kind === 'body' || feature.id.endsWith(kind === 'face' ? `:face:${index}` : `:edge:${index}:0`)),
  );

const tableTarget = (shown: Shown, part: number, [kind, index]: readonly [Kind, number]): MeasurementTarget => {
  const carrier = shown.carrierOf(part);
  return targetOf(carrier, featureOf(graphOf(carrier), kind, index), kind);
};

const find = (
  measured: readonly FeatureMeasurement[],
  operation: FeatureMeasurement['operation'],
): FeatureMeasurement => {
  const found = measured.find((candidate) => candidate.operation === operation);
  if (found === undefined) {
    throw new Error(`There is no ${operation}.`);
  }
  return found;
};

type KernelPair = [Kind, number, number, Kind, number, number, number];
type Kernel = Readonly<{
  parts: ReadonlyArray<
    Readonly<{
      name: string;
      faces: ReadonlyArray<Readonly<{ kind: string; centroid: [number, number, number]; radius?: number }>>;
      edges: ReadonlyArray<Readonly<{ kind: string; length: number; closed: boolean; radius?: number }>>;
      extents: readonly number[];
    }>
  >;
  pairs: readonly KernelPair[];
}>;

/** What two answers are apart, against the largest a table says it is off by, in millimetres. */
type Row = Readonly<{ what: string; apart: number; stated: number }>;
const uncovered = (rows: readonly Row[]): readonly Row[] => rows.filter(({ apart, stated }) => !(apart <= stated));

describe('against the kernel, on the shapes a table can hold', () => {
  // The Replicad model in the file, measured by OpenCascade as its table and its mesh were made.
  const kernel = JSON.parse(readFileSync(pathOf('fixtures/measured-shapes.kernel.json'), 'utf8')) as Kernel;
  let shown: Shown;
  let mesh: ReadonlyArray<Readonly<{ surface: THREE.Mesh; line: THREE.LineSegments }>>;

  /** The pole of the ball is an edge of the kernel with no length. */
  const isPole = (part: number, kind: Kind, index: number): boolean =>
    kind === 'edge' && kernel.parts[part]!.edges[index]!.length < 1e-6;
  /** The parts of the same build's GLB, as the mesh view puts them before the tool. */
  const meshParts = (): typeof mesh => {
    const glb = bytesOf('fixtures/measured-shapes.glb.gz');
    const manifest = buildGltfComponentManifest(glb, { sourceFile: 'main.ts' });
    const features = [...buildGltfMeasurementFeatures(glb, manifest).values()];
    const { json, bin } = parseGltfBytes(glb);
    const valuesOf = (index: number): Float32Array | Uint32Array | Uint16Array => {
      const { bufferView, byteOffset = 0, count, componentType } = json.accessors![index]!;
      const at = (json.bufferViews![bufferView!]!.byteOffset ?? 0) + byteOffset;
      if (componentType === 5126) {
        return new Float32Array(bin.slice(at, at + count * 12).buffer);
      }
      return componentType === 5125
        ? new Uint32Array(bin.slice(at, at + count * 4).buffer)
        : new Uint16Array(bin.slice(at, at + count * 2).buffer);
    };
    return kernel.parts.map(({ name }) => {
      const drawn = features.filter(({ componentId }) => manifest.nodesById[componentId]?.name === name);
      const geometryOf = (kind: 'surface' | 'line'): Readonly<{ geometry: THREE.BufferGeometry; feature: unknown }> => {
        const feature = drawn.find((candidate) => candidate.kind === kind)!;
        const primitive = json.meshes![feature.primitive.meshIndex]!.primitives![feature.primitive.primitiveIndex]!;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(valuesOf(primitive.attributes!['POSITION']!), 3));
        if (primitive.indices !== undefined) {
          geometry.setIndex(new THREE.BufferAttribute(valuesOf(primitive.indices), 1));
        }
        return { geometry, feature };
      };
      const [faces, edges] = [geometryOf('surface'), geometryOf('line')];
      const [surface, line] = [new THREE.Mesh(faces.geometry), new THREE.LineSegments(edges.geometry)];
      surface.userData['measurementFeatures'] = faces.feature;
      line.userData['measurementFeatures'] = edges.feature;
      return { surface, line };
    });
  };
  const meshTarget = (part: number, [kind, index]: readonly [Kind, number]): MeasurementTarget => {
    const { surface, line } = mesh[part]!;
    return kind === 'edge'
      ? targetOf(line, featureOf(getLineMeasurementFeatures(line), kind, index), kind)
      : targetOf(surface, featureOf(getMeshMeasurementFeatures(surface), kind, index), kind);
  };

  beforeAll(async () => {
    shown = await show(tableOf('fixtures/measured-shapes.table.bin.gz'));
    mesh = meshParts();
  });

  it('names the faces and edges as the mesh view does', () => {
    for (const [part] of kernel.parts.entries()) {
      // The mesh view has a line of no length for the ball's pole; a table has no polyline of a point.
      const idsOf = (features: readonly MeshFeature[], kind: Kind): readonly string[] =>
        features
          .flatMap((feature) =>
            feature.kind === kind &&
            feature.id.startsWith('topology:') &&
            !(feature.kind === 'edge' && feature.length < 1e-9)
              ? [feature.id]
              : [],
          )
          .toSorted();
      const { features } = graphOf(shown.carrierOf(part));
      const { surface, line } = mesh[part]!;
      expect(idsOf(features, 'face')).toEqual(idsOf(getMeshMeasurementFeatures(surface).features, 'face'));
      expect(idsOf(features, 'edge')).toEqual(idsOf(getLineMeasurementFeatures(line).features, 'edge'));
    }
  });

  it('measures every edge, radius, centroid and extent to within what it states', () => {
    const rows: Row[] = [];
    const kinds = new Set<string>();
    for (const [part, { name, faces, edges, extents }] of kernel.parts.entries()) {
      for (const [index, { kind, centroid, radius }] of faces.entries()) {
        const target = tableTarget(shown, part, ['face', index]);
        kinds.add(kind);
        const what = `${name} face ${index} (${kind})`;
        const middle: MeasurementTarget = { ...target, kind: 'centroid' };
        rows.push({
          what: `${what} centroid`,
          apart: target.position
            .clone()
            .divideScalar(millimetre)
            .distanceTo(new THREE.Vector3(...centroid)),
          // The distance between two of it states its error twice.
          stated: find(measureTargetPair(middle, middle), 'distance').error! / millimetre / 2,
        });
        if (radius === undefined) {
          expect(measureFeature(target, target.sourceMesh)).toEqual([]);
        } else {
          const { value, error } = find(measureFeature(target, target.sourceMesh), 'radius');
          rows.push({
            what: `${what} radius`,
            apart: Math.abs(value / millimetre - radius),
            stated: error! / millimetre,
          });
        }
      }
      for (const [index, { kind, length, radius, closed }] of [...edges.entries()].filter(
        ([place]) => !isPole(part, 'edge', place),
      )) {
        const target = tableTarget(shown, part, ['edge', index]);
        kinds.add(kind === 'CIRCLE' && !closed ? 'ARC' : kind);
        const measured = measureFeature(target, target.sourceMesh);
        for (const [operation, want] of [
          ['length', length],
          ['radius', radius],
        ] as const) {
          if (want !== undefined) {
            const { value, error } = find(measured, operation);
            const apart = Math.abs(value / millimetre - want);
            rows.push({ what: `${name} edge ${index} (${kind}) ${operation}`, apart, stated: error! / millimetre });
          }
        }
      }
      const body = tableTarget(shown, part, ['body', 0]);
      for (const [axis, { value, error }] of measureFeature(body, body.sourceMesh).entries()) {
        const apart = Math.abs(value / millimetre - extents[axis]!);
        rows.push({ what: `${name} extent ${axis}`, apart, stated: error! / millimetre });
      }
    }
    expect(uncovered(rows)).toEqual([]);
    expect(Math.max(...rows.map(({ apart }) => apart))).toBeLessThan(5e-5);
    expect(
      Math.min(...rows.filter(({ what }) => !what.endsWith('centroid')).map(({ stated }) => stated)),
    ).toBeGreaterThanOrEqual(shown.table.header.tolerance.trimApproximation);
    expect([...kinds].toSorted()).toEqual([
      'ARC',
      'BEZIER_CURVE',
      'BSPLINE_CURVE',
      'BSPLINE_SURFACE',
      'CIRCLE',
      'CONE',
      'CYLINDRE',
      'ELLIPSE',
      'EXTRUSION_SURFACE',
      'LINE',
      'PLANE',
      'SPHERE',
      'TORUS',
    ]);
  });

  it('measures the distance of every pair of faces and edges to within what it states', () => {
    const rows = kernel.pairs.flatMap(([kindA, partA, indexA, kindB, partB, indexB, want]): Row[] => {
      if (kindA === 'body' || isPole(partA, kindA, indexA) || isPole(partB, kindB, indexB)) {
        return [];
      }
      const pair = [tableTarget(shown, partA, [kindA, indexA]), tableTarget(shown, partB, [kindB, indexB])] as const;
      const { value, error, witnesses } = find(measureTargetPair(...pair), 'minimum-distance');
      expect(witnesses[0]!.distanceTo(witnesses[1]!)).toBeCloseTo(value, 12);
      return [
        {
          what: `${kernel.parts[partA]!.name} ${kindA} ${indexA} to ${kernel.parts[partB]!.name} ${kindB} ${indexB}`,
          apart: Math.abs(value / millimetre - want),
          stated: error! / millimetre,
        },
      ];
    });
    expect(rows.length).toBeGreaterThan(350);
    expect(uncovered(rows)).toEqual([]);
    expect(Math.max(...rows.map(({ apart }) => apart))).toBeLessThan(5e-5);
    // No length states less than the table does of any.
    expect(Math.min(...rows.map(({ stated }) => stated))).toBeGreaterThanOrEqual(
      shown.table.header.tolerance.trimApproximation,
    );
  });

  it('measures two bodies from the records alone', async () => {
    const rows = await Promise.all(
      kernel.pairs
        .filter(([kind, partA, _a, _kind, partB]) => kind === 'body' && partB - partA === 1)
        .map(async ([, partA, _a, _kind, partB, _b, want]): Promise<Row> => {
          const [a, b] = [shown.carrierOf(partA), shown.carrierOf(partB)];
          const { value, error } = (await getMeasurementSource(a)!.measureBodies(a, b))!;
          const what = `${kernel.parts[partA]!.name} to ${kernel.parts[partB]!.name}`;
          return { what, apart: Math.abs(value / millimetre - want), stated: error / millimetre };
        }),
    );
    expect(rows).toHaveLength(6);
    expect(uncovered(rows)).toEqual([]);
  });

  it('answers as the mesh view does, up to how far its triangles and polylines cut the shape', () => {
    const rows: Row[] = [];
    for (const [part, { name, edges }] of kernel.parts.entries()) {
      for (const [index] of [...edges.entries()].filter(([index]) => !isPole(part, 'edge', index))) {
        const [exact, drawn] = [tableTarget(shown, part, ['edge', index]), meshTarget(part, ['edge', index])].map(
          (target) => find(measureFeature(target, target.sourceMesh), 'length').value,
        );
        rows.push({ what: `${name} edge ${index}`, apart: Math.abs(exact! - drawn!) / exact!, stated: 2e-3 });
      }
    }
    for (const [kindA, partA, indexA, kindB, partB, indexB] of kernel.pairs) {
      if (partB - partA > 1 || kindA === 'body' || isPole(partA, kindA, indexA) || isPole(partB, kindB, indexB)) {
        continue;
      }
      const drawn = measureTargetPair(meshTarget(partA, [kindA, indexA]), meshTarget(partB, [kindB, indexB])).find(
        ({ operation }) => operation === 'minimum-distance',
      );
      // The mesh view gives up on faces of many triangles.
      if (drawn !== undefined) {
        const pair = [tableTarget(shown, partA, [kindA, indexA]), tableTarget(shown, partB, [kindB, indexB])] as const;
        const apart = Math.abs(find(measureTargetPair(...pair), 'minimum-distance').value - drawn.value) / millimetre;
        rows.push({ what: `${kindA} ${partA}:${indexA} to ${kindB} ${partB}:${indexB}`, apart, stated: 0.05 });
      }
    }
    expect(rows.length).toBeGreaterThan(150);
    expect(uncovered(rows)).toEqual([]);
  });

  it('measures the angle and the spacing of planes, and the angle of straight edges', () => {
    const block = kernel.parts.findIndex(({ name }) => name === 'block');
    const planes = kernel.parts[block]!.faces.flatMap(({ kind }, index) => (kind === 'PLANE' ? [index] : []));
    const [first, second] = planes.map((index) => tableTarget(shown, block, ['face', index]));
    expect(find(measureTargetPair(first!, second!), 'angle').value).toBeCloseTo(Math.PI / 2, 12);
    const [below, above] = planes.slice(-2).map((index) => tableTarget(shown, block, ['face', index]));
    expect(find(measureTargetPair(below!, above!), 'plane-spacing').value / millimetre).toBeCloseTo(20, 9);
    expect(find(measureTargetPair(below!, above!), 'angle').value).toBe(0);
    const lines = kernel.parts[block]!.edges.flatMap(({ kind }, index) => (kind === 'LINE' ? [index] : []));
    const angles = lines
      .slice(1)
      .map((index) =>
        find(
          measureTargetPair(tableTarget(shown, block, ['edge', lines[0]!]), tableTarget(shown, block, ['edge', index])),
          'angle',
        ),
      )
      .map(({ value }) => Math.abs(Math.cos(value)));
    expect(angles.every((cosine) => cosine < 1e-7 || cosine > 1 - 1e-7)).toBe(true);
  });

  it('puts a target on the curve, not on the polyline it was found on', () => {
    const frustum = kernel.parts.findIndex(({ name }) => name === 'frustum');
    const carrier = shown.carrierOf(frustum);
    const camera = new THREE.OrthographicCamera(-0.02, 0.02, 0.02, -0.02, 0.01, 1);
    camera.position.set(0.05, 0, 0.2);
    camera.lookAt(0.05, 0, 0);
    camera.updateMatrixWorld();
    const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 800 });
    const base = kernel.parts[frustum]!.edges.findIndex(({ radius }) => Math.abs((radius ?? 0) - 10) < 1e-6);
    // A little inside the rim, halfway between two points of its polyline.
    const targets = findMeasurementTargets(graphOf(carrier), {
      mesh: carrier,
      camera,
      canvas,
      mousePos: new THREE.Vector2(0.4985 * Math.cos(0.1), 0.4985 * Math.sin(0.1)),
      snapDistancePx: 6,
      filter: 'edge',
    });
    const rim = targets.find(({ kind, featureId }) => kind === 'edge' && featureId.endsWith(`:edge:${base}:0`))!;
    expect(rim.label).toBe('CAD edge');
    expect(rim.evidence).toBe('cad');
    const [x, y] = [rim.position.x - 0.05, rim.position.y];
    expect(Math.hypot(x, y) / millimetre).toBeCloseTo(10, 5);
  });

  it('meets the faces in view with a ray, and none that is hidden or cut away', () => {
    const block = kernel.parts.findIndex(({ name }) => name === 'block');
    const carrier = shown.carrierOf(block);
    const [surface] = measurementSurfacesOf([...shown.measure.carriers.values()]);
    const down = new THREE.Raycaster(new THREE.Vector3(0.012, 0, 1), new THREE.Vector3(0, 0, -1));
    const top = surface!.pick(down)!;
    expect(top.object).toBe(carrier);
    expect(top.point.z / millimetre).toBeCloseTo(20, 9);
    expect(featureOf(graphOf(carrier), 'face', top.faceIndex)).toMatchObject({ planar: true });
    expect(surface!.pick(down, ({ z }) => z < 0.01)!.point.z).toBeCloseTo(0, 9);
    down.far = 0.5;
    expect(surface!.pick(down)).toBeUndefined();
    down.far = Infinity;
    expect(surface!.pick(down, undefined, 0.97)).toBeUndefined();
    expect(surface!.pick(down, undefined, 0.99)?.faceIndex).toBe(top.faceIndex);
    shown.measure.present((instance) => shown.measure.carriers.get(instance) !== carrier, true);
    expect(surface!.pick(down)).toBeUndefined();
    shown.measure.present(() => true, false);
    expect(surface!.pick(down)).toBeUndefined();
    shown.measure.present(() => true, true);
    expect(surface!.pick(down)).toBeDefined();
  });

  it('has the solid a cap is drawn on where a cut opens it, by the face the ray leaves it by', () => {
    const carrier = shown.carrierOf(kernel.parts.findIndex(({ name }) => name === 'block'));
    const [surface] = measurementSurfacesOf([...shown.measure.carriers.values()]);
    const down = new THREE.Raycaster(new THREE.Vector3(0.012, 0, 1), new THREE.Vector3(0, 0, -1));
    const inside = surface!.solidAt(down, 0.99)!;
    expect(inside.object).toBe(carrier);
    expect(inside.point.z).toBeCloseTo(0.01, 9);
    expect(inside.faceIndex).toBe(surface!.pick(down, ({ z }) => z < 0.01)!.faceIndex);
    expect(surface!.solidAt(down, 0.97)).toBeUndefined();
    shown.measure.present((instance) => shown.measure.carriers.get(instance) !== carrier, true);
    expect(surface!.solidAt(down, 0.99)).toBeUndefined();
    shown.measure.present(() => true, true);
  });
});

describe('on the bench models', () => {
  type Pick = Readonly<{
    part: number;
    face: number;
    from: readonly [number, number, number];
    point: readonly [number, number, number];
  }>;
  // Spike S7: where OpenCascade's ray met each model at two pixels, a point further along each ray, and the radius of a face.
  const cases: ReadonlyArray<
    Readonly<{
      name: string;
      picks: readonly [Pick, Pick];
      distance: number;
      radius: readonly [number, number, number];
    }>
  > = [
    {
      name: 'gridfinity-box',
      picks: [
        {
          part: 0,
          face: 107,
          from: [386.6462243877448, 206.31128436159185, 213.57878964041277],
          point: [-35.45556885482614, 20.75, 20.195527987594616],
        },
        {
          part: 0,
          face: 69,
          from: [332.48245404022515, 318.09233171943316, 256.3815468363994],
          point: [41.75, -13.923877312850394, 21.3498955475158],
        },
      ],
      distance: 84.64224828398227,
      radius: [0, 68, 4],
    },
    {
      name: 'drinking-glass',
      picks: [
        {
          part: 0,
          face: 0,
          from: [406.49643265219646, 275.27801211498553, 320.242187628632],
          point: [1.8282896257879884, 45.67973280426352, 137.13477609891285],
        },
        {
          part: 0,
          face: 6,
          from: [352.584019545299, 246.1850677567156, 295.1854662759945],
          point: [-39.787230182773555, -20.367033476118905, 137.0880921194599],
        },
      ],
      distance: 78.06426201807186,
      radius: [0, 1, 40],
    },
    {
      name: 'helical-gear',
      picks: [
        {
          part: 0,
          face: 5,
          from: [369.59500759486673, 244.7494741391917, 194.9537596067561],
          point: [-20.18497059556644, -7.228238942696336, 9.000000000000007],
        },
        {
          part: 0,
          face: 51,
          from: [398.50647650241336, 222.6506537926818, 245.96515594812337],
          point: [5.955128877494147, 24.054559597109495, 8.345647388486753],
        },
      ],
      distance: 40.77188323199916,
      radius: [0, 199, 7],
    },
    {
      name: 'six-axis-arm',
      picks: [
        {
          part: 0,
          face: 11,
          from: [360.8775966852365, 286.9436568406497, 350.7109743456009],
          point: [-3.963723242073911, 79.90174527543343, 78.6366129494578],
        },
        {
          part: 3,
          face: 4,
          from: [390.4599111634585, 231.1474697585256, 563.5039910349709],
          point: [8.448085246387564, -14.454742530632075, 354.3473077131679],
        },
      ],
      distance: 291.67376808368994,
      radius: [0, 11, 80],
    },
  ];

  it.each(cases)('$name: a distance and a radius as the kernel has them', async ({ name, picks, distance, radius }) => {
    const shown = await show(tableOf(`${bench}${name}.table.bin.gz`));
    const [surface] = measurementSurfacesOf([...shown.measure.carriers.values()]);
    const targets = picks.map(({ part, face, from, point }) => {
      const [end, start] = [point, from].map((at) => new THREE.Vector3(...at).multiplyScalar(millimetre));
      const hit = surface!.pick(new THREE.Raycaster(start, end!.clone().sub(start!).normalize()))!;
      expect([
        shown.table.header.instances[[...shown.measure.carriers.values()].indexOf(hit.object)]!.part,
        hit.faceIndex,
      ]).toEqual([part, face]);
      const target = targetOf(hit.object, graphOf(hit.object).features.at(-1), 'surface');
      return { ...target, position: hit.point, localPosition: hit.object.worldToLocal(hit.point.clone()) };
    });
    const { value, error } = find(measureTargetPair(targets[0]!, targets[1]!), 'distance');
    expect(Math.abs(value / millimetre - distance)).toBeLessThanOrEqual(error! / millimetre);
    expect(Math.abs(value / millimetre - distance)).toBeLessThan(1e-5);
    const [part, face, want] = radius;
    const round = tableTarget(shown, part, ['face', face]);
    const measured = find(measureFeature(round, round.sourceMesh), 'radius');
    expect(Math.abs(measured.value / millimetre - want)).toBeLessThanOrEqual(measured.error! / millimetre);
  });

  it('measures repeated parts where their instances are', async () => {
    const glass = tableOf(`${bench}drinking-glass.table.bin.gz`);
    // The second is turned a quarter about x and moved: its columns, then its origin. The third is ten times as large.
    const table = rewritten(glass, [
      { part: 0, transform: at(0, 0, 0) },
      { part: 0, transform: [1, 0, 0, 0, 0, 1, 0, -1, 0, 300, 0, 0] },
      { part: 0, transform: [10, 0, 0, 0, 10, 0, 0, 0, 10, 0, 3000, 0] },
    ]);
    const shown = await show(table);
    const [first, second, large] = [...shown.measure.carriers.values()].map((carrier) =>
      targetOf(carrier, featureOf(graphOf(carrier), 'edge', 0), 'edge'),
    );
    expect(first!.featureId).not.toBe(second!.featureId);
    const { x, y, z } = first!.position;
    expect(second!.position.distanceTo(new THREE.Vector3(x + 0.3, -z, y))).toBeLessThan(1e-9);
    const [longA, longB] = [first!, second!].map((target) => find(measureFeature(target, target.sourceMesh), 'length'));
    expect(longA!.value).toBeCloseTo(longB!.value, 12);
    // The curves are no further apart than the points of their polylines, and no nearer than those cut the curves by.
    const [pointsA, pointsB] = [first!, second!].map(({ feature, sourceMesh }) =>
      (feature as EdgeFeature).points.map((point) => point.clone().applyMatrix4(sourceMesh.matrixWorld)),
    );
    const nearest = Math.min(...pointsA!.flatMap((point) => pointsB!.map((other) => point.distanceTo(other))));
    const apart = find(measureTargetPair(first!, second!), 'minimum-distance').value;
    expect(apart).toBeLessThanOrEqual(nearest);
    expect(apart).toBeGreaterThan(nearest - 0.002);
    // What a length may be off by grows with its instance.
    for (const operation of ['distance', 'minimum-distance'] as const) {
      const [near, far] = [second!, large!].map((other) => find(measureTargetPair(first!, other), operation).error!);
      expect(far! / near!).toBeCloseTo(11 / 2, 9);
    }
  });
});

describe('two bodies, one in or around the other', () => {
  const nested = tableOf('fixtures/nested-bodies.table.bin.gz');
  const { pairs } = JSON.parse(readFileSync(pathOf('fixtures/nested-bodies.kernel.json'), 'utf8')) as Readonly<{
    pairs: ReadonlyArray<readonly [string, string, number]>;
  }>;
  const partOf = (name: string): number => nested.header.parts.findIndex((part) => part.name === name);
  const between = async (shown: Shown, [a, b]: readonly [string, string], signal?: AbortSignal) => {
    const [first, second] = [shown.carrierOf(partOf(a)), shown.carrierOf(partOf(b))];
    return getMeasurementSource(first)!.measureBodies(first, second, signal);
  };
  let shown: Shown;
  beforeAll(async () => {
    shown = await show(nested);
  });

  it.each(pairs)('%s and %s are apart as the kernel has them', async (a, b, want) => {
    const orders = [between(shown, [a, b]), between(shown, [b, a])];
    for (const measured of await Promise.all(orders)) {
      const { value, error } = measured!;
      expect(Math.abs(value - want * millimetre)).toBeLessThanOrEqual(error);
      expect(error / millimetre).toBeLessThan(1e-4);
    }
  });

  it('counts every crossing on the way, however many bodies lie there', async () => {
    const [cube, crate] = [partOf('core'), partOf('crate')];
    const line = Array.from(
      { length: 70 },
      (_, index): Placement => ({
        part: cube,
        transform: at(0, 0, 100 + 21 * index),
      }),
    );
    const [first, last] = [
      { part: cube, transform: at(0, 0, 0) },
      { part: crate, transform: at(-60, 60, 3000) },
    ];
    const { measure } = await show(rewritten(nested, [first, last, ...line]));
    const [a, b] = [...measure.carriers.values()];
    const { value, error } = (await getMeasurementSource(a!)!.measureBodies(a!, b!))!;
    expect(Math.abs(value / millimetre - 2980)).toBeLessThanOrEqual(error / millimetre);
    // A ray through all of them, with all but the last hidden, then cut away.
    const [surface] = measurementSurfacesOf([...measure.carriers.values()]);
    const up = new THREE.Raycaster(new THREE.Vector3(0.001, 0.061, -1), new THREE.Vector3(0, 0, 1));
    measure.present((instance) => instance === 1, true);
    expect(surface!.pick(up)?.object).toBe(b);
    measure.present(() => true, true);
    expect(surface!.pick(up, ({ z }) => z > 2.9)?.object).toBe(b);
  });

  it('has no answer where an open part may hold the other, and one where it cannot', async () => {
    const placed = nested.header.instances.map(({ part }): Placement => ({ part, transform: at(0, 0, 0) }));
    const open = await show(rewritten(nested, placed, ['core', 'plate']));
    expect(await between(open, ['core', 'inCore'])).toBeUndefined();
    expect((await between(open, ['plate', 'pin']))!.value / millimetre).toBeCloseTo(1, 4);
    // A cut through an open part draws no cap, so none of it is there to measure.
    const down = new THREE.Raycaster(new THREE.Vector3(0.0011, 0.0613, 1), new THREE.Vector3(0, 0, -1));
    const core = nested.header.parts[partOf('core')]!.bounds;
    const closed = await show(rewritten(nested, placed));
    for (const { measure } of [closed, open]) {
      const [surface] = measurementSurfacesOf([...measure.carriers.values()]);
      measure.present((instance) => placed[instance]!.part === partOf('core'), true);
      const held = surface!.solidAt(down, 1 - ((core[2] + core[5]) / 2 + 0.0017) * millimetre);
      expect(held === undefined).toBe(measure === open.measure);
    }
  });

  it('has a point of each shell, or none when no face of a shell can be read', () => {
    const cube = partOf('core');
    const shape = readBrepPartShape(nested, cube);
    for (let unread = 0; unread < shape.faceCount; unread++) {
      const facePieces = (face: number) => (face === unread ? [] : shape.facePieces(face));
      expect(shellPoints(nested, cube, { ...shape, facePieces })).toHaveLength(1);
    }
    expect(shellPoints(nested, cube, { ...shape, facePieces: () => [] })).toBeUndefined();
  });

  it('lets go of a finished job', async () => {
    const { signal } = new AbortController();
    const [added, removed] = [vi.spyOn(signal, 'addEventListener'), vi.spyOn(signal, 'removeEventListener')];
    expect(await between(shown, ['plate', 'pin'], signal)).toBeDefined();
    expect(added).toHaveBeenCalledOnce();
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0]![1]);
    expect(await between(shown, ['plate', 'pin'], AbortSignal.abort())).toBeUndefined();
  });

  it('reads the few faces that can be nearest, one a step', () => {
    const point = (x: number): MeasuredShape =>
      placeShape([
        {
          low: [],
          high: [],
          at: () => ({ point: [x, 0, 0], partials: [] }),
          holds: () => true,
          seeds: () => [[]],
          ball: () => ({ center: [x, 0, 0], radius: 0 }),
          fastest: () => [],
        },
      ]);
    const read: number[] = [];
    const row = (from: number): BodyFaces => ({
      boxes: Array.from({ length: 5000 }, (_, face) => [from + face, 0, 0, from + face, 0, 0] as const),
      *read(face) {
        read.push(face);
        yield;
        return point(from + face);
      },
    });
    const steps = nearestBodySteps(row(0), row(6000), 0);
    let [step, most] = [steps.next(), 0];
    while (step.done !== true) {
      const before = read.length;
      step = steps.next();
      most = Math.max(most, read.length - before);
    }
    expect(step.value?.distance).toBe(1001);
    expect(read).toEqual([4999, 0]);
    expect(most).toBe(1);
    // A face that cannot be read could be the nearest.
    const unread: BodyFaces = {
      boxes: row(6000).boxes,
      *read() {
        yield;
        return placeShape([]);
      },
    };
    expect(finishSteps(nearestBodySteps(row(0), unread, 0))).toBeUndefined();
  });

  it('does not take a patch the trims leave nothing of for the shape', () => {
    const patch = (x: number, isHeld: boolean): ShapePiece => ({
      low: [0, 0],
      high: [1, 1],
      at: ([u, v]) => ({
        point: [x, u!, v!],
        partials: [
          [0, 1, 0],
          [0, 0, 1],
        ],
      }),
      holds: () => isHeld,
      seeds: () => [[0.5, 0.5]],
      ball: () => ({ center: [x, 0.5, 0.5], radius: Math.SQRT1_2 }),
      fastest: () => [1, 1],
    });
    const [near, far] = [placeShape([patch(0, true)]), placeShape([patch(1, false), patch(50, true)])];
    expect(finishSteps(nearestSteps(near, far))?.distance).toBe(50);
  });

  it('searches no piece that is farther away all along, however long it is', () => {
    const searched = new Set<number>();
    /** A rod of a metre: a ball around it reaches all the others. */
    const rod = (x: number): ShapePiece => ({
      low: [0],
      high: [1],
      at: ([t]) => ({ point: [x, 0, 1000 * t!], partials: [[0, 0, 1000]] }),
      holds() {
        searched.add(x);
        return true;
      },
      seeds: () => Array.from({ length: 17 }, (_, index) => [index / 16]),
      ball: () => ({ center: [x, 0, 500], radius: 500 }),
      fastest: () => [1000],
    });
    const one = placeShape([rod(0)]);
    const others = placeShape([rod(100), ...Array.from({ length: 50 }, (_, index) => rod(200 + index))]);
    searched.clear();
    expect(finishSteps(nearestSteps(one, others))?.distance).toBe(100);
    expect([...searched].toSorted((a, b) => a - b)).toEqual([0, 100]);
  });

  /** The axes of a frame are 32-bit floats, a hair longer or shorter than one; the search allows for it. */
  const roundedUp = 1 + 1e-6;

  it('knows how fast a point can go on every face and trim', () => {
    // What rules a pair out rests on it: one place where a piece is faster could hide the nearest point.
    const faster: string[] = [];
    const isFaster = ({ low, high, at: place, fastest }: ShapePiece): boolean => {
      const speeds = fastest();
      return Array.from({ length: 25 }, (_, sample) => {
        const shares = low.length === 1 ? [sample / 24] : [(sample % 5) / 4, Math.floor(sample / 5) / 4];
        return place(low.map((from, axis) => from + (high[axis]! - from) * shares[axis]!));
      }).some(({ partials }) => partials.some((partial, axis) => Math.hypot(...partial) > speeds[axis]! * roundedUp));
    };
    const check = (table: FaceTable, name: string): void => {
      for (const [part] of table.header.parts.entries()) {
        const shape = readBrepPartShape(table, part);
        for (let face = 0; face < shape.faceCount; face++) {
          if (shape.facePieces(face).some((piece) => isFaster(piece))) {
            faster.push(`${name} part ${part} face ${face}`);
          }
        }
      }
    };
    check(tableOf('fixtures/measured-shapes.table.bin.gz'), 'measured-shapes');
    check(tableOf('fixtures/nested-bodies.table.bin.gz'), 'nested-bodies');
    check(tableOf(`${bench}bottle.table.bin.gz`), 'bottle');
    expect(faster).toEqual([]);
  });

  it('knows it of a patch of uneven weights', () => {
    const shape = readBrepPartShape(tableOf(`${bench}bottle.table.bin.gz`), 0);
    const { patches } = shape.surface(28) as unknown as { patches: ReadonlyArray<{ poles: Float64Array }> };
    for (const { poles } of patches) {
      poles.set(poles.map((value, index) => value * (Math.floor(index / 4) % 3 === 1 ? 12 : 1)));
    }
    for (const { low, high, at: place, fastest } of shape.facePieces(28).filter((piece) => piece.low.length === 2)) {
      const speeds = fastest();
      for (let sample = 0; sample < 2500; sample++) {
        const [u, v] = [(sample % 50) / 49, Math.floor(sample / 50) / 49];
        const { partials } = place([low[0]! + (high[0]! - low[0]!) * u, low[1]! + (high[1]! - low[1]!) * v]);
        expect(Math.hypot(...partials[0]!)).toBeLessThanOrEqual(speeds[0]! * roundedUp);
        expect(Math.hypot(...partials[1]!)).toBeLessThanOrEqual(speeds[1]! * roundedUp);
      }
    }
  });
});

describe('an edge of the table', () => {
  let arm: Shown;
  beforeAll(async () => {
    arm = await show(tableOf(`${bench}six-axis-arm.table.bin.gz`));
  });

  it('has every trim it runs along, also one a neighbour is as near to', () => {
    // A trim of 1.76 mm at the end of this edge is within the polyline's deflection of the next edge too.
    const target = tableTarget(arm, 5, ['edge', 5]);
    const { value, error } = find(measureFeature(target, target.sourceMesh), 'length');
    expect(value / millimetre).toBeCloseTo(91.525, 2);
    expect(error! / millimetre).toBeLessThan(0.02);
  });

  it('is no shorter than the polyline through its points', () => {
    const short = [...arm.measure.carriers.values()].flatMap((carrier) =>
      graphOf(carrier).features.flatMap((feature) => {
        if (feature.kind !== 'edge') {
          return [];
        }
        const { value, error } = find(measureFeature(targetOf(carrier, feature, 'edge'), carrier), 'length');
        const points = feature.closed ? [...feature.points, feature.points[0]!] : feature.points;
        const polyline = points.slice(1).reduce((sum, point, index) => sum + point.distanceTo(points[index]!), 0);
        return value + error! < polyline * millimetre ? [feature.id] : [];
      }),
    );
    expect(short).toEqual([]);
  });

  it('is nothing to measure when no trim says where it runs', () => {
    // Two lines in the middle of a plane face, beside no other.
    const graph = graphOf(arm.carrierOf(7));
    expect(featureOf(graph, 'edge', 16)).toBeDefined();
    expect(featureOf(graph, 'edge', 17)).toBeUndefined();
    expect(featureOf(graph, 'edge', 18)).toBeUndefined();
  });

  it('has its middle where both halves are as long', () => {
    const edge = tableTarget(arm, 5, ['edge', 5]);
    const { points, length } = edge.feature as EdgeFeature;
    const middle = getMeasurementSource(edge.sourceMesh)!.refine({ ...edge, kind: 'midpoint' }).localPosition;
    const aparts = points.map((point) => point.distanceTo(middle));
    const nearest = aparts.indexOf(Math.min(...aparts));
    const alongTo = (end: number): number =>
      points.slice(1, end + 1).reduce((sum, point, index) => sum + point.distanceTo(points[index]!), 0);
    const apart = points[nearest]!.distanceTo(middle);
    expect(Math.abs(alongTo(nearest) - length / 2)).toBeLessThan(apart + 0.1);
  });
});

it('spaces no planes that are out of parallel', async () => {
  const nested = tableOf('fixtures/nested-bodies.table.bin.gz');
  const cube = nested.header.parts.findIndex(({ name }) => name === 'core');
  const [cos, sin] = [Math.cos(0.01), Math.sin(0.01)];
  const { measure } = await show(
    rewritten(nested, [
      { part: cube, transform: at(0, 0, 0) },
      { part: cube, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 40] },
      { part: cube, transform: [1, 0, 0, 0, cos, sin, 0, -sin, cos, 0, 0, 40] },
    ]),
  );
  const [first, level, tilted] = [...measure.carriers.values()].map((carrier) => {
    const top = graphOf(carrier).features.find(
      (feature) => feature.kind === 'face' && Math.abs(feature.normal.z) > 0.9,
    );
    return targetOf(carrier, top, 'face');
  });
  expect(find(measureTargetPair(first!, level!), 'plane-spacing').value / millimetre).toBeCloseTo(40, 9);
  expect(measureTargetPair(first!, tilted!).map(({ operation }) => operation)).not.toContain('plane-spacing');
});

describe('a trim across patches', () => {
  /** A straight trim of the bottle that runs along `u` over all four patches of its face. */
  const [face, index] = [28, 148];
  /** A fresh reading, whose patches a test can change. */
  const bottle = (table = tableOf(`${bench}bottle.table.bin.gz`)) => {
    const shape = readBrepPartShape(table, 0);
    const { patches } = shape.surface(face) as unknown as {
      patches: ReadonlyArray<{ box: number[]; poles: Float64Array }>;
    };
    return { shape, patches };
  };

  it('has its length where the speed jumps between them', () => {
    const { shape, patches } = bottle();
    // Every other patch twice as large: the trim speeds up and slows down at once.
    for (const { poles } of patches.filter((_, place) => place % 2 === 1)) {
      poles.set(poles.map((value, at) => (at % 4 === 3 ? value : 2 * value)));
    }
    const { at } = shape.curve(face, index)!;
    const samples = 100_000;
    let dense = 0;
    for (let sample = 0; sample < samples; sample++) {
      dense += Math.hypot(...at([(sample + 0.5) / samples]).partials[0]!) / samples;
    }
    expect(Math.abs(shape.curveLength(face, index).value - dense)).toBeLessThan(2e-3);
  });

  it('has its length where it only dips into the next patch', () => {
    const table = tableOf(`${bench}bottle.table.bin.gz`);
    const [u0, u1, v0, v1] = bottle(table).patches[0]!.box as [number, number, number, number];
    // An arc past the first cut for a four-hundredth of its way, between two of its samples.
    const [radius, sweep, middle] = [Math.min(u1 - u0, v1 - v0) / 4, 6, 0.1027];
    const over = radius * (1 - Math.cos(sweep * 0.0012));
    table.words(0, 'curves')[index * 8] = 1;
    table.floats(0, 'curves').set([u1 + over - radius, (v0 + v1) / 2, radius, -sweep * middle, sweep], index * 8 + 1);
    const { shape, patches } = bottle(table);
    const { poles } = patches[1]!;
    poles.set(poles.map((value, at) => (at % 4 === 3 ? value : 10_000 * value)));
    const { at } = shape.curve(face, index)!;
    const samples = 200_000;
    let dense = 0;
    for (let sample = 0; sample < samples; sample++) {
      dense += Math.hypot(...at([(sample + 0.5) / samples]).partials[0]!) / samples;
    }
    // Which patch holds the cut itself is settled to 1e-7 of `u`, which patches this far apart in size show.
    expect(Math.abs(shape.curveLength(face, index).value / dense - 1)).toBeLessThan(0.01);
  });

  it('has its length where a patch is far narrower than the points of a run are apart', () => {
    const want = bottle().shape.curveLength(face, index).value;
    const { shape, patches } = bottle();
    const cuts = [...new Set(patches.flatMap(({ box }) => [box[0]!, box[1]!]))].toSorted((a, b) => a - b);
    // The second patch keeps its shape over a ten-thousandth of its parameters.
    const moved = cuts[2]! - (cuts[2]! - cuts[1]!) / 10_000;
    for (const { box } of patches) {
      box.splice(0, 2, ...box.slice(0, 2).map((side) => (side === cuts[1] ? moved : side)));
    }
    expect(want).toBeGreaterThan(1);
    expect(Math.abs(shape.curveLength(face, index).value - want)).toBeLessThan(1e-6);
  });
});

it('bounds a trim that leaves its samples between two of them', () => {
  const table = tableOf(`${bench}bottle.table.bin.gz`);
  const shape = readBrepPartShape(table, 0);
  const [face, index] = [28, 148];
  const { patches } = shape.surface(face) as unknown as {
    patches: ReadonlyArray<{ box: number[]; poles: Float64Array }>;
  };
  // The second patch a ten-thousandth as wide, and in the middle a metre away.
  const cuts = [...new Set(patches.flatMap(({ box }) => [box[0]!, box[1]!]))].toSorted((a, b) => a - b);
  const moved = cuts[2]! - (cuts[2]! - cuts[1]!) / 10_000;
  for (const { box } of patches) {
    box.splice(0, 2, ...box.slice(0, 2).map((side) => (side === cuts[1] ? moved : side)));
  }
  const { poles } = patches.find(({ box }) => box[0] === moved)!;
  poles.set(poles.map((value, at) => (at % 4 === 2 && at > 4 && at < poles.length - 4 ? value + 1000 : value)));
  const piece = shape.curve(face, index)!;
  const { center, radius } = piece.ball();
  const { at } = readTrim(partWordsOf(table, 0), index);
  let outside = 0;
  for (let sample = 0; sample <= 200; sample++) {
    // Along `u` the trim is straight: the places over the second patch.
    const [from, to] = [at(0).u, at(1).u];
    const t = (moved + ((cuts[2]! - moved) * sample) / 200 - from) / (to - from);
    outside = Math.max(
      outside,
      Math.hypot(...piece.at([t]).point.map((value, axis) => value - center[axis]!)) - radius,
    );
  }
  expect(outside).toBeLessThanOrEqual(1e-9);
});

it('measures nothing of a face whose weights hide most of it between two samples', async () => {
  // A single patch with every middle weight 1e12 times the others: nearly all of its way is in a millionth of its range.
  const table = tableOf(`${bench}bottle.table.bin.gz`);
  const read = () => readBrepPartShape(table, 0);
  const [face, index] = [28, 148];
  expect(read().curveLength(face, index).value).toBeGreaterThan(1);
  const uneven = read();
  const { patches } = uneven.surface(face) as unknown as { patches: ReadonlyArray<{ poles: Float64Array }> };
  const { poles } = patches[0]!;
  for (let axis = 4; axis < 8; axis++) {
    poles[axis]! *= 1e12;
  }
  expect(uneven.curve(face, index)).toBeUndefined();
  expect(uneven.curveLength(face, index).value).toBe(0);
  expect(uneven.facePieces(face)).toEqual([]);
  expect(finishSteps(uneven.centroidSteps(face, 0))).toBeUndefined();
});

describe('while the features are not ready', () => {
  it('answers a wait with nothing when the table goes away', async () => {
    const table = tableOf(`${bench}gridfinity-box.table.bin.gz`);
    const { componentIds } = createBrepTableComponents(table, { sourceFile: 'main.ts' });
    // Every slice is over at once, and none is resumed.
    let time = 0;
    const now = (): number => {
      time += 100;
      return time;
    };
    const measure = createBrepTableMeasure(table, componentIds, { now, later: () => () => undefined });
    const waits = [...measure.carriers.values()].map(async (carrier) =>
      getMeasurementSource(carrier)!.prepare(carrier),
    );
    const [carrier] = measure.carriers.values();
    expect(getMeasurementSource(carrier!)!.graph(carrier!)).toBeUndefined();
    measure.dispose();
    expect(await Promise.all(waits)).toEqual(waits.map(() => undefined));
  });

  it('answers once the parts are read, and nothing for a table that went away', async () => {
    const table = tableOf(`${bench}gridfinity-box.table.bin.gz`);
    const { componentIds } = createBrepTableComponents(table, { sourceFile: 'main.ts' });
    const resumes: Array<() => void> = [];
    let time = 0;
    const clock = {
      now() {
        time += 5;
        return time;
      },
      later(resume: () => void) {
        resumes.push(resume);
        return () => {
          resumes.length = 0;
        };
      },
    };
    const measure = createBrepTableMeasure(table, componentIds, clock);
    const [carrier] = measure.carriers.values();
    const source = getMeasurementSource(carrier!)!;
    const ready = source.prepare(carrier!);
    expect(source.graph(carrier!)).toBeUndefined();
    while (source.graph(carrier!) === undefined) {
      resumes.at(-1)!();
    }
    expect(await ready).toBe(source.graph(carrier!));
    measure.dispose();
    expect(await source.prepare(carrier!)).toBeUndefined();
  });
});
