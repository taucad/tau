import { createHash } from 'node:crypto';
import { useLayoutEffect } from 'react';
import type { RenderFrame } from '@taucad/spatial';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Box3, Raycaster, Vector3 } from 'three';
import type {
  BufferAttribute,
  BufferGeometry,
  Group,
  InterleavedBufferAttribute,
  Material,
  Mesh,
  Object3D,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { createGltfMeshPresentationHarness } from '#graphics/three/react/gltf-mesh.test-utils.jsx';
import { getModelEmphasisSet } from '#graphics/three/materials/model-emphasis-registry.js';
import { raycastFirstVisibleMeshHit } from '#graphics/three/utils/bvh-raycast.js';
import { getMeshMeasurementFeatures } from '#graphics/three/utils/measurement-features.js';
import { getModelComponentOwner } from '#graphics/three/utils/model-component-owner.js';
import { collectSectionSurfaceSources } from '#graphics/three/utils/section-surface-topology.js';
import { buildReuseGlb, createRandom, editReuseModel } from '#graphics/three/utils/gltf-geometry-reuse.test-utils.js';
import type { ReuseModel } from '#graphics/three/utils/gltf-geometry-reuse.test-utils.js';

const mocks = vi.hoisted(() => {
  const sceneBounds = { min: [-20, -10, -5], max: [20, 10, 5] };
  const selectedComponentIds: string[] = [];
  return {
    noHoveredComponentIds: [] as readonly string[],
    camera: { name: 'perspective' },
    cameraRig: {
      actorRef: {
        getSnapshot: () => ({ context: { view: { bounds: sceneBounds } } }),
        send: vi.fn(),
      },
      perspectiveCamera: { name: 'perspective', coordinateSystem: undefined, updateProjectionMatrix: vi.fn() },
      orthographicCamera: { name: 'orthographic', coordinateSystem: undefined, updateProjectionMatrix: vi.fn() },
    },
    graphicsActor: {
      send: vi.fn(),
      getSnapshot: () => ({
        context: {
          cameraRef: { getSnapshot: () => ({ matches: () => false }) },
          modelPointerClickSuppressionReasons: [],
          suppressNextModelPointerClick: false,
          // The host reads the section barrier from graphics as it prepares.
          isSectionViewActive: mocks.sectionView.isActive,
          viewerHoverSuppressionReasons: [] as string[],
        },
      }),
    },
    gl: Object.create(null) as {
      compileAsync?: ReturnType<typeof vi.fn>;
      coordinateSystem?: number;
    },
    frameCallback: undefined as (() => void) | undefined,
    invalidate: vi.fn(),
    size: { height: 768, width: 1024 },
    rootScene: { name: 'viewport-lighting-scene' },
    modelUnit: {
      focusedComponentId: undefined as string | undefined,
      hiddenComponentIds: [] as string[],
      hoveredComponentId: undefined,
      isolatedComponentIds: [],
      manifest: undefined,
      opacityByComponentId: {},
      selectedComponentIds,
    },
    renderFrame: {
      anchorFrameId: 'tau:root',
      originMeters: [0, 0, 0] as [number, number, number],
      metersPerRenderUnit: 1,
    },
    sectionView: { isActive: false },
  };
});

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: () => void) => {
    mocks.frameCallback = callback;
  },
  useThree: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      camera: mocks.camera,
      controls: undefined,
      gl: mocks.gl,
      invalidate: mocks.invalidate,
      scene: mocks.rootScene,
      size: mocks.size,
    };
    return selector ? selector(state) : state;
  },
}));

vi.mock('#graphics/three/three-graphics-backend-context.jsx', () => ({
  useThreeGraphicsBackend: () => 'webgl',
}));

vi.mock('#hooks/use-graphics.jsx', () => ({
  useCameraRig: () => mocks.cameraRig,
  useGraphics: () => harness.graphics,
  useGraphicsSelector: () => false,
  useRenderFrame: () => mocks.renderFrame,
  useRenderFrameRetarget: (handler: (frame: RenderFrame) => void) => {
    useLayoutEffect(() => {
      handler(mocks.renderFrame);
    }, [handler, mocks.renderFrame]);
  },
  useModelInteractionRef: () => mocks.graphicsActor,
  useModelInteractionSelector: (selector: (state: { context: Record<string, unknown> }) => unknown) =>
    selector({ context: {} }),
  // No kinematics unit hovers a component; one stable list keeps the model's visual state unchanged.
  useKinematicsSelector: () => mocks.noHoveredComponentIds,
}));

