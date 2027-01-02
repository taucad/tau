/*
 * A parameter drag through the table view (W43): the real component, loader, presenter and preview in a real React Three
 * Fiber root that draws when the test says so. The renderer is a stub, and the frames asked for are counted.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { act } from '@testing-library/react';
import { createRoot, extend } from '@react-three/fiber';
import { Profiler, StrictMode } from 'react';
import * as THREE from 'three';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { planPreview } from '@taucad/scalar-core';
import { readParametricArtifact, writeParametricArtifact } from '@taucad/brep-table-core';
import type { TracedArtifact } from '@taucad/brep-table-core';
import type { BrepTableArtifact } from '@taucad/runtime';
import { tableWithMechanism } from '#graphics/three/materials/brep-table.test-utils.js';
import type * as presenterModule from '#graphics/three/materials/brep-table-presenter.node.js';
import type { BrepTableMoved } from '#graphics/three/materials/brep-table-preview.js';
import { createBrepTablePreviewSource } from '#graphics/three/materials/brep-table-preview-source.js';
import type {
  BrepTablePresented,
  BrepTablePreviewPlan,
  BrepTablePreviewStep,
} from '#graphics/three/materials/brep-table-preview-source.js';
import { BrepTableMesh } from '#graphics/three/react/brep-table-mesh.jsx';

const graphics = vi.hoisted(() => ({ send: vi.fn<(event: unknown) => void>() }));
vi.mock('#hooks/use-graphics.jsx', () => ({ useGraphics: () => graphics }));

// Pointer, emphasis and edge lines are the hook's own; what a step tells them is checked here.
const follow = vi.hoisted(() => vi.fn<(moved: BrepTableMoved) => void>());
vi.mock('#graphics/three/react/use-brep-table-interaction.js', () => ({
  useBrepTableInteraction: () => ({ handlers: {}, follow }),
}));

/** The joints of the table on screen, which a test moves. */
const joints = vi.hoisted((): { frame: THREE.Object3D | undefined; onPosed: () => void } => ({
  frame: undefined,
  onPosed: () => undefined,
}));
vi.mock('#graphics/three/react/kinematics-viewer.js', () => ({
  useKinematicsViewer({ scene, onPosed }: Readonly<{ scene: THREE.Object3D | undefined; onPosed: () => void }>) {
    joints.frame = scene;
    joints.onPosed = onPosed;
    return { attachScene: () => undefined, onPointerDown: () => undefined };
  },
}));

const followMeasure = vi.hoisted(() => vi.fn<(moved: BrepTableMoved) => void>());
vi.mock('#graphics/three/react/use-brep-table-measure.js', () => ({ useBrepTableMeasure: () => followMeasure }));

const presenters = vi.hoisted((): { last: presenterModule.BrepTablePresenter | undefined; replaced: number } => ({
  last: undefined,
  replaced: 0,
}));
vi.mock('#graphics/three/materials/brep-table-presenter.node.js', async (importActual) => {
  const actual = await importActual<typeof presenterModule>();
  const createBrepTablePresenter: typeof actual.createBrepTablePresenter = (pack) => {
    const presenter = actual.createBrepTablePresenter(pack);
    presenters.last = {
      ...presenter,
      replace(next) {
        presenters.replaced += 1;
        presenter.replace(next);
      },
    };
    return presenters.last;
  };
  return { ...actual, createBrepTablePresenter };
});

