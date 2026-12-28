import { StrictMode } from 'react';
import { act } from '@testing-library/react';
import { createRoot, events as createPointerEvents, extend } from '@react-three/fiber';
import type { ReconcilerRoot, RootState } from '@react-three/fiber';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import type { Mechanism } from '@taucad/kinematics';
import type { MeasurementRecord } from '#constants/measurement.types.js';
import { applyFatLineSegments } from '#graphics/three/materials/gltf-edges.js';
import { MeasureTool, describeMeasurementTarget, tableEvidence } from '#graphics/three/react/measure-tool.jsx';
import * as measurementFeatures from '#graphics/three/utils/measurement-features.js';
import { getMeshMeasurementFeatures } from '#graphics/three/utils/measurement-features.js';
import type { BodyFeature, EdgeFeature, MeasurementTarget } from '#graphics/three/utils/measurement-features.js';
import { kinematicsMachine } from '#machines/kinematics.machine.js';
import type { MeasurementFeatureWorkerClient } from '#graphics/three/utils/measurement-features-worker-client.js';
import { measurementIdSchema } from '@taucad/project-core/measurement-id';

const mocks = vi.hoisted(() => ({
  send: vi.fn<
    (event: {
      type: string;
      candidates?: Array<{ id: string; label: string }>;
      hasMore?: boolean;
      activeId?: string;
    }) => void
  >(),
  workerClientFactory: undefined as (() => MeasurementFeatureWorkerClient) | undefined,
  kinematics: undefined as Actor<typeof kinematicsMachine> | undefined,
  renderFrame: {
    anchorFrameId: 'tau:root',
    originMeters: [0, 0, 0] as [number, number, number],
    metersPerRenderUnit: 1,
  },
  graphicsSnapshot: {
    context: {
      gltfPresentation: { presentedKey: 'geometry' },
      geometryKey: 'geometry',
      pickableMeshesVersion: 0,
      measurements: [] as MeasurementRecord[],
      currentMeasurementStart: undefined as [number, number, number] | undefined,
      currentMeasurementPoseRevision: undefined as number | undefined,
      measureSnapDistance: 12,
      measureMode: 'auto',
      measureFilter: 'auto',
      measureOperation: 'point-distance',
      measureFrame: 'tau:root',
      measureSnapEnabled: true,
      measureCandidates: [],
      measureActiveCandidateId: undefined as string | undefined,
      measureChosenCandidateId: undefined,
      measureLockedTargetId: undefined,
      measureMessage: undefined as string | undefined,
      committedSectionCuts: [],
      displayUnits: { length: { metersPerUnit: 1, symbol: 'm' } },
      hoveredMeasurementId: undefined,
      isMeasureActive: true,
      cameraRef: { getSnapshot: () => ({ matches: () => false }), subscribe: () => ({ unsubscribe: () => undefined }) },
      modelInteractionRef: {
        getSnapshot: () => ({ context: { displayRevision: 0 } }),
        subscribe: () => ({ unsubscribe: () => undefined }),
      },
    },
  },
}));

vi.mock('#graphics/three/utils/measurement-features-worker-client.js', async (importOriginal) => {
  const actual = await importOriginal<{ createMeasurementFeatureWorkerClient: () => MeasurementFeatureWorkerClient }>();
  return {
    ...actual,
    createMeasurementFeatureWorkerClient: () =>
      mocks.workerClientFactory?.() ?? actual.createMeasurementFeatureWorkerClient(),
  };
});

/** Who follows the mocked graphics actor: the measure session's follower. */
const graphicsListeners = new Set<(snapshot: typeof mocks.graphicsSnapshot) => void>();

/** Who listens for what the mocked graphics actor emits: the follower hears Use target and the target list there. */
const graphicsEmitListeners = new Map<string, Set<(event: { type: string; append?: boolean }) => void>>();

/** Emits from the mocked graphics actor, as `requestMeasureCatalog` and `requestMeasureCandidateCommit` do. */
const emitGraphics = (event: { type: string; append?: boolean }): void => {
  for (const listener of graphicsEmitListeners.get(event.type) ?? []) {
    listener(event);
  }
};