vi.mock('#machines/model-interaction.machine.js', () => ({
  deriveModelInteractionUnitId: ({ geometryHash }: { geometryHash?: string }) => `unit:${geometryHash ?? ''}`,
  getModelInteractionUnitState: () => mocks.modelUnit,
}));

vi.mock('#graphics/three/use-section-view.js', () => ({
  resolveSectionViewRaycastClip: () => undefined,
}));

vi.mock('#graphics/three/react/kinematics-viewer.js', () => {
  const viewer = { attachScene: () => undefined, onPointerDown: () => undefined };
  return { useKinematicsViewer: () => viewer };
});

const { GltfMesh: RealGltfMesh } = await import('#graphics/three/react/gltf-mesh.jsx');
const { deriveModelInteractionUnitId } = await import('#machines/model-interaction.machine.js');
const harness = createGltfMeshPresentationHarness({
  graphicsActor: mocks.graphicsActor,
  GltfMesh: RealGltfMesh,
  deriveUnitId: deriveModelInteractionUnitId,
});
const { GltfMesh } = harness;

type Storage = { readonly array: ArrayBufferView & { readonly byteLength: number }; readonly version: number };
type GeometryObject = Object3D & { geometry: BufferGeometry; material: Material | Material[] };

const storageOf = (attribute: BufferAttribute | InterleavedBufferAttribute): Storage =>
  'data' in attribute ? (attribute.data as unknown as Storage) : (attribute as unknown as Storage);

const storagesOf = (geometry: BufferGeometry): Storage[] =>
  [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])].map((attribute) =>
    storageOf(attribute),
  );

const geometryObjects = (scene: Object3D): GeometryObject[] => {
  const found: GeometryObject[] = [];
  scene.traverse((object) => {
    if ('geometry' in object) {
      found.push(object as GeometryObject);
    }
  });
  return found;
};

/** Both renderers' buffer rule: upload a storage when first drawn or changed, free it with any geometry it belongs to. */
function createBufferLedger() {
  const resident = new Map<Storage, number>();
  const known = new Set<BufferGeometry>();
  return {
    resident,
    known,
    /** Draws the scene and returns the geometry bytes that took. */
    draw(scene: Object3D): number {
      let uploaded = 0;
      for (const { geometry } of geometryObjects(scene)) {
        if (!known.has(geometry)) {
          known.add(geometry);
          const release = (): void => {
            geometry.removeEventListener('dispose', release);
            known.delete(geometry);
            for (const storage of storagesOf(geometry)) {
              resident.delete(storage);
            }
          };
          geometry.addEventListener('dispose', release);
        }
        for (const storage of storagesOf(geometry)) {
          if (resident.get(storage) !== storage.version) {
            resident.set(storage, storage.version);
            uploaded += storage.array.byteLength;
          }
        }
      }
      return uploaded;
    },
  };
}

const describeGeometry = (geometry: BufferGeometry): unknown => ({
  type: geometry.type,
  attributes: Object.fromEntries(
    Object.entries(geometry.attributes).map(([name, attribute]) => [
      name,
      {
        itemSize: attribute.itemSize,
        normalized: attribute.normalized,
        stride: 'data' in attribute ? [attribute.data.stride, attribute.offset] : undefined,
        values: [...(storageOf(attribute).array as unknown as ArrayLike<number> & Iterable<number>)],
      },
    ]),
  ),
  index: geometry.index ? [...geometry.index.array] : undefined,
  groups: structuredClone(geometry.groups),
  drawRange: { ...geometry.drawRange },
  box: geometry.boundingBox?.clone(),
  sphere: geometry.boundingSphere?.clone(),
  userData: structuredClone(geometry.userData),
});

const describeMaterial = (material: Material): unknown => {
  const { uuid: _uuid, ...values } = material.toJSON();
  return values;
};

