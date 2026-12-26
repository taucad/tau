import { act, renderHook } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Rendering } from '@taucad/runtime';
import { runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import { useShownTable } from '#routes/w.$workspace.$project/use-shown-table.js';

/** The pane's graphics: the table its mesh last settled, whether it drew it, and whether its canvas draws. */
const graphics = vi.hoisted(() => {
  const canvas = { isDrawing: true };
  const snapshot = { hasTag: () => canvas.isDrawing, context: { backend: 'webgpu' } };
  const canvasRef = { getSnapshot: () => snapshot, subscribe: () => ({ unsubscribe: () => undefined }) };
  const context: Record<string, unknown> = {};
  return { canvas, canvasRef, context, listeners: new Set<() => void>() };
});
vi.mock('@taucad/viewer/hooks/use-graphics', () => ({
  useOptionalGraphicsSelector: (select: (state: { context: unknown }) => unknown) =>
    useSyncExternalStore(
      (listener) => {
        graphics.listeners.add(listener);
        return () => graphics.listeners.delete(listener);
      },
      () => select(graphics),
    ),
}));

const settle = (key: string, isDrawn = true): void => {
  act(() => {
    graphics.context = {
      ...graphics.context,
      brepTablePresentedKey: key,
      brepTablePresentedModel: isDrawn ? {} : undefined,
    };
    for (const listener of graphics.listeners) {
      listener();
    }
  });
};

const tableOf = (evaluationId: string, hash = evaluationId): Extract<Rendering, { success: true }> => ({
  success: true,
  requestId: runtimeRequestIdSchema.parse(`request-${evaluationId}`),
  evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
  transient: true,
  view: 'brep',
  hash,
  artifact: { mimeType: 'model/vnd.tau.brep-table', content: new Uint8Array([1]) },
  issues: [],
});

type Pane = Readonly<{ rendering: Rendering | undefined; view?: string; isFailed?: boolean }>;
const renderPane = (initialProps: Pane) =>
  renderHook(({ rendering, view = 'brep', isFailed = false }: Pane) => useShownTable({ rendering, view, isFailed }), {
    initialProps,
  });

describe('useShownTable', () => {
  beforeEach(() => {
    graphics.canvas.isDrawing = true;
    graphics.context = { canvas: { ref: graphics.canvasRef } };
  });

  it('should name a table once it is on screen, and one with the bytes already there at once', () => {
    const { rerender, result } = renderPane({ rendering: tableOf('one') });
    expect(result.current).toBeUndefined();
    settle('one');
    expect(result.current).toBe('one');
    // The next table is on its way, and the one before is still on screen.
    rerender({ rendering: tableOf('two') });
    expect(result.current).toBe('one');
    settle('two');
    expect(result.current).toBe('two');
    rerender({ rendering: tableOf('three', 'two') });
    expect(result.current).toBe('three');
  });

  it('should name none for a mesh', () => {
    const mesh: Rendering = {
      ...tableOf('one'),
      view: 'model',
      artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array([1]) },
    };
    const { result } = renderPane({ rendering: mesh, view: 'model' });
    settle('one');
    expect(result.current).toBeUndefined();
  });

  it.each<readonly [string, (pane: ReturnType<typeof renderPane>) => void]>([
    [
      'its view fails',
      ({ rerender }) => {
        rerender({ rendering: tableOf('one'), isFailed: true });
      },
    ],
    [
      'it changes view, although the table stays until the next picture',
      ({ rerender }) => {
        rerender({ rendering: tableOf('one'), view: 'model' });
      },
    ],
    [
      'its viewer refuses the next table',
      ({ rerender }) => {
        rerender({ rendering: tableOf('two') });
        settle('two', false);
      },
    ],
    [
      'its canvas stops drawing',
      ({ rerender }) => {
        graphics.canvas.isDrawing = false;
        rerender({ rendering: tableOf('one') });
      },
    ],
  ])('should name none once %s, and wait for no table on its way', (_when, leave) => {
    const pane = renderPane({ rendering: tableOf('one') });
    settle('one');
    expect(pane.result.current).toBe('one');
    leave(pane);
    expect(pane.result.current).toBeUndefined();
    graphics.canvas.isDrawing = true;
    pane.rerender({ rendering: tableOf('three') });
    expect(pane.result.current).toBeUndefined();
    settle('three');
    expect(pane.result.current).toBe('three');
  });
});