/** Asks the mocked graphics actor for the target list, a fresh one or with `append` its next page. */
const requestCatalog = (append = false): void => {
  act(() => {
    emitGraphics({ type: 'measureCatalogRequested', append });
  });
};

const graphicsActorMock = {
  send: mocks.send,
  on: (type: string, listener: (event: { type: string; append?: boolean }) => void) => {
    const listeners = graphicsEmitListeners.get(type) ?? new Set();
    listeners.add(listener);
    graphicsEmitListeners.set(type, listeners);
    return {
      unsubscribe: () => {
        listeners.delete(listener);
      },
    };
  },
  getSnapshot: () => mocks.graphicsSnapshot,
  subscribe: (listener: (snapshot: typeof mocks.graphicsSnapshot) => void) => {
    graphicsListeners.add(listener);
    return {
      unsubscribe: () => {
        graphicsListeners.delete(listener);
      },
    };
  },
};

/** Tells the mocked graphics actor's followers that its snapshot changed, as a real actor does on every change. */
const notifyGraphics = (): void => {
  for (const listener of graphicsListeners) {
    listener(mocks.graphicsSnapshot);
  }
};

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphics: () => graphicsActorMock,
  useGraphicsSelector: <T,>(selector: (snapshot: typeof mocks.graphicsSnapshot) => T): T =>
    selector(mocks.graphicsSnapshot),
  useModelInteractionSelector: <T,>(selector: (snapshot: { context: { displayRevision: number } }) => T): T =>
    selector({ context: { displayRevision: 0 } }),
  useCameraSelector: <T,>(selector: (state: { matches: () => boolean }) => T): T => selector({ matches: () => false }),
  useRenderFrame: () => mocks.renderFrame,
  useKinematicsRef: () => mocks.kinematics,
}));

vi.mock('#graphics/three/use-section-view.js', () => ({
  resolveSectionViewRaycastClip: () => undefined,
}));

const mechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'm', angle: 'rad' },
  root: 'base',
  links: { base: { components: ['component:base'] }, arm: { components: ['component:arm'] } },
  joints: { hinge: { type: 'revolute', parent: 'base', child: 'arm', origin: [0, 0, 0], axis: [0, 0, 1] } },
};

function createStubWebGlRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer;
  Object.defineProperties(renderer, {
    dispose: { value: vi.fn() },
    domElement: { value: canvas },
    render: { value: vi.fn() },
    setPixelRatio: { value: vi.fn() },
    setSize: { value: vi.fn() },
    outputColorSpace: { value: '', writable: true },
    toneMapping: { value: 0, writable: true },
    toneMappingExposure: { value: 1, writable: true },
  });
  return renderer;
}

