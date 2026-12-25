import { projectIdSchema } from '@taucad/project-core/project-id';
import { exampleId } from '@taucad/ids/testing';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { offlineAvailabilityTitle } from '#lib/offline-copy.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { mock } from 'vitest-mock-extended';
import type { ProjectFileSystemConfig, Workspace, WorkspaceConnection } from '@taucad/files-ui/filesystem/handle-store';
import type { ConnectedWorkspace } from '@taucad/project-library/runtime/project-library-workspace';
import { FileSystemSettings } from '#components/settings/filesystem-settings.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

vi.mock('@taucad/files-ui/filesystem/use-persistent-storage-status', () => ({
  usePersistentStorageStatus: () => 'best-effort',
}));

type ToastSuccessOptions = {
  readonly action: { readonly label: string; readonly onClick: () => void | Promise<void> };
};

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: () => ['indexeddb', vi.fn()],
}));

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    assertWorkspaceMutationAllowed: mockAssertWorkspaceMutationAllowed,
    workspaceConnection: { phase: 'idle' },
    connectWorkspace: mockConnectWorkspace,
    refreshWorkspaceCatalog: mockRefreshWorkspaceCatalog,
  }),
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({
    fileManagerRef: mockFileManagerRef,
    workspace: {
      syncProjectRoots: vi.fn(),
      replaceWorkspaceHandle: vi.fn(),
      disconnectWorkspace: mockDisconnectWorkspace,
      restoreWorkspaceHandle: mockRestoreWorkspaceHandle,
    },
  }),
}));

const {
  mockAssertWorkspaceMutationAllowed,
  mockFileManagerRef,
  mockCheckHandlePermission,
  mockConnectWorkspace,
  mockCreateWorkspace,
  mockDisconnectWorkspace,
  mockGetWorkspace,
  mockListProjectsForWorkspace,
  mockListWorkspaces,
  mockRefreshWorkspaceCatalog,
  mockRestoreWorkspaceHandle,
  mockToastError,
  mockToastInfo,
  mockToastSuccess,
  mockWorkspaceConnected,
  mockWorkspaceCreated,
} = await vi.hoisted(async () => {
  /* The fixture is read here: a hoisted factory runs before the file's imports. */
  const { testWorkspaceId } = await import('@taucad/files-ui/testing/workspace-id.fixture');
  return {
    mockAssertWorkspaceMutationAllowed: vi.fn(),
    /* The root file manager, as far as the folder rows read it: started, with Home's root status and the connected
     * folder's published, not in `error` and not in safe mode. One snapshot object, as an actor returns until it changes,
     * so a selector over it settles. */
    mockFileManagerRef: {
      snapshot: {
        status: 'active',
        matches: () => false,
        context: {
          rootStatuses: [
            { storageRootKey: 'opfs:origin', backend: 'opfs', state: 'available' },
            { storageRootKey: `webaccess:${testWorkspaceId('connected')}`, backend: 'webaccess', state: 'available' },
          ],
          safeMode: false,
        },
      },
      getSnapshot() {
        return this.snapshot;
      },
      subscribe: () => ({ unsubscribe: () => undefined }),
      send: vi.fn(),
    },
    mockCheckHandlePermission: vi.fn(),
    mockConnectWorkspace: vi.fn<() => Promise<ConnectedWorkspace | undefined>>(),
    mockCreateWorkspace: vi.fn<(handle: FileSystemDirectoryHandle) => Promise<WorkspaceConnection>>(),
    mockDisconnectWorkspace: vi.fn(),
    mockGetWorkspace: vi.fn(),
    mockListProjectsForWorkspace: vi.fn<() => Promise<ProjectFileSystemConfig[]>>(async () => []),
    mockListWorkspaces: vi.fn<() => Promise<Workspace[]>>(async () => []),
    mockRefreshWorkspaceCatalog: vi.fn(),
    mockRestoreWorkspaceHandle: vi.fn(async () => true),
    mockToastError: vi.fn(),
    mockToastInfo: vi.fn(),
    mockToastSuccess: vi.fn<(message: string, options?: ToastSuccessOptions) => void>(),
    mockWorkspaceConnected: vi.fn(),
    mockWorkspaceCreated: vi.fn(),
  };
});

vi.mock('#utils/workspace-telemetry.utils.js', () => ({
  useWorkspaceTelemetry: () => ({
    workspaceCreated: mockWorkspaceCreated,
    workspaceConnected: mockWorkspaceConnected,
    workspaceOpenFailed: vi.fn(),
  }),
}));

