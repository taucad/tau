import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { BrepTableArtifact } from '@taucad/runtime';
import type { BrepTableLoad, BrepTablePack, loadBrepTableInSlices } from '#graphics/three/materials/brep-table-pack.js';
import type { createBrepTablePresenter } from '#graphics/three/materials/brep-table-presenter.node.js';
import { BrepTableMesh } from '#graphics/three/react/brep-table-mesh.jsx';

const slices = vi.hoisted(() => ({
  /** Loads that have started and not finished, by their bytes. */
  waiting: new Map<Uint8Array<ArrayBuffer>, (load: BrepTableLoad) => void>(),
}));

const frame = vi.hoisted(() => ({ run: (): void => undefined }));

vi.mock('@react-three/fiber', () => {
  const state = {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's own field.
    gl: { backend: { isWebGPUBackend: true, device: { limits: {} } } },
    invalidate: vi.fn<() => void>(),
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
  loadBrepTableInSlices: ((bytes, _options, onLoad) => {
    slices.waiting.set(bytes, onLoad);
    return () => slices.waiting.delete(bytes);
  }) satisfies typeof loadBrepTableInSlices,
}));

const graphics = vi.hoisted(() => ({ send: vi.fn<(event: unknown) => void>() }));

vi.mock('#hooks/use-graphics.jsx', () => ({ useGraphics: () => graphics }));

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

const artifactOf = (content: Uint8Array<ArrayBuffer>): BrepTableArtifact => ({
  mimeType: 'model/vnd.tau.brep-table',
  content,
});

describe('BrepTableMesh', () => {
  beforeEach(() => {
    slices.waiting.clear();
    vi.clearAllMocks();
  });

  it('should keep the table on screen while a later one loads over several frames, and drop a load it outran', () => {
    const [first, second, third] = [new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)];
    const onRefusal = vi.fn<() => void>();
    const finish = (bytes: Uint8Array<ArrayBuffer>): void => {
      act(() => {
        slices.waiting.get(bytes)!({ ok: true, pack: mock<BrepTablePack>(), loadMilliseconds: 0 });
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
      [{ type: 'brepTablePresented', key: 'first' }],
      [{ type: 'brepTablePresented', key: 'third' }],
    ]);

    view.unmount();
    expect(presenter.dispose).toHaveBeenCalledOnce();
  });
});