/** Everything a viewer feature reads from a presented scene, identity aside. */
function describeScene(scene: Object3D): unknown {
  const order = new Map(geometryObjects(scene).map((object, index) => [object as Object3D, index]));
  const objects: unknown[] = [];
  const sharing = new Map<BufferGeometry, number>();
  scene.updateMatrixWorld(true);
  // Reading bounds computes those a geometry lacks, for whichever scene is read first.
  const bounds = new Box3().setFromObject(scene);
  scene.traverse((object) => {
    const drawn = 'geometry' in object ? (object as GeometryObject) : undefined;
    if (drawn && !sharing.has(drawn.geometry)) {
      sharing.set(drawn.geometry, sharing.size);
    }
    const {
      unitId: _unitId,
      modelComponentOwner: _owner,
      measurementFeatures: _features,
      ...userData
    } = object.userData as Record<string, unknown>;
    objects.push({
      type: object.type,
      name: object.name,
      children: object.children.length,
      matrix: object.matrixWorld.toArray(),
      visible: object.visible,
      layers: object.layers.mask,
      renderOrder: object.renderOrder,
      shadows: [object.castShadow, object.receiveShadow],
      component: getModelComponentOwner(object)?.componentId,
      userData: JSON.stringify(userData),
      geometry: drawn && describeGeometry(drawn.geometry),
      geometryIdentity: drawn && sharing.get(drawn.geometry),
      materials: drawn && [drawn.material].flat().map((material) => describeMaterial(material)),
      instances:
        'instanceMatrix' in object
          ? [(object as unknown as { count: number }).count, ...(object.instanceMatrix as BufferAttribute).array]
          : undefined,
    });
  });
  const surfaces = geometryObjects(scene).filter(
    (object) => object.type === 'Mesh' && getModelComponentOwner(object) !== undefined,
  ) as unknown as Mesh[];
  const random = createRandom(99);
  const picks = Array.from({ length: 40 }, () => {
    const raycaster = new Raycaster(new Vector3(random() * 22, random() * 22, 50), new Vector3(0, 0, -1));
    const { hit } = raycastFirstVisibleMeshHit({ raycaster, meshes: surfaces });
    return hit && [order.get(hit.object), hit.faceIndex, hit.point.toArray(), hit.distance];
  });
  const emphasis = getModelEmphasisSet(mocks.rootScene as unknown as Object3D);
  return {
    objects,
    picks,
    bounds,
    features: surfaces.map((mesh) => {
      const {
        revision: _revision,
        geometry: _geometry,
        ...graph
      } = getMeshMeasurementFeatures(mesh) as unknown as Record<string, unknown>;
      return JSON.stringify(graph, (key, value: unknown) => (key === 'revision' || key === 'id' ? undefined : value));
    }),
    selected: emphasis.selected.map((object) => order.get(object)),
  };
}

const describeSection = (scene: Group): unknown =>
  collectSectionSurfaceSources(scene).map(({ source, ...rest }) => ({
    keys: Object.keys(rest),
    closure: JSON.stringify(source.closure, (_key, value: unknown) =>
      ArrayBuffer.isView(value) ? [...(value as unknown as Iterable<number>)] : value,
    ),
    participants: source.participants.length,
  }));

const eventsOf = (type: string): Array<{ revision?: number }> =>
  mocks.graphicsActor.send.mock.calls
    .map((call) => call[0] as { type: string; revision?: number })
    .filter((event) => event.type === type);

const hashOf = (file: Uint8Array<ArrayBuffer>): string => createHash('sha256').update(file).digest('hex');

/** Presents files one after another in one viewer, and hands back each committed scene. */
function openViewer(properties: { enableLines?: boolean; enableMatcap?: boolean } = {}) {
  const parseAsync = vi.spyOn(GLTFLoader.prototype, 'parseAsync');
  let revision = 0;
  let view: ReturnType<typeof render> | undefined;
  const settings = { enableMatcap: false, enableLines: true, ...properties };
  const present = async (file: Uint8Array<ArrayBuffer>, onCommit?: (scene: Object3D) => void): Promise<Group> => {
    revision += 1;
    const element = (
      <GltfMesh gltfFile={file} geometryHash={hashOf(file)} presentationRevision={revision} {...settings} />
    );
    const parses = parseAsync.mock.calls.length;
    if (view) {
      view.rerender(element);
    } else {
      view = render(element);
    }
    await waitFor(() => {
      expect(eventsOf('gltfPresentationCommitted').at(-1)?.revision).toBe(revision);
    });
    expect(parseAsync.mock.calls.length).toBe(parses + 1);
    const { scene } = (await parseAsync.mock.results.at(-1)!.value) as GLTF;
    onCommit?.(scene);
    await act(async () => undefined);
    return scene;
  };
  return { present, close: () => view?.unmount(), parseAsync };
}

const resetRow = (): void => {
  cleanup();
  harness.reset();
  vi.restoreAllMocks();
  mocks.graphicsActor.send.mockClear();
  mocks.sectionView = { isActive: false };
  mocks.modelUnit = { ...mocks.modelUnit, selectedComponentIds: [], hiddenComponentIds: [] };
};

