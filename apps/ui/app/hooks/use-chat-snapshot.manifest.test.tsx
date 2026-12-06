import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { maxSnapshotManifestBytes } from '@taucad/chat';
import type { FileEntry } from '@taucad/types';
import { useChatSnapshot } from '#hooks/use-chat-snapshot.js';

/*
 * SN-1: the snapshot carries `tau.json` and says when its file list is complete. The pure parts are tested in
 * `use-chat-snapshot.test.ts`; this is the hook's wiring to the page's file tree and content service.
 */
const page = vi.hoisted(() => ({
  tree: new Map<string, unknown>(),
  listeners: new Set<() => void>(),
  readFile: vi.fn<(path: string) => Promise<Uint8Array<ArrayBuffer>>>(),
}));

vi.mock('#hooks/use-file-manager.js', () => {
  const treeService = {
    getTreeSnapshot: () => page.tree,
    subscribeTree: (listener: () => void) => {
      page.listeners.add(listener);
      return () => page.listeners.delete(listener);
    },
  };
  const manager = { treeService, readFile: async (path: string) => page.readFile(path) };
  return { useFileManager: () => manager, useOptionalFileManager: () => manager };
});
vi.mock('#hooks/use-project.js', () => ({ useProject: () => undefined }));
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useProjectWorkspace: () => undefined,
}));
vi.mock('#hooks/use-cookie.js', () => ({ useCookie: (_name: string, value: unknown) => [value, vi.fn(), vi.fn()] }));
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => false }));
vi.mock('#hooks/use-routing-kernel-profile.js', () => {
  const profile = { available: ['replicad'], unavailable: [] };
  return { useRoutingKernelProfile: () => profile };
});
vi.mock('#hooks/use-project-kernel-owner.js', () => ({ useProjectKernelOwner: () => undefined }));

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const root: FileEntry = {
  path: '',
  name: '',
  type: 'dir',
  size: 0,
  mtimeMs: 1,
  isLoaded: true,
  isDirectoryResolved: true,
};
const manifestRow = (size: number, mtimeMs: number): FileEntry => ({
  path: 'tau.json',
  name: 'tau.json',
  type: 'file',
  size,
  mtimeMs,
  isLoaded: false,
});
const setTree = (entries: readonly FileEntry[]): void => {
  page.tree = new Map(entries.map((entry) => [entry.path, entry]));
  for (const listener of page.listeners) {
    listener();
  }
};

describe('useChatSnapshot manifest and completeness (SN-1)', () => {
  beforeEach(() => {
    page.listeners.clear();
    page.readFile.mockReset();
    page.tree = new Map();
  });

  it('should carry tau.json, read it again when its row changes, and drop it when it is removed', async () => {
    page.readFile.mockResolvedValueOnce(bytes('{}\n')).mockResolvedValueOnce(bytes('{"main":"main.ts"}\n'));
    setTree([root, manifestRow(3, 1)]);

    const { result } = renderHook(() => useChatSnapshot('auto'));

    await waitFor(() => {
      expect(result.current?.manifest).toBe('{}\n');
    });
    expect(result.current?.fileTreeComplete).toBe(true);
    expect(page.readFile).toHaveBeenCalledExactlyOnceWith('tau.json');

    act(() => {
      setTree([root, manifestRow(19, 2)]);
    });
    await waitFor(() => {
      expect(result.current?.manifest).toBe('{"main":"main.ts"}\n');
    });

    act(() => {
      setTree([root]);
    });
    await waitFor(() => {
      expect(result.current?.manifest).toBeUndefined();
    });
    expect(result.current?.fileTree).toEqual([]);
    expect(page.readFile).toHaveBeenCalledTimes(2);
  });

  it('should not read a manifest over the bound, and should carry none when the read fails', async () => {
    setTree([root, manifestRow(maxSnapshotManifestBytes + 1, 1)]);
    const { result } = renderHook(() => useChatSnapshot('auto'));

    await waitFor(() => {
      expect(result.current?.fileTree).toHaveLength(1);
    });
    expect(page.readFile).not.toHaveBeenCalled();
    expect(result.current?.manifest).toBeUndefined();

    page.readFile.mockRejectedValueOnce(new Error('gone'));
    act(() => {
      setTree([root, manifestRow(3, 2)]);
    });
    await waitFor(() => {
      expect(page.readFile).toHaveBeenCalledOnce();
    });
    expect(result.current?.manifest).toBeUndefined();
  });
});

/* Agent user-facing prose blueprint, C6: the hook renders the snapshot's kernel text for the chat's prose style. */
describe('useChatSnapshot kernel text and the prose style', () => {
  beforeEach(() => {
    page.listeners.clear();
    page.readFile.mockReset();
    page.tree = new Map();
  });

  it('should ask for no kernel announcement in a human chat, and for one with no style', () => {
    const { result, rerender } = renderHook(
      ({ proseStyle }: { proseStyle?: 'standard' | 'human' }) => useChatSnapshot('auto', proseStyle),
      { initialProps: {} },
    );
    const standard = result.current?.kernel;

    expect(standard?.guidance).toContain('say in one sentence which kernel you chose and why');

    rerender({ proseStyle: 'human' });

    expect(result.current?.kernel?.guidance).toContain('Do not announce the kernel or why you chose it.');
    expect(result.current?.kernel?.guidance).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
    expect({ ...result.current?.kernel, guidance: standard?.guidance }).toEqual(standard);

    rerender({ proseStyle: 'standard' });

    expect(result.current?.kernel).toEqual(standard);
  });
});