const folderAccess = vi.hoisted(() => ({ available: true }));

vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  isFileSystemAccessSupported: true,
  directoryPicker: () => ({
    available: folderAccess.available,
    backend: 'webaccess',
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) => {
      const handle = await globalThis.window.showDirectoryPicker({
        id: options?.id,
        mode: options?.mode ?? 'readwrite',
      });
      return { backend: 'webaccess', handle };
    },
  }),
  webAccessDirectoryPicker: () => ({
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) =>
      globalThis.window.showDirectoryPicker({ id: options?.id, mode: options?.mode ?? 'readwrite' }),
  }),
}));

vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  refreshPersistentStorageStatus: vi.fn(async () => undefined),
  checkHandlePermission: mockCheckHandlePermission,
  createWorkspace: mockCreateWorkspace,
  getWorkspace: mockGetWorkspace,
  listProjectsForWorkspace: mockListProjectsForWorkspace,
  listWorkspaces: mockListWorkspaces,
  requestHandlePermission: vi.fn(),
}));

/* The self-host build gates nothing; the Free row closes the gate the cloud build reads. */

vi.mock('@taucad/ui/components/sonner', () => ({
  toast: {
    error: mockToastError,
    info: mockToastInfo,
    success: mockToastSuccess,
  },
}));

const stubEstimate = (estimate: () => Promise<StorageEstimate>): void => {
  Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: { estimate } });
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mockListWorkspaces.mockResolvedValue([]);
  mockListProjectsForWorkspace.mockResolvedValue([]);
  mockRestoreWorkspaceHandle.mockResolvedValue(true);
  stubEstimate(async () => ({ usage: 0, quota: 100 }));
  mockConnectWorkspace.mockImplementation(async () => {
    const handle = await globalThis.window.showDirectoryPicker({ id: 'tau-workspace', mode: 'readwrite' });
    const workspace = await mockCreateWorkspace(handle);
    return { workspace, projectCount: 0, minted: workspace.minted };
  });
});

afterEach(() => {
  Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: undefined });
});

describe('FileSystemSettings storage usage', () => {
  it('warns when origin storage is above 80% of quota', async () => {
    stubEstimate(async () => ({ usage: 85, quota: 100 }));

    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    expect(await screen.findByText(/storage is nearly full/i)).toBeInTheDocument();
  });

  it('does not warn below the pressure threshold', async () => {
    stubEstimate(async () => ({ usage: 10, quota: 100 }));

    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    await screen.findByText('Space used');
    expect(screen.queryByText(/storage is nearly full/i)).not.toBeInTheDocument();
  });

  it('logs instead of silently swallowing an estimate failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubEstimate(async () => {
      throw new Error('estimate unavailable');
    });

    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    await waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });
    expect(within(screen.getByRole('region', { name: 'Browser storage' })).getByRole('status')).toHaveTextContent(
      'Saved in this browser',
    );
  });

  it('should offer Make Tau available offline beside browser storage (OW4)', () => {
    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    expect(
      within(screen.getByRole('region', { name: offlineAvailabilityTitle })).getByRole('switch', {
        name: offlineAvailabilityTitle,
      }),
    ).toBeInTheDocument();
  });
});

describe('FileSystemSettings workspace creation', () => {
  const connect = async (): Promise<void> => {
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', {
      configurable: true,
      value: async () => ({ name: 'tau-workspace' }),
    });
    render(<FileSystemSettings />, { wrapper: TooltipProvider });
    const addButton = await screen.findByRole('button', { name: /add workspace/i });
    addButton.click();
  };

  it('reports the workspace identity once, and only for a minted workspace', async () => {
    mockCreateWorkspace.mockResolvedValue({
      workspaceId: testWorkspaceId('new'),
      name: 'tau-workspace',
      lastConnectedAt: 1,
      slug: 'tau-workspace',
      minted: true,
    });

    await connect();

    await waitFor(() => {
      expect(mockWorkspaceCreated).toHaveBeenCalledExactlyOnceWith({ workspaceId: testWorkspaceId('new') });
    });
    expect(mockCreateWorkspace).toHaveBeenCalledWith(expect.anything());
  });

  it('does not count a reconnect as a creation', async () => {
    mockCreateWorkspace.mockResolvedValue({
      workspaceId: testWorkspaceId('existing'),
      name: 'tau-workspace',
      lastConnectedAt: 1,
      slug: 'tau-workspace',
      minted: false,
    });

    await connect();

    await waitFor(() => {
      expect(mockCreateWorkspace).toHaveBeenCalled();
    });
    expect(mockWorkspaceCreated).not.toHaveBeenCalled();
  });
});