const board: ReuseModel = {
  finish: [0, 0.4, 0.1],
  parts: [
    { name: 'a', shape: 0, at: [0, 0, 0], value: '1k' },
    { name: 'b', shape: 1, at: [5, 0, 0], value: '10n' },
    { name: 'c', shape: 1, at: [10, 0, 0], value: '10n' },
    { name: 'd', shape: 2, at: [0, 8, 0], value: 'led' },
  ],
};

const loaderGeometries = (scene: Object3D): Set<BufferGeometry> =>
  new Set(
    geometryObjects(scene)
      .filter((object) => getModelComponentOwner(object) !== undefined)
      .map((object) => object.geometry),
  );

/** Compared by identity: `toEqual` would accept, and on failure print, every vertex. */
const isSameSet = <Item,>(left: ReadonlySet<Item>, right: ReadonlySet<Item>): boolean =>
  left.size === right.size && [...left].every((item) => right.has(item));

const countShared = <Item,>(left: ReadonlySet<Item>, right: ReadonlySet<Item>): number =>
  [...left].filter((item) => right.has(item)).length;

/** The geometries of a file's scene, read while it is presented: retiring it takes the scene apart. */
const presentGeometries = async (
  viewer: ReturnType<typeof openViewer>,
  file: Uint8Array<ArrayBuffer>,
  onCommit?: (scene: Object3D) => void,
): Promise<Set<BufferGeometry>> => loaderGeometries(await viewer.present(file, onCommit));