const core = '../core/brep-table/src/fixtures/';
const artifactOf = (path: string): BrepTableArtifact => ({
  mimeType: 'model/vnd.tau.brep-table',
  content: new Uint8Array(gunzipSync(readFileSync(`${core}${path}`))),
});
/** One cube as the kernel's plain table, then as the traced artifact of the same build; its width moves one face. */
const plainCube = (): BrepTableArtifact => artifactOf('corpus/positive/cube.tft1.gz');
const tracedCube = (): BrepTableArtifact => artifactOf('artifact/positive/traced-cube.tpa0.gz');
/** The traced cube with a rail it slides along. */
const slidingCube = (): BrepTableArtifact => {
  const read = readParametricArtifact(tracedCube().content);
  if (!read.ok || read.value.capability !== 'traced') {
    throw new Error('no program');
  }
  const { table: _table, structure: _structure, ...program } = read.value;
  const table = tableWithMechanism(plainCube().content, {
    schemaVersion: 1,
    units: { length: 'mm', angle: 'deg' },
    root: 'ground',
    links: { ground: { components: [] }, cube: { components: ['component-cube'] } },
    joints: { rail: { type: 'prismatic', parent: 'ground', child: 'cube', origin: [0, 0, 0], axis: [1, 0, 0] } },
  });
  const written = writeParametricArtifact({ ...program, table });
  if (!written.ok) {
    throw new Error(written.issues[0].code);
  }
  return { mimeType: 'model/vnd.tau.brep-table', content: written.value };
};
const hollowBox = (): BrepTableArtifact => artifactOf('tables/hollow-box.tft1.gz');

