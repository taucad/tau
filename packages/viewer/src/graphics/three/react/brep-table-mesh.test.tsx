import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { FaceTable } from '@taucad/brep-table-core';
import type { BrepTableArtifact } from '@taucad/runtime';
import type { BrepTableLoad, BrepTablePack, loadBrepTableInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePresented } from '#graphics/three/materials/brep-table-preview-source.js';
import { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { BrepTableMesh } from '#graphics/three/react/brep-table-mesh.jsx';

const slices = vi.hoisted(() => ({
  /** Loads that have started and not finished, by their bytes. */
  waiting: new Map<Uint8Array<ArrayBuffer>, (load: BrepTableLoad) => void>(),
  /** Loads that finish in the slice that starts them. */
  immediate: new Map<Uint8Array<ArrayBuffer>, BrepTableLoad>(),
  /** The pack on screen each load was offered. */
  shown: new Map<Uint8Array<ArrayBuffer>, unknown>(),
}));

/** The canvas's device, which a test can replace. */
// eslint-disable-next-line @typescript-eslint/naming-convention -- Three's own field.
const canvas = vi.hoisted(() => ({ backend: { isWebGPUBackend: true, device: { limits: {} } } }));

const frame = vi.hoisted(() => ({ run: (): void => undefined }));

vi.mock('@react-three/fiber', () => {
  const state = {
    gl: canvas,
    invalidate: vi.fn<() => void>(),
    scene: {},
  };
  return {
    useThree: (select: (value: typeof state) => unknown) => select(state),
    useFrame(callback: () => void) {
      frame.run = callback;
    },
    flushSync(run: () => void) {
      run();
    },
  };
});

vi.mock('#graphics/three/materials/brep-table-pack.js', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  loadBrepTableInSlices: ((bytes, options, onLoad) => {
    slices.shown.set(bytes, options.shown);
    const load = slices.immediate.get(bytes);
    if (load !== undefined) {
      onLoad(load);
      return () => undefined;
    }
    slices.waiting.set(bytes, onLoad);
    return () => slices.waiting.delete(bytes);
  }) satisfies typeof loadBrepTableInSlices,
}));

const graphics = vi.hoisted(() => ({ send: vi.fn<(event: unknown) => void>() }));

vi.mock('#hooks/use-graphics.jsx', () => ({ useGraphics: () => graphics }));

// Pointer, emphasis and edge lines are the hook's own (use-brep-table-interaction.browser.test.tsx).
const interaction = vi.hoisted(() => ({ isReplaced: undefined as boolean | undefined }));
vi.mock('#graphics/three/react/use-brep-table-interaction.js', () => ({
  useBrepTableInteraction({ isReplaced }: Readonly<{ isReplaced: boolean }>) {
    interaction.isReplaced = isReplaced;
    return { handlers: {}, follow: vi.fn<() => void>() };
  },
}));

// The joints' clock, drag and adapter are the hook's own (brep-table-mechanism.browser.test.tsx).
vi.mock('#graphics/three/react/kinematics-viewer.js', () => ({
  useKinematicsViewer: () => ({ attachScene: () => undefined, onPointerDown: () => undefined }),
}));

vi.mock('#graphics/three/materials/brep-table-pose.js', () => ({
  createBrepTablePose: () => ({ frame: { uuid: 'pose' }, outputs: [], plan: () => undefined }),
}));

// What the measure tool gets is that hook's own (brep-table-measure.browser.test.tsx).
vi.mock('#graphics/three/react/use-brep-table-measure.js', () => ({
  useBrepTableMeasure: () => vi.fn<() => void>(),
}));

const manifest = vi.hoisted(() => ({ rootId: 'root' }));
vi.mock('#graphics/metadata/brep-table-component-manifest.js', () => ({
  createBrepTableComponents: () => ({ manifest, componentIds: new Map() }),
}));

const presenter = vi.hoisted(() => {
  let current: unknown;
  return {
    mesh: {},
    show(pack: unknown) {
      current = pack;
    },
    pack: () => current,
    replace: vi.fn<(pack: unknown) => void>((pack) => {
      current = pack;
    }),
    dispose: vi.fn<() => void>(),
  };
});

vi.mock('#graphics/three/materials/brep-table-presenter.node.js', () => ({
  createBrepTablePresenter: vi.fn<(pack: unknown) => unknown>((pack) => {
    presenter.show(pack);
    return presenter;
  }) as unknown as typeof createBrepTablePresenter,
}));

const refused: BrepTableLoad = {
  ok: false,
  refusal: { code: 'BREP_TABLE_INVALID', detail: '', message: '', issues: [] },
  loadMilliseconds: 0,
};

const artifactOf = (content: Uint8Array<ArrayBuffer>): BrepTableArtifact => ({
  mimeType: 'model/vnd.tau.brep-table',
  content,
});