describe('FileSystemSettings workspace disconnect', () => {
  const workspace = {
    workspaceId: testWorkspaceId('connected'),
    name: 'Workshop',
    lastConnectedAt: 1,
    slug: 'workshop',
  };
  const handle = mock<FileSystemDirectoryHandle>({ name: 'Workshop' });

  beforeEach(() => {
    mockListWorkspaces.mockResolvedValue([workspace]);
    const projects: ProjectFileSystemConfig[] = Array.from({ length: 102 }, (_, index) => ({
      projectId: exampleId(projectIdSchema, `${index}`),
      backend: 'webaccess',
      workspaceId: workspace.workspaceId,
      providerBasePath: `project-${index}`,
    }));
    mockListProjectsForWorkspace.mockResolvedValue(projects);
    mockGetWorkspace.mockResolvedValue({ workspace, handle });
    mockCheckHandlePermission.mockResolvedValue('granted');
    mockDisconnectWorkspace.mockResolvedValue({ workspace, handle });
  });

  it('should disconnect immediately even when projects remain bound and expose Undo', async () => {
    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    const disconnect = await screen.findByRole('button', { name: 'Disconnect workspace' });
    fireEvent.click(disconnect);

    await waitFor(() => {
      expect(mockDisconnectWorkspace).toHaveBeenCalledExactlyOnceWith(workspace.workspaceId);
    });
    expect(mockAssertWorkspaceMutationAllowed).not.toHaveBeenCalled();
    expect(mockToastSuccess.mock.calls.at(-1)?.[0]).toBe('Disconnected workspace "Workshop"');

    const options = mockToastSuccess.mock.calls.at(-1)?.[1];
    if (!options) {
      throw new Error('Expected Undo toast options');
    }
    expect(options.action.label).toBe('Undo');
    await act(async () => options.action.onClick());

    await waitFor(() => {
      expect(mockRestoreWorkspaceHandle).toHaveBeenCalledExactlyOnceWith(workspace.workspaceId, handle);
    });
    expect(mockRefreshWorkspaceCatalog).toHaveBeenCalledOnce();
    expect(mockWorkspaceConnected).toHaveBeenCalledWith({ workspaceId: workspace.workspaceId });
  });

  it('should render Reconnect instead of Disconnect when the handle is absent', async () => {
    mockGetWorkspace.mockResolvedValue(undefined);

    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect workspace' })).not.toBeInTheDocument();
  });

  it('should surface Undo failures without an unhandled rejection', async () => {
    mockRestoreWorkspaceHandle.mockRejectedValue(new Error('restore failed'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<FileSystemSettings />, { wrapper: TooltipProvider });
    const disconnect = await screen.findByRole('button', { name: 'Disconnect workspace' });
    fireEvent.click(disconnect);
    await waitFor(() => {
      expect(mockToastSuccess).toHaveBeenCalled();
    });

    const options = mockToastSuccess.mock.calls.at(-1)?.[1];
    if (!options) {
      throw new Error('Expected Undo toast options');
    }
    await act(async () => options.action.onClick());

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('Couldn’t reconnect the folder. Try again.');
    });
    expect(error).toHaveBeenCalled();
  });
});

/** Auto-bring on sign-in was removed: it cloned cloud projects under their cloud id into a second root (R9). */
describe('FileSystemSettings cloud projects', () => {
  it('should not offer a setting that brings cloud projects onto this device', async () => {
    stubEstimate(async () => ({ usage: 0, quota: 0 }));
    render(<FileSystemSettings />, { wrapper: TooltipProvider });

    expect(await screen.findByText('Browser storage')).toBeInTheDocument();
    expect(screen.queryByText('Cloud projects')).not.toBeInTheDocument();
  });
});

describe('FileSystemSettings without folder access', () => {
  afterEach(() => {
    folderAccess.available = true;
  });

  it('should leave out the Workspaces section where folders cannot be connected (Safari, Brave)', async () => {
    folderAccess.available = false;
    render(
      <TooltipProvider>
        <FileSystemSettings />
      </TooltipProvider>,
    );

    expect(await screen.findByRole('region', { name: 'Browser storage' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Workspaces' })).not.toBeInTheDocument();
  });

  it('should keep the Workspaces section where folders can be connected', async () => {
    render(
      <TooltipProvider>
        <FileSystemSettings />
      </TooltipProvider>,
    );

    expect(await screen.findByRole('region', { name: 'Workspaces' })).toBeInTheDocument();
  });
});
