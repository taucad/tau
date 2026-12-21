import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AdditiveBlending,
  BoxGeometry,
  Group,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  Vector3,
} from 'three';
import type { Object3D } from 'three';
import { electricalNetIdSchema, electricalPadIdSchema, electricalPourIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { tauElectricalExtension } from '@taucad/types/constants';
import { readGltfElectrical } from '#graphics/metadata/electrical-manifest.js';
import { electricalDocumentText } from '#graphics/metadata/electrical-manifest.test-utils.js';
import { electricalSelectionRect } from '#graphics/metadata/electrical-selection-bounds.js';
import {
  createElectricalBoardFrame,
  electricalBoardPointAt,
  electricalBoardToWorld,
  electricalCandidatesAt,
  isElectricalBoardObject,
} from '#graphics/three/electrical-board-frame.js';
import type { ElectricalBoardFrame } from '#graphics/three/electrical-board-frame.js';
import { createElectricalEmphasisShapes } from '#graphics/three/electrical-emphasis-geometry.js';
import {
  createElectricalEmphasisMaterial,
  createElectricalEmphasisMeshes,
  electricalEmphasisLayerNudge,
  electricalEmphasisLayers,
  electricalEmphasisNudge,
  electricalEmphasisWorldMatrix,
  electricalHoverSource,
  placeElectricalEmphasisMeshes,
} from '#graphics/three/react/electrical-emphasis-overlay.jsx';

/** A producer's binding that turns the board's normal to the node's +Y: board (x, y, z) is node (-x, z, y). */
const yUpBinding = [-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

/**
 * Admits the fixture document as a GLB carrying it would, with a binding of board:0 to node 0.
 *
 * @param boards - The extension's `boards` member.
 * @returns The admitted document.
 */
const bindingOfNode0 = { 'board:0': { node: 0, matrix: yUpBinding } } as const;

const admitWithBinding = (boards: unknown = bindingOfNode0): TauElectricalPayload => {
  const bin = new TextEncoder().encode(electricalDocumentText());
  const document = readGltfElectrical({
    json: {
      bufferViews: [{ byteOffset: 0, byteLength: bin.byteLength }],
      extensions: { [tauElectricalExtension]: { schemaVersion: 1, payloadBufferView: 0, boards } },
    },
    bin,
  });
  if (document === undefined) {
    throw new Error('The fixture was not admitted.');
  }
  return document;
};

/**
 * A loaded scene as the producer writes it: a millimetre-to-metre wrapper over the board node, whose mesh is the
 * 20 x 20 x 1.6 mm board slab, and a part box beside it.
 *
 * @returns The scene, its board node and mesh, the part and the loader's associations.
 */
const loadedScene = (): Readonly<{
  scene: Group;
  node: Group;
  slab: Mesh;
  part: Mesh;
  associations: Map<Object3D, { nodes?: number }>;
}> => {
  const scene = new Group();
  const wrapper = new Group();
  wrapper.scale.setScalar(0.001);
  const node = new Group();
  // Node space is Y-up: the slab is 1.6 mm along Y.
  const slab = new Mesh(new BoxGeometry(20, 1.6, 20));
  const part = new Mesh(new BoxGeometry(2, 2, 2));
  node.add(slab);
  wrapper.add(node, part);
  scene.add(wrapper);
  scene.updateWorldMatrix(true, true);
  return { scene, node, slab, part, associations: new Map([[node, { nodes: 0 }]]) };
};

const frameOf = (document: TauElectricalPayload): Readonly<{ frame: ElectricalBoardFrame; part: Mesh; slab: Mesh }> => {
  const { scene, associations, part, slab } = loadedScene();
  const frame = createElectricalBoardFrame({ document, scene, associations });
  if (frame === undefined) {
    throw new Error('No board frame.');
  }
  return { frame, part, slab };
};

/** A board point in world space. */
const worldAt = (frame: ElectricalBoardFrame, [x, y, z]: readonly [number, number, number]): Vector3 =>
  new Vector3(x, y, z).applyMatrix4(electricalBoardToWorld(frame, new Matrix4()));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createElectricalBoardFrame', () => {
  it('should find the bound node and measure the slab through the binding', () => {
    const { frame } = frameOf(admitWithBinding());

    expect(frame.board.id).toBe('board:0');
    expect(frame.top).toBeCloseTo(0.8);
    expect(frame.bottom).toBeCloseTo(-0.8);
  });

  it('should give no frame when the document carries no binding for its board', () => {
    const document = admitWithBinding({ 'board:0': { node: 0, matrix: [1, 2, 3] } });
    const { scene, associations } = loadedScene();

    expect(createElectricalBoardFrame({ document, scene, associations })).toBeUndefined();
  });

  it('should give no frame when the bound node is not in the scene', () => {
    const document = admitWithBinding({ 'board:0': { node: 7, matrix: yUpBinding } });
    const { scene, associations } = loadedScene();

    expect(createElectricalBoardFrame({ document, scene, associations })).toBeUndefined();
  });

  it('should count the slab as the board and a part as not', () => {
    const { frame, slab, part } = frameOf(admitWithBinding());

    expect(isElectricalBoardObject(frame, slab)).toBe(true);
    expect(isElectricalBoardObject(frame, part)).toBe(false);
  });
});