const createStage = async ({ isStrict = false } = {}) => {
  const canvas = document.createElement('canvas');
  const root = createRoot(canvas);
  await act(async () => {
    await root.configure({
      frameloop: 'never',
      size: { width: 80, height: 60, top: 0, left: 0 },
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
  const preview = createBrepTablePreviewSource();
  const presented: BrepTablePresented[] = [];
  const counts = { renders: 0, frames: 0 };
  let store: ReturnType<typeof root.render>;
  await act(async () => {
    store = root.render(undefined);
  });
  // Before the table mounts, so it asks this one for its frames.
  const { invalidate } = store!.getState();
  store!.setState({
    invalidate(...parameters) {
      counts.frames += 1;
      invalidate(...parameters);
    },
  });
  return {
    preview,
    presented,
    counts,
    async show(artifact: BrepTableArtifact, key: string, { isFramed = true, isHeard = true } = {}): Promise<void> {
      const mesh = (
        <Profiler
          id='table'
          onRender={() => {
            counts.renders += 1;
          }}
        >
          <BrepTableMesh
            artifact={artifact}
            artifactKey={key}
            sourceFile='model.ts'
            preview={preview}
            onPresented={
              isHeard
                ? (next) => {
                    presented.push(next);
                  }
                : undefined
            }
          />
        </Profiler>
      );
      await act(async () => {
        store = root.render(isStrict ? <StrictMode>{mesh}</StrictMode> : mesh);
      });
      // A cold load can take more than one slice, and its frame has to come after it.
      await vi.waitFor(async () => {
        await act(async () => {
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        if (isHeard) {
          expect(presented.at(-1)?.content).toBe(artifact.content);
        } else {
          expect(presenters.last).toBeDefined();
        }
      });
      if (isFramed) {
        await act(async () => {
          store.getState().advance(performance.now());
        });
      }
    },
    async close(): Promise<void> {
      await act(async () => {
        root.unmount();
      });
    },
  };
};

const planAt = (presented: BrepTablePresented | undefined, width: number): BrepTablePreviewPlan => {
  const plan = planPreview(presented!.artifact as TracedArtifact, { '/width': width });
  if (plan.lane !== 'program') {
    throw new Error('the kernel lane');
  }
  return plan;
};

/** An estimate drawn on a table that need have no program: the traced cube's own words and values stand in for it. */
const estimateAt = (presented: BrepTablePresented, traced: BrepTablePresented) => {
  const outputs = [...(traced.artifact as TracedArtifact).outputs];
  return (width: number): BrepTablePreviewStep => ({
    content: presented.content,
    outputs,
    plan: planAt(traced, width),
  });
};

/** Moves the cube along its rail. */
const poseCube = (metres: number): Uint32Array => {
  const [marker] = joints.frame!.children;
  marker!.matrix.makeTranslation(metres, 0, 0);
  joints.onPosed();
  return drawnWords();
};

const drawnWords = (): Uint32Array => new Uint32Array(presenters.last!.pack().words);
const keysTold = (): unknown[] => graphics.send.mock.calls.map(([event]) => (event as { key: string }).key);

describe('BrepTableMesh with a parameter preview', () => {
  beforeAll(() => {
    // oxlint-disable-next-line @typescript-eslint/naming-convention -- React Three Fiber's element names.
    extend({ Group: THREE.Group });
  });
  beforeEach(() => {
    presenters.replaced = 0;
    graphics.send.mockClear();
    follow.mockClear();
  });

  it('should add the program of a second answer with the same table, with no upload, and tell the machine in one frame', async () => {
    const stage = await createStage();
    await stage.show(plainCube(), 'plain');
    const pack = presenters.last!.pack();
    const writeWords = vi.spyOn(presenters.last!, 'writeWords');
    const { frames } = stage.counts;
    const traced = tracedCube();
    await stage.show(traced, 'traced');

    expect(presenters.last!.pack()).toBe(pack);
    expect(presenters.replaced).toBe(0);
    expect(writeWords).not.toHaveBeenCalled();
    expect(stage.counts.frames).toBe(frames + 1);
    expect(keysTold()).toEqual(['plain', 'traced']);
    expect(stage.presented.map(({ artifact }) => artifact?.capability)).toEqual([undefined, 'traced']);
    expect(stage.presented[1]!.content).toBe(traced.content);
    await stage.close();
  });

  it('should present the table it read when the pack on screen already draws it', async () => {
    const stage = await createStage();
    await stage.show(plainCube(), 'plain');
    const pack = presenters.last!.pack();
    const again = plainCube();
    await stage.show(again, 'again');

    expect(presenters.last!.pack()).toBe(pack);
    // The name and build metadata in the header can differ where the drawn words do not.
    expect(stage.presented[1]!.table.bytes.buffer).toBe(again.content.buffer);
    await stage.close();
  });

  it('should report the table already on screen once a host starts to listen, and not again for a new callback', async () => {
    presenters.last = undefined;
    const stage = await createStage();
    const plain = plainCube();
    await stage.show(plain, 'plain', { isHeard: false });
    expect(stage.presented).toEqual([]);
    await stage.show(plain, 'plain');
    expect(stage.presented.map(({ content }) => content)).toEqual([plain.content]);
    await stage.show(plain, 'plain');
    expect(stage.presented).toHaveLength(1);
    await stage.close();
  });

  it('should tell the machine of the second answer alone when it comes before the first was drawn', async () => {
    const stage = await createStage();
    await stage.show(plainCube(), 'plain', { isFramed: false });
    await stage.show(tracedCube(), 'traced');

    expect(keysTold()).toEqual(['traced']);
    await stage.close();
  });

  it('should draw a step with one frame and no React render, and bring the committed words back on a clear', async () => {
    const stage = await createStage();
    const traced = tracedCube();
    await stage.show(plainCube(), 'plain');
    await stage.show(traced, 'traced');
    const committed = drawnWords();
    const { renders, frames } = stage.counts;
    const { content } = traced;

    expect(stage.preview.show({ content, plan: planAt(stage.presented[1], 12) })).toBe('drawn');
    expect(drawnWords()).not.toEqual(committed);
    expect(stage.counts).toEqual({ renders, frames: frames + 1 });
    expect(follow.mock.calls.map(([{ isCommitted, faces }]) => [isCommitted, faces.length > 0])).toEqual([
      [false, true],
    ]);
    expect(stage.preview.show({ content: new Uint8Array(content), plan: planAt(stage.presented[1], 14) })).toBe(
      'waiting',
    );
    expect(stage.counts.frames).toBe(frames + 1);

    stage.preview.clear();
    expect(drawnWords()).toEqual(committed);
    expect(follow.mock.lastCall![0].isCommitted).toBe(true);
    expect(followMeasure.mock.calls).toEqual(follow.mock.calls);
    expect(stage.counts).toEqual({ renders, frames: frames + 2 });
    stage.preview.clear();
    expect(stage.counts.frames).toBe(frames + 2);
    await stage.close();
  });

  it('should pose its parts with no React render, give way to a step, and take the pose the joints have when the drag ends', async () => {
    const stage = await createStage();
    const traced = slidingCube();
    await stage.show(traced, 'traced');
    const committed = drawnWords();
    const { renders } = stage.counts;
    const step = (width: number): Uint32Array => {
      const plan = planAt(stage.presented[0], width);
      expect(stage.preview.show({ content: traced.content, plan })).toBe('drawn');
      return drawnWords();
    };
    const stepped = step(12);
    stage.preview.clear();
    follow.mockClear();
    followMeasure.mockClear();

    const posed = poseCube(0.02);
    expect(posed).not.toEqual(committed);
    // The edge lines go with the parts; measuring hears of the pose from the joints, not as a parameter preview.
    expect(follow.mock.calls.map(([{ faces, instances }]) => [faces, [...instances]])).toEqual([[[], [0]]]);
    expect(followMeasure).not.toHaveBeenCalled();

    expect(step(12)).toEqual(stepped);
    expect(poseCube(0.03)).toEqual(stepped);
    stage.preview.clear();
    const later = drawnWords();
    expect(later).not.toEqual(posed);
    expect(later).not.toEqual(committed);
    expect(poseCube(0.03)).toEqual(later);
    expect(poseCube(0.02)).toEqual(posed);
    expect(poseCube(0)).toEqual(committed);
    expect(stage.counts.renders).toBe(renders);

    // The same table again keeps its parts where they are; the table goes back as it was when it leaves.
    poseCube(0.02);
    const { frame } = joints;
    await stage.show(slidingCube(), 'again');
    expect(joints.frame).toBe(frame);
    expect(drawnWords()).toEqual(posed);
    await stage.close();
    expect(drawnWords()).toEqual(committed);
  });

  it('should bring the pose back when the first step over it is refused, by the program or as an estimate', async () => {
    const stage = await createStage();
    const traced = slidingCube();
    await stage.show(traced, 'traced');
    const posed = poseCube(0.02);
    const [presented] = stage.presented;
    /** More than a 32-bit number holds. */
    const refused = ({ outputs, ...plan }: BrepTablePreviewPlan): BrepTablePreviewPlan => ({
      ...plan,
      outputs: outputs.map(() => 1e39),
    });

    const program = { content: traced.content, plan: planAt(presented, 12) };
    expect(stage.preview.show({ ...program, plan: refused(program.plan) })).toBe('refused');
    expect(drawnWords()).toEqual(posed);
    const estimate = estimateAt(presented!, presented!)(12);
    expect(stage.preview.show({ ...estimate, plan: refused(estimate.plan) })).toBe('refused');
    expect(drawnWords()).toEqual(posed);

    // After one that was drawn, that one stays: the joints are behind it.
    stage.preview.show(program);
    const stepped = drawnWords();
    expect(stepped).not.toEqual(posed);
    expect(stage.preview.show({ ...program, plan: refused(program.plan) })).toBe('refused');
    expect(drawnWords()).toEqual(stepped);
    await stage.close();
  });

  it('should make no markers for a table with no mechanism, and new ones when it comes to have one', async () => {
    const stage = await createStage();
    await stage.show(tracedCube(), 'traced');
    const committed = drawnWords();
    expect(joints.frame).toBeUndefined();
    joints.onPosed();
    expect(drawnWords()).toEqual(committed);
    await stage.show(slidingCube(), 'sliding');
    expect(joints.frame!.children).toHaveLength(1);
    expect(poseCube(0.02)).not.toEqual(committed);
    await stage.show(tracedCube(), 'again');
    expect(joints.frame).toBeUndefined();
    expect(drawnWords()).toEqual(committed);
    await stage.close();
  });

  it('should give way to an artifact that arrives during a preview, of another table or of the committed one', async () => {
    const stage = await createStage();
    const traced = tracedCube();
    await stage.show(traced, 'traced');
    const committed = drawnWords();
    const [presented] = stage.presented;
    stage.preview.show({ content: traced.content, plan: planAt(presented, 12) });

    // The same values committed again: the words are the committed ones, and the older program draws no more.
    const again = tracedCube();
    await stage.show(again, 'again');
    expect(presenters.replaced).toBe(0);
    expect(drawnWords()).toEqual(committed);
    expect(stage.preview.show({ content: traced.content, plan: planAt(presented, 12) })).toBe('waiting');
    expect(drawnWords()).toEqual(committed);

    expect(stage.preview.show({ content: again.content, plan: planAt(stage.presented[1], 12) })).toBe('drawn');
    const box = hollowBox();
    await stage.show(box, 'box');
    expect(presenters.replaced).toBe(1);
    const { table, words, wordCount } = presenters.last!.pack();
    expect(words.subarray(0, wordCount)).toEqual(table.surfaceBlock);
    stage.preview.clear();
    expect(words.subarray(0, wordCount)).toEqual(table.surfaceBlock);
    await stage.close();
  });

  it('should draw a step that came before its artifact, once that is on screen', async () => {
    const stage = await createStage({ isStrict: true });
    const traced = tracedCube();
    await stage.show(plainCube(), 'plain');
    const committed = drawnWords();
    const read = readParametricArtifact(traced.content);
    const artifact = read.ok ? read.value : undefined;
    const plan = planAt({ content: traced.content, table: artifact!.table, artifact: artifact! }, 12);
    expect(stage.preview.show({ content: traced.content, plan })).toBe('waiting');
    expect(drawnWords()).toEqual(committed);
    await stage.show(traced, 'traced');
    expect(drawnWords()).not.toEqual(committed);
    await stage.close();
  });

  it('should draw an estimate on a table with no program as the program would, with no React render', async () => {
    const stage = await createStage();
    const traced = tracedCube();
    await stage.show(traced, 'traced');
    const programmed = [12, 13].map((width) => {
      stage.preview.show({ content: traced.content, plan: planAt(stage.presented[0], width) });
      return drawnWords();
    });
    const plain = plainCube();
    await stage.show(plain, 'plain');
    const committed = drawnWords();
    const stepAt = estimateAt(stage.presented[1]!, stage.presented[0]!);
    const { renders, frames } = stage.counts;
    follow.mockClear();

    for (const [index, width] of [12, 13].entries()) {
      expect(stage.preview.show(stepAt(width))).toBe('drawn');
      expect(drawnWords()).toEqual(programmed[index]);
    }
    expect(follow).toHaveBeenCalledTimes(2);
    expect(stage.counts).toEqual({ renders, frames: frames + 2 });

    stage.preview.clear();
    expect(drawnWords()).toEqual(committed);
    expect(follow.mock.lastCall![0].isCommitted).toBe(true);
    await stage.close();
  });

  it('should bring back every committed word when an estimate and the program take turns', async () => {
    const stage = await createStage();
    const traced = tracedCube();
    await stage.show(traced, 'traced');
    const committed = drawnWords();
    const [presented] = stage.presented;
    const stepAt = estimateAt(presented!, presented!);

    stage.preview.show({ content: traced.content, plan: planAt(presented, 12) });
    const programmed = drawnWords();
    expect(stage.preview.show(stepAt(13))).toBe('drawn');
    expect(stage.preview.show({ content: traced.content, plan: planAt(presented, 12) })).toBe('drawn');
    expect(drawnWords()).toEqual(programmed);
    expect(stage.preview.show(stepAt(13))).toBe('drawn');
    stage.preview.clear();
    expect(drawnWords()).toEqual(committed);
    await stage.close();
  });
});
