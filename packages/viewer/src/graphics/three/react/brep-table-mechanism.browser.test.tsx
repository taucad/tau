import '#test/browser.css';
/*
 * The joints of the table view (BRep WGSL blueprint, W42) in the production viewer: a pose against the mesh view's with
 * its picks, edge lines and section, a clip and a drag with no compile and no other table, and a parameter step, which
 * sends the joints back.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Object3D } from 'three';
import type { Mechanism } from '@taucad/kinematics';
import { boxesModel } from '#graphics/three/materials/brep-table.test-utils.js';
import type { ModelBox } from '#graphics/three/materials/brep-table.test-utils.js';
import type * as stencilCapsModule from '#graphics/three/utils/section-stencil-caps.js';
import { getMeasurementSource } from '#graphics/three/utils/measurement-features.js';
import { getBrepTablePick } from '#graphics/three/react/use-brep-table-interaction.js';
import { preview } from '#graphics/three/react/brep-table-view-mocks.test-utils.jsx';
import {
  benchModel,
  capture,
  capturePage,
  countDevice,
  covered,
  createMeshReference,
  difference,
  drawFrame,
  gridOf,
  hollowBoxStep,
  idOf,
  isEvidenceKept,
  keepEvidence,
  linePixels,
  measureInKernel,
  mountViewer,
  point,
  requireState,
  saveCapture,
  setCanvasSize,
  unitId,
  viewerPick,
  withMechanism,
} from '#graphics/three/react/brep-table-view.test-utils.jsx';
import type { Look, Viewer } from '#graphics/three/react/brep-table-view.test-utils.jsx';
import { selectRestedPoseRevision } from '#machines/graphics.machine.js';
import { getKinematicsUnitState } from '#machines/kinematics.machine.js';
import type { KinematicsMachineEvent, KinematicsUnitState } from '#machines/kinematics.machine.js';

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

// Without their stripes and outlines, in which the two views' caps differ by the same at rest: where a cap is, is asked.
vi.mock('#graphics/three/utils/section-stencil-caps.js', async (importOriginal) => {
  const actual = await importOriginal<typeof stencilCapsModule>();
  return {
    ...actual,
    createSectionStencilCaps: (...parameters: Parameters<typeof actual.createSectionStencilCaps>) => {
      const caps = actual.createSectionStencilCaps(...parameters);
      return {
        ...caps,
        render: (renderer, frame) =>
          caps.render(renderer, {
            ...frame,
            outlineWidthPixels: 0,
            stripes: { ...frame.stripes, stripeWidth: 0 },
          }),
      } satisfies ReturnType<typeof actual.createSectionStencilCaps>;
    },
  };
});

const evidence = keepEvidence('mechanism-results');

const turning = { lower: -170, upper: 170 } as const;
/** The bench arm's joints, in its table's millimetres. */
const armMechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'mm', angle: 'deg' },
  root: 'base',
  links: {
    base: { components: ['component:base-pedestal'] },
    turret: { components: ['component:turret', 'component:shoulder-motor'] },
    upper: { components: ['component:upper-arm', 'component:elbow-motor'] },
    fore: {
      components: [
        'component:forearm',
        'component:wrist-housing',
        'component:wrist-pitch-body',
        'component:tool-flange',
      ],
    },
    gripper: { components: ['component:gripper'] },
  },
  joints: {
    yaw: { type: 'revolute', parent: 'base', child: 'turret', origin: [0, 0, 110], axis: [0, 0, 1], limits: turning },
    shoulder: {
      type: 'revolute',
      parent: 'turret',
      child: 'upper',
      origin: [0, 0, 300],
      axis: [0, 1, 0],
      limits: turning,
    },
    elbow: { type: 'revolute', parent: 'upper', child: 'fore', origin: [0, 0, 580], axis: [0, 1, 0], limits: turning },
    reach: {
      type: 'prismatic',
      parent: 'fore',
      child: 'gripper',
      origin: [351, 0, 580],
      axis: [1, 0, 0],
      limits: { lower: 0, upper: 60 },
    },
  },
  animations: [
    {
      id: 'nod',
      duration: 4,
      loop: 'repeat',
      keyframes: [
        { time: 0, coordinates: { yaw: 0, shoulder: 0 } },
        { time: 4, coordinates: { yaw: 90, shoulder: 40 } },
      ],
    },
  ],
};

