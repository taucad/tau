/*
 * What the stage measures when a table replaces another: the real bounds hook, graphics machine, framing and camera, the
 * real loader and presenter in a real React Three Fiber root. Only the renderer is a stub, and the loader's clock, so a
 * later table always takes several frames.
 */
import { act } from '@testing-library/react';
import { createRoot, extend } from '@react-three/fiber';
import { useRef } from 'react';
import * as THREE from 'three';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { BrepTableArtifact } from '@taucad/runtime';
import type { Mechanism } from '@taucad/kinematics';
import type { loadBrepTableInSlices } from '#graphics/three/materials/brep-table-pack.js';
import { bezierRecord, bezierTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { BrepTableMesh } from '#graphics/three/react/brep-table-mesh.jsx';
import { useGeometryBounds } from '#graphics/three/use-geometry-bounds.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine, selectPresentedGeometryKey } from '#machines/graphics.machine.js';
import { poseQuiet } from '#machines/pose-observer.js';

const slices = vi.hoisted(() => ({ waiting: new Set<() => void>(), isSlow: false }));

vi.mock('#graphics/three/materials/brep-table-pack.js', async (importActual) => {
  const actual = await importActual<{ loadBrepTableInSlices: typeof loadBrepTableInSlices }>();
  // oxlint-disable-next-line max-params -- The loader's own parameters.
  const load: typeof loadBrepTableInSlices = (bytes, options, onLoad) => {
    let time = 0;
    return actual.loadBrepTableInSlices(bytes, options, onLoad, {
      now() {
        time += slices.isSlow ? 100 : 0;
        return time;
      },
      later(resume) {
        slices.waiting.add(resume);
        return () => slices.waiting.delete(resume);
      },
    });
  };
  return { ...actual, loadBrepTableInSlices: load };
});

/** A swept patch 6 mm by 3 mm by about twice `height`, scaled by `size`. */
const tableOf = (size: number): BrepTableArtifact => ({
  mimeType: 'model/vnd.tau.brep-table',
  content: new Uint8Array(
    bezierTable(
      bezierRecord([6, 3], [sweptNet(1).map(([x, y, z, w]) => [x * size, y * size, z * size, w] as const)]).words,
      1,
    ).bytes,
  ),
});

/** Bytes that are no table. */
const broken: BrepTableArtifact = { mimeType: 'model/vnd.tau.brep-table', content: new Uint8Array(16) };

function Stage({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- React refs use null
  const [inner, outer] = [useRef<THREE.Group | null>(null), useRef<THREE.Group | null>(null)];
  useGeometryBounds(inner, outer);
  return (
    <group ref={outer}>
      <group ref={inner}>{children}</group>
    </group>
  );
}

const createStage = async () => {
  const canvas = document.createElement('canvas');
  const root = createRoot(canvas);
  const measured: Array<Readonly<{ key: string; radius: number }>> = [];
  const graphics = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => true }) } }),
    {
      input: {},
      inspect(inspection) {
        if (inspection.type === '@xstate.transition' && inspection.actorRef === graphics) {
          const event = inspection.event as { type: string; key: string; radius: number };
          if (event.type === 'geometryBoundsMeasured') {
            measured.push({ key: event.key, radius: event.radius });
          }
        }
      },
    },
  );
  graphics.start();
  await act(async () => {
    await root.configure({
      frameloop: 'never',
      size: { width: 800, height: 600, top: 0, left: 0 },
      gl: {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's own field.
        backend: { isWebGPUBackend: true, device: { limits: {} } },
        domElement: canvas,
        render: vi.fn(),
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        dispose: vi.fn(),
      } as unknown as THREE.WebGLRenderer,
    });
  });
  let store: ReturnType<typeof root.render> | undefined;
  let time = 0;
  /** Draws a frame. */
  const frame = async (): Promise<void> => {
    await act(async () => {
      time += 16;
      store!.getState().advance(time);
    });
  };
  const render = (children: React.ReactNode): void => {
    store = root.render(
      <KeyboardProvider>
        <GraphicsProvider graphicsRef={graphics}>
          <Stage>{children}</Stage>
        </GraphicsProvider>
      </KeyboardProvider>,
    );
  };
  const draw = async (children: React.ReactNode): Promise<void> => {
    await act(async () => {
      render(children);
    });
  };
  return {
    graphics,
    measured,
    frame,
    draw,
    /** The host shows a table: the machine hears of the artifact, and the table mesh gets it. */
    async show(key: string, artifact: BrepTableArtifact): Promise<void> {
      await act(async () => {
        graphics.send({ type: 'updateArtifact', artifact, hash: key, sourceFile: 'model.ts' });
      });
      await draw(<BrepTableMesh artifact={artifact} artifactKey={key} />);
    },
    /** The table in flight loads, and the host shows the next one before React commits it. */
    async settleThenShow(key: string, artifact: BrepTableArtifact): Promise<void> {
      await act(async () => {
        while (slices.waiting.size > 0) {
          const [resume] = slices.waiting;
          slices.waiting.clear();
          resume!();
        }
        graphics.send({ type: 'updateArtifact', artifact, hash: key, sourceFile: 'model.ts' });
        render(<BrepTableMesh artifact={artifact} artifactKey={key} />);
      });
    },
    /** Draws frames until the table in flight is loaded, and returns how many. */
    async finish(): Promise<number> {
      let frames = 0;
      for (; slices.waiting.size > 0; frames++) {
        // oxlint-disable-next-line no-await-in-loop -- A frame between two slices.
        await frame();
        // oxlint-disable-next-line no-await-in-loop -- One slice after another.
        await act(async () => {
          const [resume] = slices.waiting;
          slices.waiting.clear();
          resume!();
        });
      }
      await frame();
      return frames;
    },
    view: () => {
      const { target, verticalSpan } = graphics.getSnapshot().context.cameraRef.getSnapshot().context.view;
      return { target, verticalSpan };
    },
    async close(): Promise<void> {
      await act(async () => {
        root.unmount();
      });
      graphics.stop();
    },
  };
};