describe('electricalBoardPointAt', () => {
  it('should map a world point on the top face back to board millimetres', () => {
    const { frame } = frameOf(admitWithBinding());
    const at = electricalBoardPointAt(frame, worldAt(frame, [-1, 0, 0.8]));

    expect(at.face).toBe('top');
    expect(at.point[0]).toBeCloseTo(-1);
    expect(at.point[1]).toBeCloseTo(0);
    expect(at.millimetersPerWorldUnit).toBeCloseTo(1000);
  });

  it('should read the bottom face from the point height', () => {
    const { frame } = frameOf(admitWithBinding());

    expect(electricalBoardPointAt(frame, worldAt(frame, [0, -5, -0.8])).face).toBe('bottom');
  });

  it('should read a point on the edge wall as the edge', () => {
    const { frame } = frameOf(admitWithBinding());

    expect(electricalBoardPointAt(frame, worldAt(frame, [10, 0, 0])).face).toBe('edge');
  });
});

describe('electricalCandidatesAt', () => {
  it('should resolve a top pad to its part and pad', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const candidates = electricalCandidatesAt({
      document,
      board: frame.board,
      point: [-1, 0],
      side: 'top',
      tolerance: 0,
    });

    expect(candidates[0]).toStrictEqual({ componentId: 'component:u1', featureId: 'pad:u1.1' });
  });

  it('should resolve the bottom side to the pour there, not the top copper', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);

    expect(
      electricalCandidatesAt({ document, board: frame.board, point: [-1, -5], side: 'bottom', tolerance: 0 }),
    ).toStrictEqual([{ featureId: 'pour:0' }]);
    expect(
      electricalCandidatesAt({ document, board: frame.board, point: [-1, -5], side: 'top', tolerance: 0 }),
    ).toStrictEqual([]);
  });

  it('should order copper before the pour under it', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const candidates = electricalCandidatesAt({
      document,
      board: frame.board,
      point: [3, 5],
      side: 'bottom',
      tolerance: 0,
    });

    expect(candidates.map(({ featureId }) => featureId)).toStrictEqual(['via:0']);
  });
});

describe('createElectricalEmphasisShapes', () => {
  it('should draw a net on each face its copper reaches', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);
    const gnd = shapes.nets([electricalNetIdSchema.parse('net:GND')]);

    // Pad, trace and via on top; via and pour on the bottom.
    expect(gnd.top.length).toBeGreaterThan(0);
    expect(gnd.bottom.length).toBeGreaterThan(0);
    expect(gnd.top.length % 6).toBe(0);
    expect(gnd.bottom.length % 6).toBe(0);
  });

  it('should draw a top-only pad on the top face alone and a through pad on both', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);

    expect(shapes.feature(electricalPadIdSchema.parse('pad:u1.1')).bottom).toStrictEqual([]);
    // A square pad is its outline's two triangles.
    expect(shapes.feature(electricalPadIdSchema.parse('pad:u1.1')).top).toHaveLength(12);
    expect(shapes.feature(electricalPadIdSchema.parse('pad:j1.1')).top.length).toBeGreaterThan(0);
    expect(shapes.feature(electricalPadIdSchema.parse('pad:j1.1')).bottom.length).toBeGreaterThan(0);
  });

  it('should draw nothing for an unknown feature or net', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);

    expect(shapes.feature(undefined)).toStrictEqual({ top: [], bottom: [] });
    expect(shapes.nets([electricalNetIdSchema.parse('net:nothing')])).toStrictEqual({ top: [], bottom: [] });
  });
});

