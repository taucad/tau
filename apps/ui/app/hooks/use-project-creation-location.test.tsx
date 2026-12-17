import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectCreationLocationRead,
  Workspace,
  WorkspaceConnection,
} from '@taucad/files-ui/filesystem/handle-store';
import type { ProjectCreationLocationState } from '#hooks/use-project-creation-location.js';
import {
  WorkspaceIdentityConflictError,
  WorkspaceOverlapError,
  workspaceIdentityConflictCopy,
} from '@taucad/ui-core/filesystem/workspace-errors';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';

type TestHandle = { readonly name: string };
type TestWorkspaceEntry = { readonly workspace: Workspace; readonly handle: TestHandle };
type CapableReadyState = Extract<ProjectCreationLocationState, { phase: 'ready'; hasWebAccessCapability: true }>;

let supported = true;
/** Which pick the host's directory picker produces; `node` is the desktop dialog. */
let pickerBackend: 'webaccess' | 'node' = 'webaccess';
const mockListWorkspaces = vi.fn<() => Promise<Workspace[]>>(async () => []);
const mockGetWorkspace = vi.fn<(workspaceId: string) => Promise<TestWorkspaceEntry | undefined>>(async () => undefined);
const mockCheckPermission = vi.fn<(handle: TestHandle) => Promise<PermissionState>>(async () => 'granted');
const mockRequestPermission = vi.fn<(handle: TestHandle) => Promise<boolean>>(async () => true);
const mockCreateWorkspace = vi.fn<(handle: TestHandle) => Promise<WorkspaceConnection>>();
const mockGetPreference = vi.fn<
  (options?: { readonly rootStatuses?: readonly unknown[] }) => Promise<ProjectCreationLocationRead>
>(async () => ({
  location: { kind: 'home' },
  repaired: undefined,
}));
const mockSyncProjectRoots = vi.fn(async () => undefined);
const mockReplaceWorkspaceHandle = vi.fn(async () => undefined);
const mockWorkspaceCreated = vi.fn();
const mockWorkspaceConnected = vi.fn();
const mockWorkspaceOpenFailed = vi.fn();
const mockToastError = vi.fn();
const mockToastInfo = vi.fn();
/** The root file manager's published root statuses, as the hook reads them (D1). */
const rootStatusState = vi.hoisted(() => ({ roots: [] as unknown[] }));
const rootStatusListeners = new Set<() => void>();
/* One per test: the Home fallback's notice is claimed once per file manager (B9), so a shared ref would carry one
 * test's claim into the next and make the notice depend on the order the tests run in. */
const createFileManagerRef = () => ({
  getSnapshot: () => ({ status: 'active', context: { rootStatuses: rootStatusState.roots } }),
  subscribe: (listener: (() => void) | { readonly next?: () => void }) => {
    const notify = typeof listener === 'function' ? listener : () => listener.next?.();
    rootStatusListeners.add(notify);
    return {
      unsubscribe: () => {
        rootStatusListeners.delete(notify);
      },
    };
  },
  send: vi.fn(),
});
let mockFileManagerRef = createFileManagerRef();
/** Publish new root statuses, as the file service does when a root's admission settles. */
const publishRootStatuses = (roots: unknown[]): void => {
  rootStatusState.roots = roots;
  for (const notify of rootStatusListeners) {
    notify();
  }
};
const mockConnectWorkspace = vi.fn(async () => {
  try {
    const handle = (await globalThis.window.showDirectoryPicker({
      id: 'tau-workspace',
      mode: 'readwrite',
    })) as unknown as TestHandle;
    const connected = await mockCreateWorkspace(handle);
    await mockSyncProjectRoots();
    return { workspace: connected, projectCount: 0, minted: connected.minted };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return undefined;
    }
    throw error;
  }
});
const mockRefreshWorkspaceCatalog = vi.fn(async () => undefined);
const mockProjectManager = {
  connectWorkspace: mockConnectWorkspace,
  refreshWorkspaceCatalog: mockRefreshWorkspaceCatalog,
};

vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  get isFileSystemAccessSupported() {
    return supported;
  },
  directoryPicker: () => ({
    available: supported,
    backend: pickerBackend,
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) => {
      const handle = await globalThis.window.showDirectoryPicker({
        id: options?.id,
        mode: options?.mode ?? 'readwrite',
      });
      return { backend: 'webaccess', handle };
    },
  }),
  webAccessDirectoryPicker: () =>
    supported && pickerBackend === 'webaccess'
      ? {
          pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) =>
            globalThis.window.showDirectoryPicker({ id: options?.id, mode: options?.mode ?? 'readwrite' }),
        }
      : undefined,
}));

vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  listWorkspaces: mockListWorkspaces,
  getWorkspace: mockGetWorkspace,
  checkHandlePermission: mockCheckPermission,
  requestHandlePermission: mockRequestPermission,
  createWorkspace: mockCreateWorkspace,
  getProjectCreationLocation: mockGetPreference,
  isNodeWorkspaceConnected: async () => true,
  subscribeProjectRootConfigurationChanges: () => () => undefined,
  isNodeWorkspace: (workspace: { path?: string }) => workspace.path !== undefined,
}));

vi.mock('#hooks/use-file-manager.js', () => {
  const workspaceManager = {
    syncProjectRoots: mockSyncProjectRoots,
    replaceWorkspaceHandle: mockReplaceWorkspaceHandle,
  };
  return { useFileManager: () => ({ workspace: workspaceManager, fileManagerRef: mockFileManagerRef }) };
});

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => mockProjectManager,
}));

vi.mock('#utils/workspace-telemetry.utils.js', () => {
  const telemetry = {
    workspaceCreated: mockWorkspaceCreated,
    workspaceConnected: mockWorkspaceConnected,
    workspaceOpenFailed: mockWorkspaceOpenFailed,
  };
  return { useWorkspaceTelemetry: () => telemetry };
});

vi.mock('@taucad/ui/components/sonner', () => ({ toast: { error: mockToastError, info: mockToastInfo } }));

const { useProjectCreationLocation } = await import('#hooks/use-project-creation-location.js');

const workspace = (workspaceId: WorkspaceId, name: string, lastConnectedAt: number): Workspace => ({
  workspaceId,
  name,
  lastConnectedAt,
  slug: name.toLowerCase(),
});

const capableReady = (state: ProjectCreationLocationState): CapableReadyState => {
  if (state.phase !== 'ready' || !state.hasWebAccessCapability) {
    throw new Error('Expected capable ready state');
  }
  return state;
};

const waitForReady = async (result: { readonly current: ProjectCreationLocationState }): Promise<void> => {
  await waitFor(() => {
    expect(result.current.phase).toBe('ready');
  });
};