/** The radius of a table of a size, in metres. */
const radiusOf = async (size: number): Promise<number> => {
  const stage = await createStage();
  slices.isSlow = false;
  await stage.show('alone', tableOf(size));
  await stage.frame();
  await stage.close();
  expect(stage.measured).toHaveLength(1);
  return stage.measured[0]!.radius;
};

describe('the bounds the stage measures for a BRep table', () => {
  beforeAll(() => {
    // oxlint-disable-next-line @typescript-eslint/naming-convention -- React Three Fiber's element names.
    extend({ Group: THREE.Group, Mesh: THREE.Mesh });
  });
  beforeEach(() => {
    slices.isSlow = false;
    slices.waiting.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be the bounds of the new table when it arrives as the load before it settles', async () => {
    const large = await radiusOf(50);
    const stage = await createStage();
    await stage.show('a', tableOf(10));
    await stage.frame();
    slices.isSlow = true;
    await stage.show('b', tableOf(20));
    await stage.settleThenShow('c', tableOf(50));
    await stage.frame();
    expect(selectPresentedGeometryKey(stage.graphics.getSnapshot())).not.toBe('c');

    await stage.finish();
    await stage.frame();
    expect(stage.measured.at(-1)).toEqual({ key: 'c', radius: large });
    await stage.close();
  });

  it('should be the bounds of the new table, once, when it replaces one that stays on screen while it loads', async () => {
    const [small, large] = [await radiusOf(10), await radiusOf(50)];
    const stage = await createStage();
    // The stage is mounted before the table view, as when a person switches to it.
    await stage.draw(undefined);
    await stage.frame();
    await stage.show('a', tableOf(10));
    await stage.frame();
    const framed = stage.view();

    slices.isSlow = true;
    await stage.show('b', tableOf(50));
    expect(selectPresentedGeometryKey(stage.graphics.getSnapshot())).toBe('a');
    expect(await stage.finish()).toBeGreaterThan(1);

    // Measured in the first frame that shows it, and not again.
    const measured = [
      { key: 'a', radius: small },
      { key: 'b', radius: large },
    ];
    expect(stage.measured).toEqual(measured);
    await stage.frame();
    expect(stage.measured).toEqual(measured);
    expect(large).toBeCloseTo(5 * small, 6);
    expect(stage.view().verticalSpan).toBeGreaterThan(3 * framed.verticalSpan);
    const { requestedRevision, presentedRevision } = stage.graphics.getSnapshot().context.gltfPresentation;
    expect(presentedRevision).toBe(requestedRevision);
    await stage.close();
  });

  it('should follow a table to a mesh and a mesh to a table that loads over several frames', async () => {
    const [small, large] = [await radiusOf(10), await radiusOf(50)];
    const stage = await createStage();
    await stage.show('a', tableOf(10));
    await stage.frame();

    const glb = { mimeType: 'model/gltf-binary', content: new Uint8Array(4) } as const;
    await act(async () => {
      stage.graphics.send({ type: 'updateArtifact', artifact: glb, hash: 'mesh', sourceFile: 'model.ts' });
    });
    // The mesh view loads its scene later, and draws nothing until then.
    await stage.draw(undefined);
    await stage.frame();
    await stage.draw(<primitive object={new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2))} />);
    await stage.frame();

    slices.isSlow = true;
    await stage.show('b', tableOf(50));
    expect(await stage.finish()).toBeGreaterThan(1);

    expect(stage.measured).toEqual([
      { key: 'a', radius: small },
      { key: 'mesh', radius: Math.sqrt(3) },
      { key: 'b', radius: large },
    ]);
    await stage.close();
  });

  it('should be the bounds of the drawn table, under its own key, when a pose settles while the next one loads', async () => {
    const [small, large] = [await radiusOf(10), await radiusOf(50)];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const mechanism: Mechanism = {
      schemaVersion: 1,
      units: { length: 'm', angle: 'rad' },
      root: 'base',
      links: { base: { components: ['component:base'] }, arm: { components: ['component:arm'] } },
      joints: { hinge: { type: 'revolute', parent: 'base', child: 'arm', origin: [0, 0, 0], axis: [0, 0, 1] } },
    };
    const stage = await createStage();
    await stage.show('a', tableOf(10));
    await stage.frame();

    slices.isSlow = true;
    await stage.show('b', tableOf(50));
    await act(async () => {
      const kinematics = stage.graphics.getSnapshot().context.kinematicsRef;
      kinematics.send({ type: 'loadMechanism', unitId: 'unit:a', mechanism });
      kinematics.send({ type: 'setCoordinate', unitId: 'unit:a', id: 'hinge', value: 0.5 });
      vi.advanceTimersByTime(poseQuiet);
    });
    await stage.frame();
    expect(stage.measured).toEqual([
      { key: 'a', radius: small },
      { key: 'a', radius: small },
    ]);
    await stage.finish();

    expect(stage.measured.slice(2)).toEqual([{ key: 'b', radius: large }]);
    await stage.close();
  });

  it('should leave the camera alone for a small parameter step, and refit once the steps add up to over a tenth', async () => {
    const stage = await createStage();
    await stage.show('0', tableOf(10));
    await stage.frame();
    const framed = stage.view();
    slices.isSlow = true;
    const spans: number[] = [];
    for (const [step, size] of [10.2, 10.4, 10.8].entries()) {
      // oxlint-disable-next-line no-await-in-loop -- One parameter step after another.
      await stage.show(String(step + 1), tableOf(size));
      // oxlint-disable-next-line no-await-in-loop -- One parameter step after another.
      await stage.finish();
      spans.push(stage.view().verticalSpan / framed.verticalSpan);
    }

    // As when a table was drawn in the commit that brought it: each is measured once, against the last one framed.
    expect(stage.measured.map(({ key }) => key)).toEqual(['0', '1', '2', '3']);
    expect(spans.slice(0, 2)).toEqual([1, 1]);
    expect(spans[2]).toBeCloseTo(1.08, 3);
    await stage.close();
  });

  it('should keep the camera when a table is refused, and measure the table after it', async () => {
    const stage = await createStage();
    await stage.show('a', tableOf(10));
    await stage.frame();
    const framed = stage.view();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await stage.show('refused', broken);
    await stage.frame();
    expect(selectPresentedGeometryKey(stage.graphics.getSnapshot())).toBe('refused');
    expect(stage.view()).toEqual(framed);

    slices.isSlow = true;
    await stage.show('b', tableOf(50));
    await stage.finish();
    expect(stage.measured.map(({ key }) => key)).toEqual(['a', 'b']);
    await stage.close();
  });
});