describe('BrepTableMesh', () => {
  beforeEach(() => {
    slices.waiting.clear();
    slices.immediate.clear();
    slices.shown.clear();
    vi.clearAllMocks();
  });

  it('should keep the table on screen while a later one loads over several frames, and drop a load it outran', () => {
    const [first, second, third] = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)];
    const onRefusal = vi.fn<() => void>();
    const finish = (bytes: Uint8Array<ArrayBuffer>): void => {
      act(() => {
        slices.waiting.get(bytes)!({
          ok: true,
          pack: mock<BrepTablePack>(),
          table: mock<FaceTable>(),
          loadMilliseconds: 0,
        });
      });
      frame.run();
    };
    const view = render(<BrepTableMesh artifact={artifactOf(first)} artifactKey='first' onRefusal={onRefusal} />);
    const isDrawn = (): boolean => view.container.querySelector('primitive') !== null;

    expect(isDrawn()).toBe(false);
    finish(first);
    expect(isDrawn()).toBe(true);

    // A new object around the same bytes does not load them again.
    slices.waiting.clear();
    view.rerender(<BrepTableMesh artifact={artifactOf(first)} artifactKey='first' onRefusal={onRefusal} />);
    expect(slices.waiting.size).toBe(0);

    view.rerender(<BrepTableMesh artifact={artifactOf(second)} artifactKey='second' onRefusal={onRefusal} />);
    expect(isDrawn()).toBe(true);
    expect(presenter.replace).not.toHaveBeenCalled();
    view.rerender(<BrepTableMesh artifact={artifactOf(third)} artifactKey='third' onRefusal={onRefusal} />);
    expect([...slices.waiting.keys()]).toEqual([third]);
    finish(third);
    expect(presenter.replace).toHaveBeenCalledOnce();
    // The machine hears of each table once it is on screen, and never of the one that was outrun.
    expect(graphics.send.mock.calls).toEqual([
      [{ type: 'brepTablePresented', key: 'first', unitId: 'geometry:first', manifest }],
      [{ type: 'brepTablePresented', key: 'third', unitId: 'geometry:third', manifest }],
    ]);

    view.unmount();
    expect(presenter.dispose).toHaveBeenCalledOnce();
  });

  it.each([
    { outcome: 'is drawn', isRefused: false },
    { outcome: 'is refused', isRefused: true },
  ])('should present a load with its own bytes when the next artifact $outcome in the same commit', ({ isRefused }) => {
    const [second, third] = [new Uint8Array(1), new Uint8Array(1)];
    const [secondPack, thirdPack] = [mock<BrepTablePack>(), mock<BrepTablePack>()];
    const secondTable = mock<FaceTable>();
    const presented: Array<Pick<BrepTablePresented, 'content' | 'table'>> = [];
    const mesh = (content: Uint8Array<ArrayBuffer>, key: string): React.JSX.Element => (
      <BrepTableMesh
        artifact={artifactOf(content)}
        artifactKey={key}
        onPresented={(next) => {
          presented.push(next);
        }}
      />
    );
    const view = render(mesh(second, 'second'));
    slices.immediate.set(
      third,
      isRefused ? refused : { ok: true, pack: thirdPack, table: mock<FaceTable>(), loadMilliseconds: 0 },
    );
    // One batch: the load of the second settles, and the third arrives.
    act(() => {
      slices.waiting.get(second)!({ ok: true, pack: secondPack, table: secondTable, loadMilliseconds: 0 });
      view.rerender(mesh(third, 'third'));
    });
    frame.run();

    expect(presented.map(({ content }) => (content === second ? 'second' : 'third'))).toEqual(
      isRefused ? ['second'] : ['second', 'third'],
    );
    expect(presented[0]!.table).toBe(secondTable);
    expect(graphics.send.mock.calls).toEqual([
      [{ type: 'brepTablePresented', key: 'third', ...(isRefused ? {} : { unitId: 'geometry:third', manifest }) }],
    ]);
    view.unmount();
  });

  it('should say that the table on screen is being replaced from the next artifact until its load settles, or it is withdrawn', () => {
    const [first, second] = [new Uint8Array(1), new Uint8Array(1)];
    const pack = mock<BrepTablePack>();
    const settle = (bytes: Uint8Array<ArrayBuffer>): void => {
      act(() => {
        slices.waiting.get(bytes)!({ ok: true, pack, table: mock<FaceTable>(), loadMilliseconds: 0 });
      });
    };
    const view = render(<BrepTableMesh artifact={artifactOf(first)} />);
    settle(first);
    expect(interaction.isReplaced).toBe(false);
    view.rerender(<BrepTableMesh artifact={artifactOf(second)} />);
    expect(interaction.isReplaced).toBe(true);
    // Back to the artifact on screen, which loads nothing.
    view.rerender(<BrepTableMesh artifact={artifactOf(first)} />);
    expect(interaction.isReplaced).toBe(false);
    view.rerender(<BrepTableMesh artifact={artifactOf(second)} />);
    // The table on screen again, with other bytes.
    settle(second);
    expect(interaction.isReplaced).toBe(false);
    view.unmount();
  });

  it('should report a refusal with the bytes refused when the next artifact is already on its way', () => {
    const [second, third] = [new Uint8Array(1), new Uint8Array(1)];
    const onRefusal = vi.fn<(refusal: unknown, content: unknown) => void>();
    const view = render(<BrepTableMesh artifact={artifactOf(second)} onRefusal={onRefusal} />);
    act(() => {
      slices.waiting.get(second)!(refused);
      view.rerender(<BrepTableMesh artifact={artifactOf(third)} onRefusal={onRefusal} />);
    });

    expect(slices.waiting.has(third)).toBe(true);
    expect(onRefusal).toHaveBeenCalledOnce();
    expect(onRefusal.mock.calls[0]![1]).toBe(second);
    view.unmount();
  });

  it('should give the presenter the upload of a large pack, and free one whose table is never shown', async () => {
    /** Lets the device answer whether it had the memory. */
    const answered = async (): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    const buffers: Array<{ isDestroyed: boolean }> = [];
    const kept = canvas.backend;
    const device = {
      limits: {},
      createBuffer() {
        const buffer = {
          isDestroyed: false,
          destroy() {
            buffer.isDestroyed = true;
          },
        };
        buffers.push(buffer);
        return buffer;
      },
      pushErrorScope: () => undefined,
      popErrorScope: async () => undefined,
      queue: { writeBuffer: () => undefined },
    };
    const backend = { ...kept, device, get: () => ({}) };
    canvas.backend = backend;
    // Each fits the slice that starts it.
    const time = vi.spyOn(performance, 'now').mockReturnValue(0);
    const largeLoad = (): BrepTableLoad => ({
      ok: true,
      pack: Object.assign(mock<BrepTablePack>(), {
        words: new Uint32Array(2 ** 19),
        wordCount: 2 ** 19,
        host: new Uint32Array(64),
      }),
      table: mock<FaceTable>(),
      loadMilliseconds: 0,
    });
    const [first, second, third] = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)];
    slices.immediate.set(first, largeLoad());
    slices.immediate.set(third, largeLoad());
    const view = render(<BrepTableMesh artifact={artifactOf(first)} />);
    await act(answered);
    expect(vi.mocked(createBrepTablePresenter).mock.calls[0]![1]).toBeDefined();
    view.rerender(<BrepTableMesh artifact={artifactOf(second)} />);
    // One batch: the second settles, and the third arrives and settles.
    await act(async () => {
      slices.waiting.get(second)!(largeLoad());
      await answered();
      view.rerender(<BrepTableMesh artifact={artifactOf(third)} />);
      await answered();
    });
    const replaced = presenter.replace.mock.calls as unknown as ReadonlyArray<readonly [unknown, unknown]>;
    expect(replaced.at(-1)![0]).toBe((slices.immediate.get(third) as { pack: unknown }).pack);
    expect(replaced.every(([, upload]) => upload !== undefined)).toBe(true);
    // Two buffers a table. The presenter owns what it was given, and this double frees none of it.
    expect(buffers.map(({ isDestroyed }) => isDestroyed)).toEqual(Array.from({ length: 6 }, () => false));

    // A load that settles as the view goes is never given to a presenter.
    const last = new Uint8Array(1);
    view.rerender(<BrepTableMesh artifact={artifactOf(last)} />);
    await act(async () => {
      slices.waiting.get(last)!(largeLoad());
      await answered();
      view.unmount();
    });
    const given = presenter.replace.mock.calls.length + 1;
    expect(buffers).toHaveLength(8);
    expect(buffers.filter(({ isDestroyed }) => isDestroyed)).toHaveLength(2 * (4 - given));
    time.mockRestore();
    canvas.backend = kept;
  });

  it('should offer a load no pack that another device admitted, also after that device refused a table', () => {
    const [first, second, third] = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)];
    slices.immediate.set(first, {
      ok: true,
      pack: mock<BrepTablePack>(),
      table: mock<FaceTable>(),
      loadMilliseconds: 0,
    });
    slices.immediate.set(second, refused);
    const view = render(<BrepTableMesh artifact={artifactOf(first)} />);
    canvas.backend = { ...canvas.backend, device: { limits: {} } };
    view.rerender(<BrepTableMesh artifact={artifactOf(second)} />);
    view.rerender(<BrepTableMesh artifact={artifactOf(third)} />);

    expect([...slices.shown.values()]).toEqual([undefined, undefined, undefined]);
    view.unmount();
  });
});