describe('MeasureTool', () => {
  let canvas: HTMLCanvasElement;
  let root: ReconcilerRoot<HTMLCanvasElement>;
  let mesh: THREE.Mesh;
  let secondaryMesh: THREE.Mesh | undefined;
  let camera: THREE.PerspectiveCamera;
  let getState: () => RootState;
  const renderTool = (): void => {
    const store = root.render(
      <>
        <primitive object={mesh} />
        {secondaryMesh ? <primitive object={secondaryMesh} /> : null}
        <MeasureTool />
      </>,
    );
    getState = store.getState;
  };

  /** A primary press over the centre of the viewport, where the box sits. */
  const pressCentre = (): void => {
    act(() => {
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 400, clientY: 300 }));
    });
  };

  beforeAll(() => {
    extend(THREE as unknown as Parameters<typeof extend>[0]);
  });

  beforeEach(async () => {
    mocks.workerClientFactory = undefined;
    mocks.kinematics = createActor(kinematicsMachine, { input: {} }).start();
    mocks.send.mockClear();
    mocks.graphicsSnapshot.context.gltfPresentation.presentedKey = 'geometry';
    mocks.graphicsSnapshot.context.pickableMeshesVersion = 0;
    mocks.graphicsSnapshot.context.measureMessage = undefined;
    mocks.graphicsSnapshot.context.currentMeasurementStart = undefined;
    mocks.graphicsSnapshot.context.currentMeasurementPoseRevision = undefined;
    mocks.graphicsSnapshot.context.measurements = [];
    canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
    document.body.append(canvas);
    camera = new THREE.PerspectiveCamera(75, 800 / 600, 0.1, 1000);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    root = createRoot(canvas);
    mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    secondaryMesh = undefined;
    await act(async () => {
      await root.configure({
        camera,
        events: createPointerEvents,
        frameloop: 'never',
        gl: createStubWebGlRenderer(canvas),
        size: { height: 600, left: 0, top: 0, width: 800 },
      });
      renderTool();
    });
  });

  afterEach(() => {
    mocks.workerClientFactory = undefined;
    vi.useRealTimers();
    act(() => {
      root.unmount();
    });
    mocks.kinematics?.stop();
    canvas.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('should leave a pending selection to graphics when the model pose changes, sending it nothing per pose', () => {
    pressCentre();
    mocks.send.mockClear();
    act(() => {
      mocks.kinematics!.send({ type: 'loadMechanism', unitId: 'file:main.ts', mechanism });
    });
    // Graphics' pose observer drops the measurement in progress when the episode begins and when it rests.
    expect(mocks.send).not.toHaveBeenCalledWith({ type: 'cancelCurrentMeasurement' });
    expect(mocks.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'poseRevisionObserved' }));
  });

  it('should drop a first point picked at an earlier pose once the model moves, so no preview spans two poses', () => {
    pressCentre();
    mocks.graphicsSnapshot.context.currentMeasurementStart = [0, 0, 0];
    mocks.graphicsSnapshot.context.currentMeasurementPoseRevision = mocks.kinematics!.getSnapshot().context.revision;
    mocks.send.mockClear();
    act(() => {
      mocks.kinematics!.send({ type: 'loadMechanism', unitId: 'file:main.ts', mechanism });
    });
    expect(mocks.send).toHaveBeenCalledWith({ type: 'cancelCurrentMeasurement' });
  });

  it('should mark a result taken mid-episode out of date on the next step, before the pose rests', () => {
    const { revision } = mocks.kinematics!.getSnapshot().context;
    const midEpisode: MeasurementRecord = {
      id: measurementIdSchema.parse('mid-episode'),
      frameId: 'tau:root',
      startPoint: [0, 0, 0],
      endPoint: [1, 0, 0],
      distance: 1,
      status: 'current',
      poseRevision: revision,
    };
    mocks.graphicsSnapshot.context.measurements = [midEpisode];
    mocks.send.mockClear();
    act(() => {
      mocks.kinematics!.send({ type: 'loadMechanism', unitId: 'file:main.ts', mechanism });
    });
    expect(mocks.send).toHaveBeenCalledWith({
      type: 'poseRevisionObserved',
      revision: mocks.kinematics!.getSnapshot().context.revision,
    });
    mocks.graphicsSnapshot.context.measurements = [];
  });

  it('should revise active measurement candidates only when camera values change', () => {
    mocks.graphicsSnapshot.context.measureMessage = 'Preparing measurement features…';
    const advance = (frame: number): void => {
      act(() => {
        getState().advance(frame);
      });
    };
    advance(0);
    mocks.send.mockClear();
    for (let frame = 1; frame <= 60; frame++) {
      advance(frame);
    }
    expect(mocks.send).not.toHaveBeenCalledWith({ type: 'setMeasureMessage' });

    camera.position.x += 1;
    camera.updateMatrixWorld();
    advance(61);
    expect(mocks.send).toHaveBeenCalledWith({ type: 'setMeasureMessage' });
    mocks.send.mockClear();
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    advance(62);
    expect(mocks.send).toHaveBeenCalledWith({ type: 'setMeasureMessage' });

    mocks.graphicsSnapshot.context.isMeasureActive = false;
    act(() => {
      notifyGraphics();
      renderTool();
    });
    mocks.send.mockClear();
    camera.position.x += 1;
    camera.updateMatrixWorld();
    advance(63);
    expect(mocks.send).not.toHaveBeenCalledWith({ type: 'setMeasureMessage' });
    mocks.graphicsSnapshot.context.isMeasureActive = true;
    act(notifyGraphics);
  });

  it('should hide edge-on labels and their pointer targets until the arrow is readable again', () => {
    mocks.graphicsSnapshot.context.measurements = [
      {
        id: measurementIdSchema.parse('distance'),
        frameId: 'tau:root',
        startPoint: [-1, 0, 0],
        endPoint: [1, 0, 0],
        distance: 2,
        status: 'current',
      },
    ];
    act(() => {
      renderTool();
      getState().advance(0);
    });
    const label = getState().scene.getObjectByProperty('renderOrder', 2) as THREE.Group;
    const hitMesh = label.children[0] as THREE.Mesh;
    expect(label.visible).toBe(true);
    label.updateMatrixWorld(true);
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, -1));
    const intersections: THREE.Intersection[] = [];
    hitMesh.raycast(raycaster, intersections);
    expect(intersections.length).toBeGreaterThan(0);

    camera.position.set(1.65, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    act(() => {
      getState().advance(1);
    });
    expect(label.visible).toBe(true);

    camera.position.set(1.8, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    act(() => {
      getState().advance(2);
    });
    expect(label.visible).toBe(false);
    label.updateMatrixWorld(true);
    intersections.length = 0;
    hitMesh.raycast(raycaster, intersections);
    expect(intersections).toHaveLength(0);

    camera.position.set(1.6, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    act(() => {
      getState().advance(3);
    });
    expect(label.visible).toBe(false);

    camera.position.set(1.5, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    act(() => {
      getState().advance(4);
    });
    expect(label.visible).toBe(true);
  });

  it('should refresh late line inventory and exclude retained pose sources through visibility toggles', async () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 2, 1, 0, 2, 0, 2, 2], 3));
    geometry.setIndex([0, 2]);
    const line = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial());
    line.userData['measurementFeatures'] = {
      occurrenceId: 'part',
      componentId: 'part',
      kind: 'line',
      edges: [{ id: 'edge', start: 0, count: 2 }],
    };
    line.visible = false;
    mesh.add(line);
    getMeshMeasurementFeatures(mesh);
    const graphs = vi.spyOn(measurementFeatures, 'getMeasurementGraph');
    const lineCalls = (): number => graphs.mock.calls.filter(([source]) => source !== mesh).length;
    pressCentre();
    expect(lineCalls()).toBe(0);
    line.visible = true;
    applyFatLineSegments(
      { scene: mesh },
      { backend: 'webgl', resolution: new THREE.Vector2(800, 600), preserveSourceNodes: true },
    );
    const fatLine = line.children[0]!;
    try {
      await act(async () => {
        mocks.graphicsSnapshot.context.pickableMeshesVersion++;
        renderTool();
      });
      pressCentre();
      expect(graphs).toHaveBeenCalledWith(fatLine);
      expect(graphs.mock.calls.every(([source]) => source !== line)).toBe(true);
      const afterOn = lineCalls();
      line.visible = false;
      await act(async () => {
        mocks.graphicsSnapshot.context.pickableMeshesVersion++;
        renderTool();
      });
      pressCentre();
      expect(lineCalls()).toBe(afterOn);
      line.visible = true;
      await act(async () => {
        mocks.graphicsSnapshot.context.pickableMeshesVersion++;
        renderTool();
      });
      pressCentre();
      expect(lineCalls()).toBeGreaterThan(afterOn);
      expect(line.children[0]).toBe(fatLine);
      expect(graphs.mock.calls.every(([source]) => source !== line)).toBe(true);
    } finally {
      mesh.remove(line);
      geometry.dispose();
      line.material.dispose();
      (fatLine as THREE.Mesh).geometry.dispose();
      ((fatLine as THREE.Mesh).material as THREE.Material).dispose();
    }
  });

  it('should not let a fat edge line occlude the surface targets it outlines', async () => {
    getMeshMeasurementFeatures(mesh);
    // The model's edges as the viewer draws them: a fat line with no feature graph of its own. Its position attribute
    // is a quad template at the line's local z = 0, which sits here in front of the box's near face.
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(2, 2, 2)).translate(0, 0, -2),
      new THREE.LineBasicMaterial(),
    );
    const outline = new THREE.Group();
    outline.position.z = 2;
    outline.add(edges);
    applyFatLineSegments({ scene: outline }, { backend: 'webgl', resolution: new THREE.Vector2(800, 600) });
    const [fatLine] = outline.children as [THREE.Mesh];
    expect(fatLine.type).toBe('LineSegments2');
    mesh.add(outline);
    try {
      await act(async () => {
        mocks.graphicsSnapshot.context.pickableMeshesVersion++;
        renderTool();
      });
      act(() => {
        canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 300 }));
      });
      await vi.waitFor(() => {
        const published = mocks.send.mock.calls.findLast(([sent]) => sent.type === 'setMeasureCandidates')?.[0];
        expect(published?.activeId).toContain(mesh.uuid);
      });
    } finally {
      mesh.remove(outline);
      fatLine.geometry.dispose();
      (fatLine.material as THREE.Material).dispose();
    }
  });

  it('should offer the edge of the CAD model before the one derived from the triangles along it', async () => {
    getMeshMeasurementFeatures(mesh);
    const material = new THREE.LineBasicMaterial();
    const line = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1, 1, 1), new THREE.Vector3(1, 1, 1)]),
      material,
    );
    line.userData['measurementFeatures'] = {
      componentId: 'part',
      kind: 'line',
      edges: [{ id: 'edge:0', start: 0, count: 2 }],
    };
    // By id alone the mesh's edge would come first.
    line.uuid = `z${line.uuid}`;
    mesh.add(line);
    try {
      await act(async () => {
        mocks.graphicsSnapshot.context.pickableMeshesVersion++;
        renderTool();
      });
      const at = new THREE.Vector3(0.4, 1, 1).applyMatrix4(mesh.matrixWorld).project(getState().camera);
      act(() => {
        canvas.dispatchEvent(
          new MouseEvent('pointermove', {
            bubbles: true,
            clientX: ((at.x + 1) / 2) * 800,
            clientY: ((1 - at.y) / 2) * 600,
          }),
        );
      });
      await vi.waitFor(() => {
        const published = mocks.send.mock.calls.findLast(([sent]) => sent.type === 'setMeasureCandidates')?.[0];
        expect(published?.candidates?.some(({ id }) => id.startsWith(mesh.uuid) && id.endsWith(':edge'))).toBe(true);
        expect(published?.activeId).toContain('topology:part:edge:0:0:edge');
      });
    } finally {
      mesh.remove(line);
      line.geometry.dispose();
      material.dispose();
    }
  });

  it('should round what a value may be off by up, never down', () => {
    expect(tableEvidence(4.24e-7)).toContain('right within 0.00043 mm.');
    expect(tableEvidence(9.91e-6)).toContain('right within 0.010 mm.');
    expect(tableEvidence(2e-7)).toContain('right within 0.00020 mm.');
    expect(tableEvidence(0)).toContain('right within 0 mm.');
    expect(tableEvidence(Math.PI / 180, true)).toContain('right within 1.0°.');
  });

  it('names same-edge endpoints and distinct edges without exposing feature IDs', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    mesh.name = 'Frame';
    const graph = getMeshMeasurementFeatures(mesh);
    const edges = graph.features.filter(
      (feature): feature is EdgeFeature => feature.kind === 'edge' && !feature.closed,
    );
    expect(edges.length).toBeGreaterThan(1);
    const target = (feature: (typeof edges)[number], suffix: 'start' | 'end'): MeasurementTarget => ({
      id: `${mesh.uuid}:${graph.revision}:${feature.id}:endpoint:${suffix}`,
      featureId: feature.id,
      kind: 'endpoint',
      position: feature.points[0]!.clone(),
      localPosition: feature.points[0]!.clone(),
      evidence: feature.evidence,
      distancePx: 0,
      label: 'Edge endpoint',
      feature,
      sourceMesh: mesh,
      revision: graph.revision,
    });
    const start = describeMeasurementTarget(target(edges[0]!, 'start'), mesh);
    const end = describeMeasurementTarget(target(edges[0]!, 'end'), mesh);
    const nextEdge = describeMeasurementTarget(target(edges[1]!, 'start'), mesh);
    expect(start).toMatch(/^Frame: Edge endpoint \d+ · start$/);
    expect(end).toMatch(/^Frame: Edge endpoint \d+ · end$/);
    expect(new Set([start, end, nextEdge]).size).toBe(3);
    expect(start).not.toContain('edge:');
  });

  it('should expose a late keyboard target through bounded catalog pages', async () => {
    const first = measurementFeatures.listMeasurementTargets(getMeshMeasurementFeatures(mesh), {
      mesh,
      camera,
      canvas,
    })[0]!;
    vi.spyOn(measurementFeatures, 'listMeasurementTargets').mockReturnValue(
      Array.from({ length: 201 }, (_, index) => ({
        ...first,
        id: `late:${index}`,
        kind: 'endpoint',
        position: new THREE.Vector3(0, 0, 1),
        sourceMesh: mesh,
      })),
    );
    requestCatalog();
    const published = () => {
      const event = mocks.send.mock.calls.findLast(
        ([sent]) => sent.type === 'setMeasureCandidates' && (sent.candidates?.length ?? 0) > 0,
      )?.[0];
      return event && { candidates: event.candidates, hasMore: event.hasMore };
    };
    await vi.waitFor(() => {
      expect(published()?.candidates).toHaveLength(100);
    });
    expect(published()).toMatchObject({ hasMore: true });
    requestCatalog(true);
    await vi.waitFor(() => {
      expect(published()?.candidates).toHaveLength(200);
    });
    requestCatalog(true);
    await vi.waitFor(() => {
      expect(published()?.candidates).toHaveLength(201);
    });
    expect(published()?.candidates?.at(-1)?.id).toBe(`${mesh.uuid}:late:200`);
    expect(published()?.hasMore).toBe(false);
  });

  it('should not place a point while parts move, and say why', async () => {
    getMeshMeasurementFeatures(mesh);
    act(() => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 400, clientY: 300 }));
    });
    const firstCandidate = (): string | undefined =>
      mocks.send.mock.calls.findLast(([sent]) => sent.type === 'setMeasureCandidates' && sent.activeId)?.[0].activeId;
    await vi.waitFor(() => {
      expect(firstCandidate()).toBeDefined();
    });
    mocks.graphicsSnapshot.context.measureActiveCandidateId = firstCandidate();
    const unitId = 'file:main.ts';
    act(() => {
      mocks.kinematics!.send({ type: 'loadMechanism', unitId, mechanism });
      mocks.kinematics!.send({ type: 'setDragEnabled', unitId, enabled: true });
      mocks.kinematics!.send({ type: 'dragStart', unitId, componentId: 'component:arm', point: [1, 0, 0] });
    });
    mocks.send.mockClear();
    act(() => {
      emitGraphics({ type: 'measureCandidateCommitRequested' });
    });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledWith({
        type: 'setMeasureMessage',
        message: 'Measuring waits while parts move. Pause playback or release the part to measure.',
      });
    });
    expect(mocks.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'startMeasurement' }));

    act(() => {
      mocks.kinematics!.send({ type: 'dragEnd', unitId });
    });
    mocks.graphicsSnapshot.context.measureMessage =
      'Measuring waits while parts move. Pause playback or release the part to measure.';
    mocks.send.mockClear();
    act(() => {
      emitGraphics({ type: 'measureCandidateCommitRequested' });
    });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'startMeasurement' }));
    });
    // The hint about moving parts is cleared once a point is accepted.
    expect(mocks.send).toHaveBeenCalledWith({ type: 'setMeasureMessage' });
    mocks.graphicsSnapshot.context.measureActiveCandidateId = undefined;
  });

  it('should clear the moving-parts hint when parts stop, without the pointer moving', () => {
    const unitId = 'file:main.ts';
    act(() => {
      mocks.kinematics!.send({ type: 'loadMechanism', unitId, mechanism });
      mocks.kinematics!.send({ type: 'setDragEnabled', unitId, enabled: true });
      mocks.kinematics!.send({ type: 'dragStart', unitId, componentId: 'component:arm', point: [1, 0, 0] });
    });
    mocks.graphicsSnapshot.context.measureMessage =
      'Measuring waits while parts move. Pause playback or release the part to measure.';
    mocks.send.mockClear();
    act(() => {
      mocks.kinematics!.send({ type: 'dragEnd', unitId });
    });
    expect(mocks.send).toHaveBeenCalledWith({ type: 'setMeasureMessage' });
  });

  it('lists targets with the filter chosen in the same handler that asked for the list', async () => {
    getMeshMeasurementFeatures(mesh);
    const lists = vi.spyOn(measurementFeatures, 'listMeasurementTargets');
    act(() => {
      // The target row sets the filter and asks for the list at once, before the tool renders again.
      mocks.graphicsSnapshot.context.measureFilter = 'edge';
      notifyGraphics();
      emitGraphics({ type: 'measureCatalogRequested', append: false });
      renderTool();
    });
    await vi.waitFor(() => {
      expect(lists).toHaveBeenCalled();
    });
    expect(lists.mock.calls.map(([, options]) => options.filter)).toEqual(lists.mock.calls.map(() => 'edge'));
    mocks.graphicsSnapshot.context.measureFilter = 'auto';
  });

  it('should list a body whose only visible points a stride across its vertices skips', async () => {
    const graph = getMeshMeasurementFeatures(mesh);
    const seed = measurementFeatures.listMeasurementTargets(graph, { mesh, camera, canvas })[0]!;
    // 100 points on the far face, hidden behind the near one, then one on the near face the camera sees.
    const points = [
      ...Array.from({ length: 100 }, (_, index) => new THREE.Vector3(-0.9 + (index % 10) * 0.2, -0.9, -1)),
      new THREE.Vector3(0.5, 0.5, 1),
    ];
    const body: BodyFeature = { id: 'body:0', kind: 'body', evidence: 'mesh', points, bounds: new THREE.Box3() };
    vi.spyOn(measurementFeatures, 'listMeasurementTargets').mockReturnValue([
      { ...seed, id: 'body:0', kind: 'body', feature: body, featureId: body.id, position: new THREE.Vector3() },
    ]);
    requestCatalog();
    await vi.waitFor(() => {
      const published = mocks.send.mock.calls.findLast(([sent]) => sent.type === 'setMeasureCandidates')?.[0];
      expect(published?.candidates?.map(({ id }) => id)).toEqual([`${mesh.uuid}:body:0`]);
    });
  });

  it('continues at the first feature of a smaller next mesh after the worker resolves', async () => {
    const firstGraph = getMeshMeasurementFeatures(mesh);
    firstGraph.features = Array.from({ length: 300 }, (_, index) => ({
      ...firstGraph.features[0]!,
      id: `synthetic:${index}`,
    }));
    secondaryMesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
    secondaryMesh.position.x = 3;
    const secondGraph = getMeshMeasurementFeatures(secondaryMesh);
    const seed = measurementFeatures.listMeasurementTargets(secondGraph, {
      mesh: secondaryMesh,
      camera,
      canvas,
    })[0]!;
    vi.spyOn(measurementFeatures, 'listMeasurementTargets').mockImplementation((graph, options) =>
      graph.features.length === 0
        ? []
        : [
            {
              ...seed,
              id: `from:${options.mesh === secondaryMesh ? 'second' : 'first'}:${graph.features[0]!.id}`,
              sourceMesh: options.mesh,
              feature: graph.features[0]!,
              featureId: graph.features[0]!.id,
              position: options.mesh === secondaryMesh ? new THREE.Vector3(3, 0, 1) : new THREE.Vector3(0, 0, 1),
            },
          ],
    );
    act(() => {
      renderTool();
    });
    requestCatalog();
    await vi.waitFor(() => {
      const published = mocks.send.mock.calls.findLast(
        ([sent]) => sent.type === 'setMeasureCandidates' && (sent.candidates?.length ?? 0) > 0,
      )?.[0];
      expect(published?.candidates?.some(({ id }) => id.includes('from:second'))).toBe(true);
    });
  });

  it.each(['camera', 'geometry'] as const)('should cancel a pending catalog when %s changes', async (change) => {
    requestCatalog();
    act(() => {
      if (change === 'camera') {
        camera.position.x = 1;
        camera.updateMatrixWorld();
      } else {
        mocks.graphicsSnapshot.context.gltfPresentation.presentedKey = 'replacement';
      }
      renderTool();
      notifyGraphics();
    });
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 20);
      });
    });
    expect(
      mocks.send.mock.calls.some(
        ([event]) => event.type === 'setMeasureCandidates' && (event.candidates?.length ?? 0) > 0,
      ),
    ).toBe(false);
  });

  it('clears a preparing catalog status when geometry replacement invalidates its worker request', async () => {
    requestCatalog();
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledWith({
        type: 'setMeasureMessage',
        message: 'Preparing measurement features…',
      });
    });
    mocks.graphicsSnapshot.context.measureMessage = 'Preparing measurement features…';
    act(() => {
      mocks.graphicsSnapshot.context.gltfPresentation.presentedKey = 'replacement';
      renderTool();
      notifyGraphics();
    });
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledWith({ type: 'setMeasureMessage' });
    });
  });

  it('reports a cold pointer worker failure without synchronously building the graph', async () => {
    vi.stubGlobal('Worker', function unavailableWorker() {
      throw new Error('Worker unavailable');
    });
    pressCentre();
    await vi.waitFor(() => {
      expect(mocks.send).toHaveBeenCalledWith({
        type: 'setMeasureMessage',
        message: 'Measurement features could not be prepared. Move the pointer to retry.',
      });
    });
    expect(measurementFeatures.getCachedMeshMeasurementFeatures(mesh)).toBeUndefined();
  });

  it('prepares a cold mesh after StrictMode replays effect cleanup', () => {
    let livePrepares = 0;
    mocks.workerClientFactory = () => {
      let disposed = false;
      return {
        ready: () => undefined,
        prioritize: () => undefined,
        prepare: async () => {
          if (!disposed) {
            livePrepares++;
          }
          return undefined;
        },
        dispose: () => {
          disposed = true;
        },
      };
    };
    act(() => {
      root.render(
        <StrictMode>
          <primitive object={mesh} />
          <MeasureTool />
        </StrictMode>,
      );
    });
    pressCentre();
    expect(livePrepares).toBeGreaterThan(0);
  });

  it('ignores a rejected pointer request after pickable meshes change', async () => {
    const rejectRequests: Array<(reason: Error) => void> = [];
    const dispose = vi.fn();
    mocks.workerClientFactory = () => ({
      ready: () => undefined,
      prioritize: () => undefined,
      prepare: async () =>
        new Promise<ReturnType<MeasurementFeatureWorkerClient['ready']>>((_resolve, reject) => {
          rejectRequests.push(reject);
        }),
      dispose,
    });
    pressCentre();
    const rejectOldRequest = rejectRequests[0];
    expect(rejectOldRequest).toBeDefined();
    await act(async () => {
      mocks.graphicsSnapshot.context.pickableMeshesVersion++;
      renderTool();
      await Promise.resolve();
    });
    expect(dispose).toHaveBeenCalled();
    await act(async () => {
      rejectOldRequest!(new Error('Old source failed'));
      await Promise.resolve();
    });
    expect(mocks.send).not.toHaveBeenCalledWith({
      type: 'setMeasureMessage',
      message: 'Measurement features could not be prepared. Move the pointer to retry.',
    });
  });
});
