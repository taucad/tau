import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { mock } from 'vitest-mock-extended';
import type { Evaluation, Rendering } from '@taucad/runtime';
import { runtimeDocumentIdSchema, runtimeEvaluationIdSchema, runtimeRequestIdSchema } from '@taucad/runtime/types';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { CadProvider } from '#hooks/use-cad.js';
import type { cadMachine } from '#machines/cad.machine.js';
import { emptyParameterLane, tableRequestKey } from '#machines/parameter-lane.js';
import type { ParameterLane, ShownTable, TablePreview, TableRequest } from '#machines/parameter-lane.js';
import { useTableLane } from '#routes/w.$workspace.$project/use-table-lane.js';

type Context = Readonly<{
  parameterLane: ParameterLane;
  evaluation?: Pick<Evaluation, 'id'>;
  preview?: TablePreview;
}>;

const request = { view: 'brep' };
const recordBytes = new Uint8Array([7]);
const readRecord = () => ({ record: { width: 40 }, recordBytes });
const table = mock<FaceTable>();
const artifact = mock<TracedArtifact>();
const renderingOf = (
  evaluationId: string,
  content: Uint8Array<ArrayBuffer>,
): Extract<Rendering, { success: true }> => ({
  success: true,
  requestId: runtimeRequestIdSchema.parse(`request-${evaluationId}`),
  evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
  transient: false,
  view: 'brep',
  hash: `hash-${evaluationId}-${content[0]}`,
  artifact: { mimeType: 'model/vnd.tau.brep-table', content },
  issues: [],
});
const plain = renderingOf('one', new Uint8Array([1]));
const withProgram = renderingOf('one', new Uint8Array([2]));
/** A unit that holds what a test puts in it, and records what a pane sends. */
function createUnit() {
  let context: Context = { parameterLane: emptyParameterLane };
  const listeners = new Set<(snapshot: unknown) => void>();
  const send = vi.fn();
  const unit = {
    getSnapshot: () => ({ context }) as unknown as SnapshotFrom<typeof cadMachine>,
    subscribe: (observer: ((snapshot: unknown) => void) | { next?: (snapshot: unknown) => void }) => {
      const listener = typeof observer === 'function' ? observer : (snapshot: unknown) => observer.next?.(snapshot);
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
    send,
  } as unknown as ActorRefFrom<typeof cadMachine>;
  const set = (patch: Partial<Context>): void => {
    context = { ...context, ...patch };
    const snapshot = unit.getSnapshot();
    for (const listener of listeners) {
      listener(snapshot);
    }
  };
  const answer = (
    evaluationId: string,
    rendering: Extract<Rendering, { success: true }>,
    documentId = 'document',
  ): void => {
    set({
      parameterLane: {
        ...context.parameterLane,
        answers: {
          [tableRequestKey(request)]: {
            documentId: runtimeDocumentIdSchema.parse(documentId),
            evaluationId: runtimeEvaluationIdSchema.parse(evaluationId),
            rendering,
          },
        },
      },
    });
  };
  /** The pane draws a step of the program over `content`, and `evaluationId` is the unit's last build. */
  const drawStep = (content: Uint8Array<ArrayBuffer>, evaluationId: string): void => {
    set({
      evaluation: { id: runtimeEvaluationIdSchema.parse(evaluationId) },
      preview: {
        hash: 'hash',
        content,
        plan: mock<TablePreview['plan']>(),
        parameters: {},
        isKernelFree: false,
      },
      parameterLane: { ...context.parameterLane, shown: { pane: { ...mock<ShownTable>(), content } } },
    });
  };
  /** The kernel answers a sample it was sent after that step. */
  const evaluateLater = (evaluationId: string): void => {
    const id = runtimeEvaluationIdSchema.parse(evaluationId);
    const { preview } = context;
    set({
      evaluation: { id },
      preview: preview && { ...preview, laterBuilds: [...(preview.laterBuilds ?? []), id] },
    });
  };
  const endStep = (): void => {
    set({ preview: undefined });
  };
  return { unit, answer, send, drawStep, evaluateLater, endStep };
}

type PaneProperties = Readonly<{
  rendering: Rendering | undefined;
  /** `none` for a pane that shows a picture no open document made. */
  documentId?: string;
  isFailed?: boolean;
  /** What the pane asks its view for. */
  asks?: TableRequest;
  /** The setting, when it changes while the pane is open. */
  isOn?: boolean;
}>;

function renderPane({ isEnabled = true, isAnchor = false, initial = plain as Rendering | undefined } = {}) {
  const cad = createUnit();
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <CadProvider cadRef={cad.unit}>{children}</CadProvider>
  );
  const initialProps: PaneProperties = { rendering: initial };
  const pane = renderHook(
    ({ rendering, documentId = 'document', isFailed = false, asks = request, isOn = isEnabled }: PaneProperties) =>
      useTableLane({
        isEnabled: isOn,
        isAnchor,
        viewer: 'pane',
        cadRef: cad.unit,
        documentId: documentId === 'none' ? undefined : runtimeDocumentIdSchema.parse(documentId),
        rendering,
        isFailed,
        request: asks,
        readRecord,
      }),
    { wrapper, initialProps },
  );
  return { ...cad, ...pane };
}

