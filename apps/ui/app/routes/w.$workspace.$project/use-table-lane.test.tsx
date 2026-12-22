import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import { mock } from 'vitest-mock-extended';
import type { Rendering } from '@taucad/runtime';
import type { FaceTable, TracedArtifact } from '@taucad/brep-table-core';
import { CadProvider } from '#hooks/use-cad.js';
import type { cadMachine } from '#machines/cad.machine.js';
import { emptyParameterLane, tableRequestKey } from '#machines/parameter-lane.js';
import type { ParameterLane } from '#machines/parameter-lane.js';
import { useTableLane } from '#routes/w.$workspace.$project/use-table-lane.js';

type Context = Readonly<{ parameterLane: ParameterLane }>;

const request = { view: 'brep' };
const readRecord = (): Readonly<Record<string, unknown>> => ({ width: 40 });
const table = mock<FaceTable>();
const artifact = mock<TracedArtifact>();
const renderingOf = (
  evaluationId: string,
  content: Uint8Array<ArrayBuffer>,
): Extract<Rendering, { success: true }> => ({
  success: true,
  requestId: `request-${evaluationId}`,
  evaluationId,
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
  const answer = (evaluationId: string, rendering: Extract<Rendering, { success: true }>): void => {
    set({
      parameterLane: {
        ...emptyParameterLane,
        answers: { [tableRequestKey(request)]: { evaluationId, rendering } },
      },
    });
  };
  return { unit, answer, send };
}

function renderPane({ isEnabled = true, initial = plain as Rendering | undefined } = {}) {
  const cad = createUnit();
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <CadProvider cadRef={cad.unit}>{children}</CadProvider>
  );
  const pane = renderHook(
    ({ rendering }: { readonly rendering: Rendering | undefined }) =>
      useTableLane({ isEnabled, viewer: 'pane', cadRef: cad.unit, rendering, request, readRecord }),
    { wrapper, initialProps: { rendering: initial } },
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
    const shown = { rendering: plain, request, content: contentOf(plain), table, record: { width: 40 }, preview };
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
});