describe('useProjectCreationLocation', () => {
  beforeEach(() => {
    supported = true;
    pickerBackend = 'webaccess';
    vi.clearAllMocks();
    mockListWorkspaces.mockResolvedValue([]);
    mockGetWorkspace.mockResolvedValue(undefined);
    mockCheckPermission.mockResolvedValue('granted');
    mockRequestPermission.mockResolvedValue(true);
    mockReplaceWorkspaceHandle.mockReset();
    mockReplaceWorkspaceHandle.mockResolvedValue(undefined);
    mockGetPreference.mockResolvedValue({ location: { kind: 'home' }, repaired: undefined });
    rootStatusState.roots = [];
    mockFileManagerRef = createFileManagerRef();
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn(),
    });
  });

  it('hydrates the server location state without replacing a draft typed before hydration', async () => {
    function CreationForm() {
      const location = useProjectCreationLocation();
      return (
        <div>
          <input aria-label='Project name' defaultValue='' />
          {location.shouldShowPicker ? (
            <button type='button' disabled={!location.canCreate}>
              Location
            </button>
          ) : null}
        </div>
      );
    }
    supported = false;
    const container = document.createElement('div');
    container.innerHTML = renderToString(<CreationForm />);
    document.body.append(container);
    const input = container.querySelector('input');
    if (!input) {
      throw new Error('Server form input is missing');
    }
    input.value = 'Typed before hydration';
    supported = true;
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, <CreationForm />, { onRecoverableError });
    try {
      await waitFor(() => {
        expect(container.querySelector('button')).not.toBeDisabled();
      });
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container.querySelector('input')).toBe(input);
      expect(input.value).toBe('Typed before hydration');
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('resolves to Home-only and exposes no picker without folder capability', async () => {
    supported = false;
    const { result } = renderHook(() => useProjectCreationLocation());

    expect(result.current).toMatchObject({
      phase: 'ready',
      hasWebAccessCapability: false,
      shouldShowPicker: false,
      value: { kind: 'home' },
      options: [{ label: 'Home', detail: 'in this browser' }],
      canCreate: true,
    });
    await waitFor(() => {
      expect(mockGetPreference).toHaveBeenCalledWith({ webAccessSupported: false });
    });
  });

  it('loads a capable zero-folder state with Home and the connect action', async () => {
    const { result } = renderHook(() => useProjectCreationLocation());
    expect(result.current).toMatchObject({ phase: 'loading', shouldShowPicker: true, canCreate: false });

    await waitForReady(result);
    expect(result.current).toMatchObject({
      hasWebAccessCapability: true,
      shouldShowPicker: true,
      value: { kind: 'home' },
      options: [{ label: 'Home' }],
      canCreate: true,
    });
  });

  it('restores the exact preference and models connected, permission, and disconnected rows', async () => {
    const rows = [
      workspace(testWorkspaceId('old'), 'Old', 1),
      workspace(testWorkspaceId('new'), 'New', 3),
      workspace(testWorkspaceId('locked'), 'Locked', 2),
    ];
    mockListWorkspaces.mockResolvedValue(rows);
    mockGetPreference.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: testWorkspaceId('locked') },
      repaired: undefined,
    });
    mockGetWorkspace.mockImplementation(async (id: string) =>
      id === testWorkspaceId('old')
        ? undefined
        : {
            workspace: rows.find((row) => row.workspaceId === id)!,
            handle: { name: id },
          },
    );
    mockCheckPermission.mockImplementation(async (handle) =>
      handle.name === testWorkspaceId('locked') ? 'denied' : 'granted',
    );

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    if (result.current.phase !== 'ready' || !result.current.hasWebAccessCapability) {
      throw new Error('Expected capable ready state');
    }
    expect(result.current.options.map((option) => [option.label, option.status])).toEqual([
      ['Home', 'ready'],
      ['New', 'connected'],
      ['Locked', 'permission'],
      ['Old', 'disconnected'],
    ]);
    expect(result.current.value).toEqual({ kind: 'workspace', workspaceId: testWorkspaceId('locked') });
    expect(result.current.canCreate).toBe(false);
    expect(result.current.selectedWorkspaceRecovery?.kind).toBe('grant');
  });

  it('creates in Home with a one-time notice while the chosen folder is not found, keeping the stored choice (R4, B9)', async () => {
    const workshop = { ...workspace(testWorkspaceId('node'), 'Workshop', 5), path: '/Users/tester/Workshop' };
    mockListWorkspaces.mockResolvedValue([workshop]);
    rootStatusState.roots = [
      { storageRootKey: 'node:/Users/tester/Workshop', backend: 'node', state: 'notFound', code: 'ENOENT' },
    ];
    mockGetPreference.mockResolvedValue({ location: { kind: 'home' }, repaired: 'workspace-unavailable' });

    const first = renderHook(() => useProjectCreationLocation());
    await waitForReady(first.result);

    expect(mockGetPreference).toHaveBeenCalledWith(
      expect.objectContaining({ webAccessSupported: true, rootStatuses: rootStatusState.roots }),
    );
    expect(capableReady(first.result.current).value).toEqual({ kind: 'home' });
    expect(first.result.current.canCreate).toBe(true);
    expect(mockToastInfo).toHaveBeenCalledOnce();
    expect(String(mockToastInfo.mock.calls[0]![0])).toMatch(/Home/);
    first.unmount();

    const second = renderHook(() => useProjectCreationLocation());
    await waitForReady(second.result);
    expect(mockToastInfo).toHaveBeenCalledOnce();
  });

  it('falls back to Home when the chosen folder is reported not found after the choice was read (B9, T-REH.1)', async () => {
    const workshop = { ...workspace(testWorkspaceId('node'), 'Workshop', 5), path: '/Users/tester/Workshop' };
    const notFound = {
      storageRootKey: 'node:/Users/tester/Workshop',
      backend: 'node',
      state: 'notFound',
      code: 'ENOENT',
    };
    mockListWorkspaces.mockResolvedValue([workshop]);
    /* The stored choice, repaired against whatever statuses the read is given: none yet at the first read. */
    mockGetPreference.mockImplementation(async (options) =>
      options?.rootStatuses?.includes(notFound) === true
        ? { location: { kind: 'home' }, repaired: 'workspace-unavailable' }
        : { location: { kind: 'workspace', workspaceId: testWorkspaceId('node') }, repaired: undefined },
    );

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    expect(capableReady(result.current).value).toEqual({ kind: 'workspace', workspaceId: testWorkspaceId('node') });

    act(() => {
      publishRootStatuses([notFound]);
    });

    await waitFor(() => {
      expect(capableReady(result.current).value).toEqual({ kind: 'home' });
    });
    expect(result.current.canCreate).toBe(true);

    act(() => {
      publishRootStatuses([{ ...notFound, state: 'available', code: undefined }]);
    });

    await waitFor(() => {
      expect(capableReady(result.current).value).toEqual({ kind: 'workspace', workspaceId: testWorkspaceId('node') });
    });
  });

  it('keeps a folder the person picked here when root statuses change', async () => {
    const workshop = { ...workspace(testWorkspaceId('node'), 'Workshop', 5), path: '/Users/tester/Workshop' };
    mockListWorkspaces.mockResolvedValue([workshop]);

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    act(() => {
      capableReady(result.current).select({ kind: 'workspace', workspaceId: testWorkspaceId('node') });
    });
    mockGetPreference.mockClear();

    act(() => {
      publishRootStatuses([
        { storageRootKey: 'node:/Users/tester/Workshop', backend: 'node', state: 'available', code: undefined },
      ]);
    });

    expect(mockGetPreference).not.toHaveBeenCalled();
    expect(capableReady(result.current).value).toEqual({ kind: 'workspace', workspaceId: testWorkspaceId('node') });
  });

  it('reports an unreconnectable host as unsupported, never as a user cancel', async () => {
    pickerBackend = 'node';
    const stale = workspace(testWorkspaceId('stale'), 'Stale', 1);
    mockListWorkspaces.mockResolvedValue([stale]);
    mockGetWorkspace.mockResolvedValue(undefined);

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    act(() => {
      capableReady(result.current).select({ kind: 'workspace', workspaceId: testWorkspaceId('stale') });
    });
    const recovery = capableReady(result.current).selectedWorkspaceRecovery;
    expect(recovery?.kind).toBe('reconnect');

    await act(async () => {
      await recovery?.run();
    });

    // This host has no handle-producing picker, so nothing was ever shown —
    // calling that an abort would blame the user for a silent no-op.
    expect(mockWorkspaceOpenFailed).toHaveBeenCalledWith({
      workspaceId: testWorkspaceId('stale'),
      reason: 'unsupported',
    });
    expect(mockWorkspaceOpenFailed).not.toHaveBeenCalledWith({
      workspaceId: testWorkspaceId('stale'),
      reason: 'aborted',
    });
    expect(mockToastError).toHaveBeenCalledOnce();
  });

  it('offers a picked node folder as a connected location without probing a handle', async () => {
    mockListWorkspaces.mockResolvedValue([
      { ...workspace(testWorkspaceId('node'), 'Workshop', 5), path: '/Users/tester/Workshop' },
    ]);

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    if (result.current.phase !== 'ready' || !result.current.hasWebAccessCapability) {
      throw new Error('Expected capable ready state');
    }

    expect(result.current.options.map((option) => [option.label, option.status])).toEqual([
      ['Home', 'ready'],
      ['Workshop', 'connected'],
    ]);
    // No handle is retained for a node root, so neither lookup should be reached.
    expect(mockGetWorkspace).not.toHaveBeenCalled();
    expect(mockCheckPermission).not.toHaveBeenCalled();

    act(() => {
      capableReady(result.current).select({ kind: 'workspace', workspaceId: testWorkspaceId('node') });
    });
    expect(result.current.canCreate).toBe(true);
  });

  it('selects an unavailable row before granting it and refreshes after the gesture', async () => {
    const locked = workspace(testWorkspaceId('locked'), 'Locked', 1);
    const handle = { name: 'Locked' };
    mockListWorkspaces.mockResolvedValue([locked]);
    mockGetWorkspace.mockResolvedValue({ workspace: locked, handle });
    mockCheckPermission.mockResolvedValueOnce('denied').mockResolvedValue('granted');

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const selectedState = capableReady(result.current);
    act(() => {
      selectedState.select({ kind: 'workspace', workspaceId: locked.workspaceId });
    });
    expect(result.current.canCreate).toBe(false);
    const recovery = capableReady(result.current).selectedWorkspaceRecovery;
    expect(recovery?.kind).toBe('grant');

    await act(async () => {
      await recovery?.run();
    });
    expect(mockRequestPermission).toHaveBeenCalledWith(handle);
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
    expect(mockWorkspaceConnected).toHaveBeenCalledWith({ workspaceId: locked.workspaceId });
    expect(result.current.canCreate).toBe(true);
  });

  it('opens the picker before any asynchronous connect work and selects the connected folder', async () => {
    let resolvePicker!: (handle: TestHandle) => void;
    const pickedHandle = { name: 'Workshop' };
    const showDirectoryPicker = vi.fn(
      async () =>
        new Promise<TestHandle>((resolve) => {
          resolvePicker = resolve;
        }),
    );
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', { configurable: true, value: showDirectoryPicker });
    const connected = workspace(testWorkspaceId('workshop'), 'Workshop', 1);
    mockCreateWorkspace.mockResolvedValue({ ...connected, minted: true });
    mockListWorkspaces.mockResolvedValueOnce([]).mockResolvedValue([connected]);
    mockGetWorkspace.mockResolvedValue({ workspace: connected, handle: pickedHandle });

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const readyState = capableReady(result.current);
    let connecting!: Promise<void>;
    act(() => {
      connecting = readyState.connectWorkspace();
    });
    expect(showDirectoryPicker).toHaveBeenCalledOnce();
    expect(mockCreateWorkspace).not.toHaveBeenCalled();

    await act(async () => {
      resolvePicker(pickedHandle);
      await connecting;
    });
    expect(mockCreateWorkspace).toHaveBeenCalledWith(pickedHandle);
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
    expect(mockWorkspaceCreated).toHaveBeenCalledWith({ workspaceId: connected.workspaceId });
    expect(capableReady(result.current).value).toEqual({ kind: 'workspace', workspaceId: connected.workspaceId });
  });

  it('reports a cancelled connect once without showing an error', async () => {
    vi.mocked(globalThis.window.showDirectoryPicker).mockRejectedValue(new DOMException('Cancelled', 'AbortError'));
    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const readyState = capableReady(result.current);
    await act(async () => {
      await readyState.connectWorkspace();
    });
    expect(mockWorkspaceOpenFailed).toHaveBeenCalledExactlyOnceWith({ workspaceId: undefined, reason: 'aborted' });
    expect(mockToastError).not.toHaveBeenCalled();
    expect(capableReady(result.current).value).toEqual({ kind: 'home' });
  });

  it('reconnects a known workspace without changing the selected location', async () => {
    const disconnected = workspace(testWorkspaceId('disconnected'), 'Disconnected', 1);
    const replacementHandle = { name: 'Reconnected' };
    mockListWorkspaces.mockResolvedValue([disconnected]);
    mockGetPreference.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: disconnected.workspaceId },
      repaired: undefined,
    });
    mockGetWorkspace
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ workspace: disconnected, handle: replacementHandle });
    vi.mocked(globalThis.window.showDirectoryPicker).mockResolvedValue(
      replacementHandle as unknown as FileSystemDirectoryHandle,
    );

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const recovery = capableReady(result.current).selectedWorkspaceRecovery;
    expect(recovery?.kind).toBe('reconnect');

    await act(async () => {
      await recovery?.run();
    });

    expect(globalThis.window.showDirectoryPicker).toHaveBeenCalledOnce();
    expect(mockReplaceWorkspaceHandle).toHaveBeenCalledWith(disconnected.workspaceId, replacementHandle);
    expect(mockWorkspaceConnected).toHaveBeenCalledWith({ workspaceId: disconnected.workspaceId });
    expect(capableReady(result.current).value).toEqual({
      kind: 'workspace',
      workspaceId: disconnected.workspaceId,
    });
    expect(result.current.canCreate).toBe(true);
  });

  it('retains a disconnected selection when reconnect is cancelled', async () => {
    const disconnected = workspace(testWorkspaceId('disconnected'), 'Disconnected', 1);
    mockListWorkspaces.mockResolvedValue([disconnected]);
    mockGetPreference.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: disconnected.workspaceId },
      repaired: undefined,
    });
    mockGetWorkspace.mockResolvedValue(undefined);
    vi.mocked(globalThis.window.showDirectoryPicker).mockRejectedValue(new DOMException('Cancelled', 'AbortError'));

    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const recovery = capableReady(result.current).selectedWorkspaceRecovery;
    await act(async () => {
      await recovery?.run();
    });

    expect(mockWorkspaceOpenFailed).toHaveBeenCalledExactlyOnceWith({
      workspaceId: disconnected.workspaceId,
      reason: 'aborted',
    });
    expect(mockToastError).not.toHaveBeenCalled();
    expect(capableReady(result.current).value).toEqual({
      kind: 'workspace',
      workspaceId: disconnected.workspaceId,
    });
    expect(result.current.canCreate).toBe(false);
  });

  it('explains an exact reconnect identity conflict without changing the selection', async () => {
    const disconnected = workspace(testWorkspaceId('disconnected'), 'Disconnected', 1);
    mockListWorkspaces.mockResolvedValue([disconnected]);
    mockGetPreference.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: disconnected.workspaceId },
      repaired: undefined,
    });
    mockGetWorkspace.mockResolvedValue(undefined);
    vi.mocked(globalThis.window.showDirectoryPicker).mockResolvedValue({ name: 'Other' } as FileSystemDirectoryHandle);
    mockReplaceWorkspaceHandle.mockRejectedValue(
      new WorkspaceIdentityConflictError('marker-owned-by-another-workspace', {
        workspaceId: disconnected.workspaceId,
        conflictingWorkspaceId: testWorkspaceId('other'),
      }),
    );
    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);

    await act(async () => {
      await capableReady(result.current).selectedWorkspaceRecovery?.run();
    });

    expect(mockToastError).toHaveBeenCalledWith(workspaceIdentityConflictCopy);
    expect(capableReady(result.current).value).toEqual({
      kind: 'workspace',
      workspaceId: disconnected.workspaceId,
    });
  });

  it('explains a reconnect refused for a folder nested with another workspace (project identity OQ10)', async () => {
    const disconnected = workspace(testWorkspaceId('disconnected'), 'Disconnected', 1);
    mockListWorkspaces.mockResolvedValue([disconnected]);
    mockGetPreference.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: disconnected.workspaceId },
      repaired: undefined,
    });
    mockGetWorkspace.mockResolvedValue(undefined);
    vi.mocked(globalThis.window.showDirectoryPicker).mockResolvedValue({ name: 'Parts' } as FileSystemDirectoryHandle);
    const refusal = new WorkspaceOverlapError('workspace', { workspaceId: testWorkspaceId('other') });
    mockReplaceWorkspaceHandle.mockRejectedValue(refusal);
    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);

    await act(async () => {
      await capableReady(result.current).selectedWorkspaceRecovery?.run();
    });

    expect(mockToastError).toHaveBeenCalledWith(refusal.message);
  });

  it('keeps action identities stable across ready-state refreshes', async () => {
    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    const initial = capableReady(result.current);

    await act(async () => {
      await initial.refresh();
    });

    const refreshed = capableReady(result.current);
    expect(refreshed.select).toBe(initial.select);
    expect(refreshed.connectWorkspace).toBe(initial.connectWorkspace);
    expect(refreshed.refresh).toBe(initial.refresh);
  });

  it('ignores a stale refresh that resolves after a newer one', async () => {
    const oldWorkspace = workspace(testWorkspaceId('old'), 'Old', 1);
    const newWorkspace = workspace(testWorkspaceId('new'), 'New', 2);
    const { result } = renderHook(() => useProjectCreationLocation());
    await waitForReady(result);
    let resolveOld!: (workspaces: Workspace[]) => void;
    let resolveNew!: (workspaces: Workspace[]) => void;
    mockListWorkspaces
      .mockImplementationOnce(
        async () =>
          new Promise<Workspace[]>((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockImplementationOnce(
        async () =>
          new Promise<Workspace[]>((resolve) => {
            resolveNew = resolve;
          }),
      );
    mockGetWorkspace.mockImplementation(async (workspaceId) => {
      const row = workspaceId === newWorkspace.workspaceId ? newWorkspace : oldWorkspace;
      return { workspace: row, handle: { name: row.name } };
    });

    const firstRefresh = capableReady(result.current).refresh();
    const secondRefresh = capableReady(result.current).refresh();
    await act(async () => {
      resolveNew([newWorkspace]);
      await secondRefresh;
      resolveOld([oldWorkspace]);
      await firstRefresh;
    });

    expect(capableReady(result.current).options.map(({ label }) => label)).toEqual(['Home', 'New']);
  });

  it('ignores a pending load after unmount', async () => {
    let resolveWorkspaces!: (workspaces: Workspace[]) => void;
    mockListWorkspaces.mockImplementation(
      async () =>
        new Promise<Workspace[]>((resolve) => {
          resolveWorkspaces = resolve;
        }),
    );
    const { result, unmount } = renderHook(() => useProjectCreationLocation());
    expect(result.current.phase).toBe('loading');

    unmount();
    resolveWorkspaces([]);
    await Promise.resolve();
    await Promise.resolve();

    expect(result.current.phase).toBe('loading');
  });
});