const contentOf = (rendering: Extract<Rendering, { success: true }>) =>
  rendering.artifact.content as Uint8Array<ArrayBuffer>;

describe('useTableLane', () => {
  it('should add nothing to the pane or its unit while the flag is off', () => {
    const { result, send, unmount } = renderPane({ isEnabled: false });
    expect(result.current).toEqual({ rendering: plain });
    unmount();
    expect(send).not.toHaveBeenCalled();
  });

  it('should leave the lane at once when the setting is switched off with a program on screen, and join it again', () => {
    const { result, answer, send, rerender } = renderPane();
    act(() => {
      answer('one', withProgram);
    });
    act(() => {
      result.current.onPresented?.({ content: contentOf(withProgram), table, artifact });
    });
    expect(result.current.rendering).toBe(withProgram);
    send.mockClear();

    // Without `isTable` the pane tells its unit that it shows no table, which ends its part in the lane.
    rerender({ rendering: plain, isOn: false });
    expect(result.current).toEqual({ rendering: plain });
    expect(send).not.toHaveBeenCalled();

    // The program of the build is still there, so nothing is asked for again.
    rerender({ rendering: plain, isOn: true });
    expect(result.current).toMatchObject({ rendering: withProgram, isTable: true });
    act(() => {
      result.current.onPresented?.({ content: contentOf(withProgram), table, artifact });
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: 'tableShown',
        shown: expect.objectContaining({ content: contentOf(withProgram), artifact }) as unknown,
      }),
    );
  });

  it('should add nothing to a pane that shows no table', () => {
    const mesh: Rendering = { ...plain, artifact: { mimeType: 'model/gltf-binary', content: new Uint8Array([3]) } };
    const { result, send, unmount } = renderPane({ initial: mesh });
    expect(result.current).toEqual({ rendering: mesh });
    unmount();
    expect(send).not.toHaveBeenCalled();
  });

  it('should report the table once it is on screen, then show it with its program and report that', () => {
    const { result, answer, send } = renderPane();
    expect(result.current.rendering).toBe(plain);
    act(() => {
      result.current.onPresented?.({ content: contentOf(plain), table });
    });
    const { preview } = result.current;
    expect(preview).toBeDefined();
    const shown = {
      documentId: 'document',
      rendering: plain,
      request,
      content: contentOf(plain),
      table,
      ...readRecord(),
      preview,
    };
    expect(send.mock.calls).toEqual([[{ type: 'tableShown', viewer: 'pane', shown }]]);

    act(() => {
      answer('one', withProgram);
    });
    expect(result.current.rendering).toBe(withProgram);
    act(() => {
      result.current.onPresented?.({ content: contentOf(withProgram), table, artifact });
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({
      type: 'tableShown',
      viewer: 'pane',
      shown: { ...shown, content: contentOf(withProgram), artifact },
    });
  });

  it('should say that a drag may be drawn between the kernel’s answers only where it may', () => {
    for (const isAnchor of [false, true]) {
      const { result, send, unmount } = renderPane({ isAnchor });
      act(() => {
        result.current.onPresented?.({ content: contentOf(plain), table });
      });
      const [event] = send.mock.lastCall as [{ shown: ShownTable }];
      expect(event.shown.isAnchor).toBe(isAnchor ? true : undefined);
      unmount();
    }
  });

  it('should not show another build’s program, nor report a table the pane has replaced', () => {
    const { result, answer, send, rerender } = renderPane();
    const next = renderingOf('two', new Uint8Array([4]));
    act(() => {
      answer('one', withProgram);
    });
    rerender({ rendering: next });
    expect(result.current.rendering).toBe(next);
    act(() => {
      result.current.onPresented?.({ content: contentOf(plain), table });
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('should not show the program of a closed document whose evaluation had the same id', () => {
    const { result, answer, rerender } = renderPane();
    act(() => {
      answer('one', withProgram);
    });
    expect(result.current.rendering).toBe(withProgram);
    const edited = renderingOf('one', new Uint8Array([9]));
    rerender({ rendering: edited, documentId: 'reopened' });
    expect(result.current.rendering).toBe(edited);
  });

  it('should leave the lane while the pane still shows a closed document’s table', () => {
    const { result, send, rerender } = renderPane();
    rerender({ rendering: plain, documentId: 'none' });
    expect(result.current).toEqual({ rendering: plain });
    expect(send).not.toHaveBeenCalled();
  });

  it('should tell the unit when the build’s view fails, and when the viewer refuses its table', () => {
    const { result, send, rerender } = renderPane();
    act(() => {
      result.current.onRefused?.(new Uint8Array([8]));
    });
    expect(send).not.toHaveBeenCalled();
    act(() => {
      result.current.onRefused?.(contentOf(plain));
    });
    expect(send.mock.calls).toEqual([[{ type: 'tableUnavailable', viewer: 'pane' }]]);
    rerender({ rendering: plain, isFailed: true });
    expect(send.mock.calls).toHaveLength(2);
    expect(send).toHaveBeenLastCalledWith({ type: 'tableUnavailable', viewer: 'pane' });
  });

  it('should go back to the plain table when the viewer refuses the one with its program', () => {
    const { result, answer, send } = renderPane();
    act(() => {
      answer('one', withProgram);
    });
    expect(result.current.rendering).toBe(withProgram);
    act(() => {
      result.current.onRefused?.(contentOf(withProgram));
    });
    expect(result.current.rendering).toBe(plain);
    expect(send).not.toHaveBeenCalled();
    act(() => {
      result.current.onPresented?.({ content: contentOf(plain), table });
    });
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'tableShown' }));
  });

  it('should report a new build that brings the bytes already on screen', () => {
    const { result, send, rerender } = renderPane();
    act(() => {
      result.current.onPresented?.({ content: contentOf(plain), table });
    });
    const again = renderingOf('two', contentOf(plain));
    rerender({ rendering: again });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall?.[0]).toMatchObject({ type: 'tableShown', shown: { rendering: again } });
  });

  describe('while a program’s step is on screen', () => {
    const late = { ...renderingOf('late', new Uint8Array([5])), transient: true };
    /** The table of the build `one` with its program on screen, and a step of the program over it. */
    const drawing = () => {
      const pane = renderPane();
      act(() => {
        pane.answer('one', withProgram);
      });
      act(() => {
        pane.result.current.onPresented?.({ content: contentOf(withProgram), table, artifact });
      });
      act(() => {
        pane.drawStep(contentOf(withProgram), 'one');
      });
      pane.send.mockClear();
      return pane;
    };

    it('should keep the table with its program when one of an earlier drag comes late', () => {
      const { result, rerender, answer, send } = drawing();
      rerender({ rendering: late });
      expect(result.current.rendering).toBe(withProgram);
      // The unit asks for the program of its next build, which takes nothing from the table on screen.
      act(() => {
        answer('two', renderingOf('two', new Uint8Array([6])));
      });
      expect(result.current.rendering).toBe(withProgram);
      act(() => {
        result.current.onPresented?.({ content: contentOf(late), table });
      });
      expect(send).not.toHaveBeenCalled();
    });

    it('should follow the kernel past a guard where each table loads slower than the next build', () => {
      const { result, rerender, evaluateLater } = drawing();
      rerender({ rendering: late });
      expect(result.current.rendering).toBe(withProgram);
      for (const sample of [1, 2, 3, 4]) {
        act(() => {
          evaluateLater(`past ${sample}`);
        });
        const next = { ...renderingOf(`past ${sample}`, new Uint8Array([10 + sample])), transient: true };
        rerender({ rendering: next });
        expect(result.current.rendering).toBe(next);
        // The next answer comes while that table is still loading.
        act(() => {
          evaluateLater(`past ${sample + 1}`);
        });
        expect(result.current.rendering).toBe(next);
      }
    });

    it('should show the committed table, and the late one once no step is drawn', () => {
      const { result, rerender, endStep } = drawing();
      rerender({ rendering: late });
      act(() => {
        endStep();
      });
      expect(result.current.rendering).toBe(late);
      const committed = drawing();
      committed.rerender({ rendering: late });
      const next = renderingOf('two', new Uint8Array([6]));
      committed.rerender({ rendering: next });
      expect(committed.result.current.rendering).toBe(next);
    });

    it('should keep no table of another document or view, and none before one was on screen', () => {
      const asks = { view: 'brep', options: { tolerance: 1 } };
      const changed = drawing();
      changed.rerender({ rendering: late, asks });
      expect(changed.result.current.rendering).toBe(late);
      const reopened = drawing();
      reopened.rerender({ rendering: late, documentId: 'reopened' });
      expect(reopened.result.current.rendering).toBe(late);
      const fresh = renderPane({ initial: late });
      act(() => {
        fresh.drawStep(contentOf(withProgram), 'one');
      });
      expect(fresh.result.current.rendering).toBe(late);
    });
  });
});