const jointsOf = ({ actor }: Viewer): KinematicsUnitState =>
  getKinematicsUnitState(actor.getSnapshot().context.kinematicsRef.getSnapshot().context, unitId);
const sendJoints = ({ actor }: Viewer, event: KinematicsMachineEvent): void => {
  actor.getSnapshot().context.kinematicsRef.send(event);
};
const poseJoints = async (viewer: Viewer, coordinates: Readonly<Record<string, number>>): Promise<void> => {
  for (const [id, value] of Object.entries(coordinates)) {
    sendJoints(viewer, { type: 'setCoordinate', unitId, id, value });
  }
  await drawFrame();
};
/** Waits until the pose counts as rested, when the bounds and what is measured follow it. */
const rest = async (viewer: Viewer): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(selectRestedPoseRevision(viewer.actor.getSnapshot())).toBe(jointsOf(viewer).revision);
    },
    { timeout: 10_000, interval: 10 },
  );
  await drawFrame();
};
/** What draws the table: the same object with the same words as long as no table takes its place. */
const presenterOf = () => requireState().scene.getObjectByName('TauBrepTablePresenter')!;

const rounded = (values: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(Object.entries(values).map(([id, value]) => [id, Number(value.toFixed(6))]));

describe('the joints of the table view', () => {
  it('should draw, outline and pick a pose as the mesh view does, and keep it in a change of view (A4, A5, A18)', async () => {
    // The bounds below are the interaction tests', at their size.
    const scale = isEvidenceKept ? 2 : 1;
    setCanvasSize(512 * scale, 384 * scale);
    const pose = { yaw: 35, shoulder: -20, elbow: 55, reach: 0.04 };
    const viewer = await mountViewer(withMechanism(await benchModel('six-axis-arm'), armMechanism), { fov: 40 });
    // What the two views differ by with no joint moved, most of it along edges, on this adapter.
    await viewer.show({ kind: 'table', enableLines: false });
    const tableAtRest = await capture();
    await viewer.show({ kind: 'mesh', enableLines: false });
    const meshAtRest = await capture();
    await viewer.show({ kind: 'mesh' });
    const atRest = await capture();
    await poseJoints(viewer, pose);
    const meshWith = await capture();
    const reference = createMeshReference();
    const samples = gridOf(8).flatMap(([x, y]) => {
      const id = idOf(reference(x, y));
      const isInterior = [-1.5, 1.5].every((dy) => [-1.5, 1.5].every((dx) => idOf(reference(x + dx, y + dy)) === id));
      return isInterior ? [{ x, y, id }] : [];
    });
    await viewer.show({ kind: 'mesh', enableLines: false });
    const meshWithout = await capture();

    await viewer.show({ kind: 'table' });
    const kept = rounded(jointsOf(viewer).coordinates);
    const tableWith = await capture();
    const wrong: string[] = [];
    const components = new Set<string>();
    for (const { x, y, id } of samples) {
      // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
      const hit = await viewerPick('table', x, y);
      const picked = idOf(hit === undefined ? undefined : getBrepTablePick(hit));
      if (picked !== id) {
        wrong.push(`${x},${y}: ${picked} for ${id}`);
      }
      components.add(id.split('/')[0]!);
    }
    await viewer.show({ kind: 'table', enableLines: false });
    const tableWithout = await capture();
    const page = await capturePage();
    const meshLines = linePixels(meshWith, meshWithout, 40);
    const tableLines = linePixels(tableWith, tableWithout, 24);
    const results = {
      picked: samples.filter(({ id }) => id !== '').length,
      components: components.size,
      wrong: wrong.length,
      rest: difference(meshAtRest, tableAtRest, page),
      surfaces: difference(meshWithout, tableWithout, page),
      moved: difference(atRest, meshWith, page),
      mesh: covered(meshLines, tableLines),
      table: covered(tableLines, meshLines),
    };
    evidence['pose'] = { ...results, wrong: wrong.slice(0, 20) };
    console.info(`W42-5 pose ${JSON.stringify(results)}`);
    if (isEvidenceKept) {
      await saveCapture('mechanism-pose-mesh', meshWith);
      await saveCapture('mechanism-pose-table', tableWith);
    }

    viewer.stop();
    setCanvasSize(512, 384);
    expect(kept).toEqual(pose);
    expect(results.picked).toBeGreaterThan(100);
    expect(results.components).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
    expect(results.moved.mean).toBeGreaterThan(20);
    // 1.07 times; an elbow that is wrong by 0.3 degrees makes it 2.3.
    expect(results.surfaces.mean).toBeLessThanOrEqual(1.25 * results.rest.mean);
    expect(results.mesh.pixels).toBeGreaterThan(500);
    expect(results.mesh.share).toBeGreaterThanOrEqual(0.99);
    expect(results.table.share).toBeGreaterThanOrEqual(0.94);
  }, 300_000);

  it('should play and drag the joints with no compile and no other table, and come back exactly (I1, I2, I8)', async () => {
    setCanvasSize(256, 192);
    const viewer = await mountViewer(withMechanism(await benchModel('six-axis-arm'), armMechanism), { fov: 40 });
    await viewer.show({ kind: 'table' });
    const presenter = presenterOf();
    const atRest = await capture();
    const compiled = countDevice();
    const { presentedManifest } = viewer.actor.getSnapshot().context;

    sendJoints(viewer, { type: 'play', unitId });
    const revisions = new Set<number>();
    await vi.waitFor(
      () => {
        revisions.add(jointsOf(viewer).revision);
        expect(revisions.size).toBeGreaterThan(5);
      },
      { timeout: 60_000, interval: 1 },
    );
    sendJoints(viewer, { type: 'pause', unitId });
    await drawFrame();
    const played = jointsOf(viewer).coordinates['yaw']!;
    sendJoints(viewer, { type: 'reset', unitId });
    await drawFrame();
    const back = await capture();
    const isBack = back.every((value, index) => value === atRest[index]);

    // A press on the forearm, and a move to the side.
    sendJoints(viewer, { type: 'setDragEnabled', unitId, enabled: true });
    let pressed: readonly [number, number] | undefined;
    for (const [x, y] of gridOf(8)) {
      // oxlint-disable-next-line no-await-in-loop -- One read-back at a time.
      const hit = await viewerPick('table', x, y);
      if (hit !== undefined && getBrepTablePick(hit)?.componentId === 'component:forearm') {
        pressed = [x, y];
        break;
      }
    }
    const [x, y] = pressed!;
    point('pointermove', [x, y]);
    await viewerPick('table', x, y);
    point('pointerdown', [x, y], { buttons: 1 });
    point('pointermove', [x - 20, y + 20], { buttons: 1 });
    point('pointermove', [x - 40, y + 30], { buttons: 1 });
    await drawFrame();
    const dragged = { ...jointsOf(viewer).coordinates };
    point('pointerup', [x - 40, y + 30]);
    sendJoints(viewer, { type: 'reset', unitId });
    await drawFrame();

    const results = { played, dragged, compiled: { ...compiled } };
    evidence['play'] = results;
    console.info(`W42-5 play ${JSON.stringify(results)}`);
    const isSamePresenter = presenterOf() === presenter;
    const isSameBuild = viewer.actor.getSnapshot().context.presentedManifest === presentedManifest;
    viewer.stop();
    setCanvasSize(512, 384);
    expect(played).toBeGreaterThan(0);
    expect(isBack).toBe(true);
    expect(Object.values(dragged).some((value) => Math.abs(value) > 1)).toBe(true);
    expect(compiled).toEqual({ shaderModules: 0, pipelines: 0 });
    expect(isSamePresenter).toBe(true);
    expect(isSameBuild).toBe(true);
    expect(measureInKernel).not.toHaveBeenCalled();
  }, 300_000);

  it('should cut and cap the parts where the joints put them, as the mesh view does (A6)', async () => {
    setCanvasSize(256, 192);
    const solids: readonly ModelBox[] = [
      { name: 'base', min: [0, 0, 0], max: [60, 40, 10], colour: [0.7, 0.4, 0.2], opacity: 1 },
      { name: 'lid', min: [0, 0, 11], max: [60, 40, 21], colour: [0.2, 0.4, 0.7], opacity: 1 },
      { name: 'slider', min: [20, 10, 30], max: [40, 30, 50], colour: [0.2, 0.7, 0.3], opacity: 1 },
    ];
    const mechanism: Mechanism = {
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      root: 'base',
      links: {
        base: { components: ['component:base'] },
        lid: { components: ['component:lid'] },
        slider: { components: ['component:slider'] },
      },
      joints: {
        hinge: {
          type: 'revolute',
          parent: 'base',
          child: 'lid',
          origin: [0, 0, 11],
          axis: [0, -1, 0],
          limits: { lower: 0, upper: 120 },
        },
        rail: {
          type: 'prismatic',
          parent: 'base',
          child: 'slider',
          origin: [0, 0, 30],
          axis: [1, 0, 0],
          limits: { lower: 0, upper: 60 },
        },
      },
    };
    const look = { fov: 40, zoom: 0.8 } satisfies Look;
    const viewer = await mountViewer(withMechanism(boxesModel(solids), mechanism), look);
    const pictures: Record<string, Uint8ClampedArray> = {};
    for (const kind of ['mesh', 'table'] as const) {
      // oxlint-disable no-await-in-loop -- One view after the other.
      await viewer.show({ kind });
      for (const [place, joints] of [
        ['rest', { hinge: 0, rail: 0 }],
        ['posed', { hinge: 50, rail: 0.05 }],
      ] as const) {
        await poseJoints(viewer, joints);
        await rest(viewer);
        pictures[`${kind}-${place}-whole`] = await capture();
        viewer.actor.send({
          type: 'adoptSectionView',
          section: { active: true, cuts: [{ kind: 'plane', plane: 'xz', offset: 0.02, isFlipped: true }] },
        });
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
          { timeout: 120_000, interval: 1 },
        );
        pictures[`${kind}-${place}-cut`] = await capture();
        if (isEvidenceKept) {
          await saveCapture(`mechanism-cut-${place}-${kind}`, pictures[`${kind}-${place}-cut`]!);
        }
        viewer.actor.send({ type: 'adoptSectionView', section: { active: false, cuts: [] } });
        await drawFrame();
      }
      // oxlint-enable no-await-in-loop
    }
    const page = await capturePage();
    // Measured where the joints put them: 20 mm above the base's top, and 10 mm past its end.
    const carriers = new Map<string, Object3D>();
    requireState().scene.traverse((object) => {
      if (getMeasurementSource(object) !== undefined) {
        carriers.set(object.userData['measurementFeatures']?.componentId as string, object);
      }
    });
    const [base, slider] = [carriers.get('component:base')!, carriers.get('component:slider')!];
    const apart = (await getMeasurementSource(base)!.measureBodies(base, slider))!.value;
    const between = (one: string, other: string): ReturnType<typeof difference> =>
      difference(pictures[one]!, pictures[other]!, page);
    const results = {
      whole: between('mesh-posed-whole', 'table-posed-whole'),
      cutAtRest: between('mesh-rest-cut', 'table-rest-cut'),
      cut: between('mesh-posed-cut', 'table-posed-cut'),
      changed: between('table-posed-whole', 'table-posed-cut'),
    };
    evidence['section'] = results;
    console.info(`W42-5 section ${JSON.stringify(results)}`);
    viewer.stop();
    setCanvasSize(512, 384);
    expect(apart).toBeCloseTo(Math.hypot(20, 10), 4);
    expect(results.changed.mean).toBeGreaterThan(5);
    expect(results.whole.mean).toBeLessThanOrEqual(2);
    expect(results.cut.mean).toBeLessThanOrEqual(2);
  }, 300_000);

  it('should send the joints back for a parameter step, and pose the committed table after it', async () => {
    setCanvasSize(128, 96);
    const mechanism: Mechanism = {
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      root: 'ground',
      links: { ground: { components: [] }, box: { components: ['component:node-0'] } },
      joints: {
        spin: { type: 'revolute', parent: 'ground', child: 'box', origin: [0, 0, 0], axis: [0, 0, 1], limits: turning },
      },
    };
    const { content, plan } = await hollowBoxStep(mechanism);
    const viewer = await mountViewer({ table: content }, { fov: 40 });
    await viewer.show({ kind: 'table' });
    const atRest = await capture();
    preview.show({ content, plan });
    await drawFrame();
    const stepped = await capture();
    preview.clear();

    await poseJoints(viewer, { spin: 40 });
    const posed = await capture();
    expect(preview.show({ content, plan })).toBe('drawn');
    const during = jointsOf(viewer).coordinates['spin'];
    await drawFrame();
    const steppedAgain = await capture();
    preview.clear();
    await drawFrame();
    const after = await capture();
    await poseJoints(viewer, { spin: 40 });
    const posedAgain = await capture();
    viewer.stop();
    setCanvasSize(512, 384);
    expect(posed).not.toEqual(atRest);
    expect(during).toBe(0);
    expect(steppedAgain).toEqual(stepped);
    expect(after).toEqual(atRest);
    expect(posedAgain).toEqual(posed);
  }, 300_000);
});