describe('board hover emphasis', () => {
  const pour = electricalPourIdSchema.parse('pour:0');
  const none = { highlightedNetIds: [], selectedFeatureId: undefined, hoveredFeatureId: undefined };

  it('should draw a hovered feature as a faint additive glow, under the outline the parts take', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);
    const materials = Object.fromEntries(
      electricalEmphasisLayers.map((layer) => [layer, createElectricalEmphasisMaterial(layer)]),
    ) as Record<(typeof electricalEmphasisLayers)[number], ReturnType<typeof createElectricalEmphasisMaterial>>;

    const meshes = createElectricalEmphasisMeshes({
      shapes,
      frame,
      state: { ...none, hoveredFeatureId: pour },
      materials,
    });

    expect(meshes.map(({ name }) => name)).toStrictEqual(['tau-electrical-emphasis-hover']);
    expect(materials.hover.blending).toBe(AdditiveBlending);
    expect(materials.hover.opacity).toBeLessThan(0.25);
  });

  it("should give the outline the hovered copper's shape on the face it lies on", () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);

    const source = electricalHoverSource({ shapes, frame, state: { ...none, hoveredFeatureId: pour } });
    const geometry = source?.geometry;
    geometry?.computeBoundingBox();

    // The pour is bottom copper: every vertex lies just below the board's bottom face.
    expect(geometry?.boundingBox?.max.z).toBeLessThan(frame.bottom);
  });

  it('should outline nothing while nothing is hovered, or while the hovered feature is the selected one', () => {
    const document = admitWithBinding();
    const { frame } = frameOf(document);
    const shapes = createElectricalEmphasisShapes(document, frame.board);

    expect(electricalHoverSource({ shapes, frame, state: none })).toBeUndefined();
    expect(
      electricalHoverSource({ shapes, frame, state: { ...none, hoveredFeatureId: pour, selectedFeatureId: pour } }),
    ).toBeUndefined();
  });
});

describe('electricalSelectionRect', () => {
  it('should frame a small pad with the smallest framed box about its centre', () => {
    const document = admitWithBinding();

    expect(
      electricalSelectionRect(document, { componentIds: [], featureId: electricalPadIdSchema.parse('pad:u1.1') }),
    ).toStrictEqual([-4, -3, 2, 3]);
  });

  it('should cover a whole pour', () => {
    const document = admitWithBinding();

    expect(
      electricalSelectionRect(document, { componentIds: [], featureId: electricalPourIdSchema.parse('pour:0') }),
    ).toStrictEqual([-9, -9, 9, -2]);
  });

  it('should give nothing when nothing selected is on the board', () => {
    const document = admitWithBinding();

    expect(
      electricalSelectionRect(document, { componentIds: ['component:none'], featureId: undefined }),
    ).toBeUndefined();
  });
});

