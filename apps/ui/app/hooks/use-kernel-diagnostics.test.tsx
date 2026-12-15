import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import type { AnyActorRef } from 'xstate';
import type { EditorDocumentSession } from '@taucad/editor-ui/lib/editor-document-session';
import { useKernelDiagnostics } from '#hooks/use-kernel-diagnostics.js';

type Issue = Readonly<{
  message: string;
  code: string;
  severity: 'error' | 'warning';
  location?: Readonly<{ fileName: string; startLineNumber: number; startColumn: number }>;
}>;

const text = 'line one\nline two\nline three\n';

/** A unit with the two issue owners the hook reads, as `useSelector` sees an actor. */
const unit = () => {
  const listeners = new Set<() => void>();
  type Observer = (() => void) | Readonly<{ next?: () => void }>;
  let snapshot = {
    context: { entryPath: 'field.wgsl', kernelIssues: new Map<string, Issue[]>(), gpuIssues: [] as readonly Issue[] },
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (observer: Observer) => {
      const listener = typeof observer === 'function' ? observer : () => observer.next?.();
      listeners.add(listener);
      return {
        unsubscribe: () => {
          listeners.delete(listener);
        },
      };
    },
    reportGpu(issues: readonly Issue[]): void {
      snapshot = { context: { ...snapshot.context, gpuIssues: issues } };
      for (const listener of listeners) {
        listener();
      }
    },
  };
};

const session = () => {
  const set = vi.fn();
  const value = {
    getOrEnsureDocument: vi.fn(async (path: string) => ({ uri: `file:///${path}`, text })),
    get: vi.fn(),
    diagnostics: { set, subscribe: vi.fn(() => () => undefined) },
  };
  return { set, value: value as unknown as EditorDocumentSession };
};

describe('useKernelDiagnostics', () => {
  it('should publish the GPU’s issues on the author’s line under their own owner, and clear them when gone', async () => {
    const actor = unit();
    const { set, value } = session();
    renderHook(() => {
      useKernelDiagnostics({ cadActor: actor as unknown as AnyActorRef, session: value });
    });

    act(() => {
      actor.reportGpu([
        {
          message: "unresolved value 'm_missing'",
          code: 'SHADER_INVALID',
          severity: 'error',
          location: { fileName: 'field.wgsl', startLineNumber: 2, startColumn: 1 },
        },
      ]);
    });
    await waitFor(() => {
      expect(set).toHaveBeenCalledWith('file:///field.wgsl', 'gpu', [
        expect.objectContaining({ from: 9, message: "unresolved value 'm_missing'", source: 'gpu', severity: 'error' }),
      ]);
    });
    // The kernel's owner is untouched by the GPU's verdict.
    expect(set).not.toHaveBeenCalledWith('file:///field.wgsl', 'kernel', expect.anything());

    set.mockClear();
    act(() => {
      actor.reportGpu([]);
    });
    await waitFor(() => {
      expect(set).toHaveBeenCalledWith('file:///field.wgsl', 'gpu', []);
    });
  });
});