describe('GltfMesh geometry reuse', () => {
  afterEach(resetRow);

  it.each([
    { seed: 1, enableLines: true, enableMatcap: false },
    { seed: 2, enableLines: true, enableMatcap: false },
    { seed: 3, enableLines: false, enableMatcap: false },
    { seed: 4, enableLines: true, enableMatcap: true },
  ])(
    'should present what a fresh load presents after every random edit (seed $seed, edges $enableLines, matcap $enableMatcap)',
    async ({ seed, ...settings }) => {
      const random = createRandom(seed);
      const files = [buildReuseGlb(board)];
      for (let model = board; files.length < 25; files.push(buildReuseGlb(model))) {
        model = editReuseModel(model, random);
      }
      const select = (): void => {
        mocks.modelUnit = {
          ...mocks.modelUnit,
          selectedComponentIds: ['component:node-0'],
          hiddenComponentIds: ['component:node-1'],
        };
      };

      select();
      const ledger = createBufferLedger();
      const edited: unknown[] = [];
      const viewer = openViewer(settings);
      let kept = 0;
      let previous = new Set<BufferGeometry>();
      for (const file of files) {
        // oxlint-disable-next-line no-await-in-loop -- Each edit is made to the scene the one before it left.
        const scene = await viewer.present(file, (committed) => {
          ledger.draw(committed);
        });
        // The old scene is gone now: nothing the new one draws went with it, and nothing of the old one is left.
        expect(ledger.draw(scene)).toBe(0);
        expect(isSameSet(ledger.known, new Set(geometryObjects(scene).map((object) => object.geometry)))).toBe(true);
        const current = loaderGeometries(scene);
        kept += countShared(current, previous);
        previous = current;
        edited.push(describeScene(scene));
      }
      expect(kept).toBeGreaterThan(files.length);
      viewer.close();
      expect(ledger.known.size).toBe(0);
      expect(ledger.resident.size).toBe(0);

      for (const [index, file] of files.entries()) {
        resetRow();
        select();
        const fresh = openViewer(settings);
        // oxlint-disable-next-line no-await-in-loop -- One viewer at a time.
        const scene = await fresh.present(file);
        expect(edited[index], `edit ${index}`).toEqual(describeScene(scene));
      }
    },
    60_000,
  );

  it('should upload no part geometry when only a finish or a value changes', async () => {
    const ledger = createBufferLedger();
    const viewer = openViewer();
    const before = await presentGeometries(viewer, buildReuseGlb(board), (scene) => ledger.draw(scene));
    let uploaded = -1;
    const second = await viewer.present(
      buildReuseGlb({
        finish: [0.6, 0, 0],
        parts: board.parts.map((part) => ({ ...part, value: `${part.value}!` })),
      }),
      (scene) => {
        uploaded = ledger.draw(scene);
      },
    );
    expect(isSameSet(loaderGeometries(second), before)).toBe(true);
    expect(uploaded).toBe(0);
  });

  it('should keep every unchanged part when one part is reshaped', async () => {
    const viewer = openViewer();
    const before = await presentGeometries(viewer, buildReuseGlb(board));
    const second = await viewer.present(
      buildReuseGlb({ ...board, parts: board.parts.map((part) => (part.name === 'd' ? { ...part, shape: 5 } : part)) }),
    );
    const after = [...loaderGeometries(second)];
    // Three primitives for each of three shapes, of which one is new.
    expect(after.length).toBe(9);
    expect(after.filter((geometry) => before.has(geometry)).length).toBe(6);
  });

  it.each<[string, Partial<ReuseModel>]>([
    ['shape', { parts: board.parts.map((part) => ({ ...part, shape: part.shape + 3 })) }],
    ['shading, in the same bounds', { isInverted: true }],
  ])('should show the file when its digests no longer describe its %s', async (_change, change) => {
    const viewer = openViewer();
    await viewer.present(buildReuseGlb({ ...board, digestShape: 7 }));
    const reshaped: ReuseModel = { ...board, digestShape: 7, ...change };
    const scene = describeScene(await viewer.present(buildReuseGlb(reshaped)));
    resetRow();
    expect(scene).toEqual(describeScene(await openViewer().present(buildReuseGlb(reshaped))));
  });

  it('should reload every primitive of a vertex pool when one of them is not matched', async () => {
    // Freeing one geometry frees the vertex buffer it shares, so half a pool cannot be kept.
    const ledger = createBufferLedger();
    const viewer = openViewer();
    const before = await presentGeometries(viewer, buildReuseGlb({ ...board, isPartlyDigested: true }), (scene) =>
      ledger.draw(scene),
    );
    const second = await viewer.present(
      buildReuseGlb({ ...board, isPartlyDigested: true, finish: [1, 0, 0] }),
      (scene) => ledger.draw(scene),
    );
    const kept = geometryObjects(second).filter((object) => before.has(object.geometry));
    expect(new Set(kept.map((object) => object.type))).toEqual(new Set(['LineSegments2']));
    expect(ledger.draw(second)).toBe(0);
  });

  it('should load a file without digests in full', async () => {
    const viewer = openViewer();
    const before = await presentGeometries(viewer, buildReuseGlb({ ...board, isUndigested: true }));
    const second = await viewer.present(buildReuseGlb({ ...board, isUndigested: true, finish: [1, 0, 0] }));
    expect([...loaderGeometries(second)].some((geometry) => before.has(geometry))).toBe(false);
    expect(viewer.parseAsync.mock.calls.every(([data]) => data instanceof ArrayBuffer)).toBe(true);
  });

  it('should load in full while a section view is armed, and section a reused scene as a fresh one', async () => {
    const finish: ReuseModel = { ...board, finish: [1, 1, 0] };
    const viewer = openViewer();
    const before = await presentGeometries(viewer, buildReuseGlb(board));
    const second = await viewer.present(buildReuseGlb(finish));
    const held = loaderGeometries(second);
    expect(isSameSet(held, before)).toBe(true);
    harness.armSection();
    await waitFor(() => {
      expect(eventsOf('gltfAnalysisReady').length).toBe(1);
    });
    const sectioned = describeSection(second);
    mocks.sectionView = { isActive: true };
    const third = await viewer.present(buildReuseGlb(board));
    expect([...loaderGeometries(third)].some((geometry) => held.has(geometry))).toBe(false);

    resetRow();
    const fresh = await openViewer().present(buildReuseGlb(finish));
    harness.armSection();
    await waitFor(() => {
      expect(eventsOf('gltfAnalysisReady').length).toBe(1);
    });
    expect(sectioned).toEqual(describeSection(fresh));
  });

  it('should leave the presented scene whole when a superseded edit is dropped', async () => {
    const ledger = createBufferLedger();
    const viewer = openViewer();
    const scene = await viewer.present(buildReuseGlb(board), (committed) => ledger.draw(committed));
    const before = describeScene(scene);
    harness.present({
      revision: 50,
      key: 'dropped',
      unitId: 'unit:dropped',
      sourceFile: undefined,
      bytes: buildReuseGlb({ ...board, finish: [1, 0, 1] }),
    });
    const after = await viewer.present(buildReuseGlb(board), () => {
      expect(ledger.draw(scene)).toBe(0);
    });
    expect(eventsOf('gltfPresentationCommitted').some((event) => event.revision === 50)).toBe(false);
    expect(ledger.draw(after)).toBe(0);
    expect(describeScene(after)).toEqual(before);
    viewer.close();
    expect(ledger.known.size).toBe(0);
  });
});