describe('electricalEmphasisWorldMatrix', () => {
  it.each([
    ['perspective', new PerspectiveCamera(40, 1, 0.001, 10)],
    ['orthographic', new OrthographicCamera(-0.05, 0.05, 0.05, -0.05, 0.001, 10)],
  ] as const)('should keep each tint on its pixel and draw it nearer the %s camera', (_kind, camera) => {
    const { frame } = frameOf(admitWithBinding());
    camera.position.set(0.03, 0.08, 0.04);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const board = new Vector3(-1, 0, 0.8);
    const plain = board.clone().applyMatrix4(electricalBoardToWorld(frame, new Matrix4()));
    const nudged = board.clone().applyMatrix4(electricalEmphasisWorldMatrix({ frame, camera, target: new Matrix4() }));
    const project = (point: Vector3): Vector3 => point.clone().project(camera);

    expect(project(nudged).x).toBeCloseTo(project(plain).x, 9);
    expect(project(nudged).y).toBeCloseTo(project(plain).y, 9);
    const before = plain.distanceTo(camera.position);
    const after = nudged.distanceTo(camera.position);
    expect(after).toBeLessThan(before);
    expect(before - after).toBeLessThan(before * electricalEmphasisNudge * 1.5);
  });

  it('should give the dim the base nudge and each earlier tint a step more, ending at 0.0026 for hover', () => {
    expect(electricalEmphasisLayers.map((_, order) => electricalEmphasisLayerNudge(order))).toEqual([
      expect.closeTo(0.0026, 12),
      expect.closeTo(0.0024, 12),
      expect.closeTo(0.0022, 12),
      expect.closeTo(electricalEmphasisNudge, 12),
    ]);
  });

  it.each([
    ['perspective', new PerspectiveCamera(40, 1, 0.001, 10)],
    ['orthographic', new OrthographicCamera(-0.05, 0.05, 0.05, -0.05, 0.001, 10)],
  ] as const)(
    'should draw each tint nearer the %s camera than the tint drawn after it, on the same pixel',
    (_kind, camera) => {
      const { frame } = frameOf(admitWithBinding());
      camera.position.set(0.03, 0.08, 0.04);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld();
      const board = new Vector3(-1, 0, 0.8);
      const plain = board.clone().applyMatrix4(electricalBoardToWorld(frame, new Matrix4()));
      const distance = plain.distanceTo(camera.position);
      const placed = electricalEmphasisLayers.map((_, order) =>
        board.clone().applyMatrix4(electricalEmphasisWorldMatrix({ frame, camera, target: new Matrix4(), order })),
      );
      const project = (point: Vector3): Vector3 => point.clone().project(camera);

      for (const [order, point] of placed.entries()) {
        expect(project(point).x).toBeCloseTo(project(plain).x, 9);
        expect(project(point).y).toBeCloseTo(project(plain).y, 9);
        // Pulled toward the camera by the tint's own nudge of the camera's distance, give or take the board's tilt.
        expect((distance - point.distanceTo(camera.position)) / distance).toBeCloseTo(
          electricalEmphasisLayerNudge(order),
          3,
        );
      }
      const depths = placed.map((point) => point.distanceTo(camera.position));
      expect(depths[0]).toBeLessThan(depths[1]!);
      expect(depths[1]).toBeLessThan(depths[2]!);
      expect(depths[2]).toBeLessThan(depths[3]!);
      // The default is the last drawn tint's.
      expect(electricalEmphasisWorldMatrix({ frame, camera, target: new Matrix4() }).elements).toEqual(
        electricalEmphasisWorldMatrix({ frame, camera, target: new Matrix4(), order: 3 }).elements,
      );
    },
  );

  it('should place each mesh by its drawing order and keep it through a world update', () => {
    const { frame } = frameOf(admitWithBinding());
    const camera = new PerspectiveCamera(40, 1, 0.001, 10);
    camera.position.set(0.03, 0.08, 0.04);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const group = new Group();
    const meshes = [0, 3].map((order) => {
      const mesh = new Mesh(new BoxGeometry(1, 1, 1));
      mesh.renderOrder = order;
      return mesh;
    });
    group.add(...meshes);

    placeElectricalEmphasisMeshes({ frame, camera, meshes: group.children });
    group.updateMatrixWorld(true);

    for (const mesh of meshes) {
      expect(mesh.matrixAutoUpdate).toBe(false);
      expect(mesh.matrixWorldAutoUpdate).toBe(false);
      expect(mesh.matrixWorld.elements).toEqual(
        electricalEmphasisWorldMatrix({ frame, camera, target: new Matrix4(), order: mesh.renderOrder }).elements,
      );
      mesh.geometry.dispose();
    }
  });
});
