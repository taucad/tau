// @vitest-environment jsdom
import type { JSX, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { WorkspaceUnavailableRecovery } from '#routes/w.$workspace.$project/workspace-unavailable-recovery.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const {
  mockBindProjectToWorkspace,
  mockConnectWorkspace,
  mockRefreshWorkspaceCatalog,
  mockReplaceWorkspaceHandle,
  mockSend,
  mockToastError,
  mockToastSuccess,
  mockWorkspaceConnected,
  mockWorkspaceOpenFailed,
} = vi.hoisted(() => ({
  mockBindProjectToWorkspace: vi.fn(),
  mockConnectWorkspace: vi.fn(),
  mockRefreshWorkspaceCatalog: vi.fn(),
  mockReplaceWorkspaceHandle: vi.fn(),
  mockSend: vi.fn(),
  mockToastError: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockWorkspaceConnected: vi.fn(),
  mockWorkspaceOpenFailed: vi.fn(),
}));

vi.mock('#components/ui/floating-panel.js', () => {
  const PassThrough = ({ children }: { children: ReactNode }): JSX.Element => <div>{children}</div>;
  return {
    FloatingPanel: PassThrough,
    FloatingPanelContent: PassThrough,
    FloatingPanelContentBody: PassThrough,
    PaneHeader: ({ title }: { readonly title: string }): JSX.Element => <div>{title}</div>,
  };
});

// Mirrors the real panel: an `unsupported` status shows its copy and no connect command.
vi.mock('@taucad/files-ui/components/filesystem/workspace-directory-panel', () => ({
  WorkspaceDirectoryPanel: ({ onConnect, status }: { onConnect?: () => void; status: string }) =>
    status === 'unsupported' ? (
      <p>Home only</p>
    ) : (
      <button type='button' onClick={onConnect}>
        Reconnect
      </button>
    ),
}));

const folderAccess = vi.hoisted(() => ({ available: true }));

const { mockListWorkspaces } = vi.hoisted(() => ({ mockListWorkspaces: vi.fn(async () => [] as unknown[]) }));

vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getWorkspace: vi.fn(),
  listWorkspaces: mockListWorkspaces,
  requestHandlePermission: vi.fn(),
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({
    bindProjectToWorkspace: mockBindProjectToWorkspace,
    fileManagerRef: { send: mockSend },
    workspace: { replaceWorkspaceHandle: mockReplaceWorkspaceHandle },
  }),
}));

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    connectWorkspace: mockConnectWorkspace,
    refreshWorkspaceCatalog: mockRefreshWorkspaceCatalog,
  }),
}));

vi.mock('#utils/workspace-telemetry.utils.js', () => ({
  useWorkspaceTelemetry: () => ({
    workspaceConnected: mockWorkspaceConnected,
    workspaceCreated: vi.fn(),
    workspaceOpenFailed: mockWorkspaceOpenFailed,
  }),
}));

vi.mock('@taucad/ui/components/sonner', () => ({
  toast: { error: mockToastError, success: mockToastSuccess },
}));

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
  webAccessDirectoryPicker: () =>
    folderAccess.available
      ? {
          pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) =>
            globalThis.window.showDirectoryPicker({ id: options?.id, mode: options?.mode ?? 'readwrite' }),
        }
      : undefined,
}));

describe('WorkspaceUnavailableRecovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    folderAccess.available = true;
    mockListWorkspaces.mockResolvedValue([]);
  });

  it('should say Home is the only location, with no dead folder commands, where folders cannot be connected', async () => {
    folderAccess.available = false;
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('existing'), name: 'Existing' },
      { workspaceId: testWorkspaceId('other'), name: 'Other' },
    ]);

    render(
      <WorkspaceUnavailableRecovery
        reason='disconnected'
        workspaceId={testWorkspaceId('existing')}
        workspaceName='Existing'
      />,
    );

    expect(await screen.findByText('Home only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(mockListWorkspaces).toHaveBeenCalled();
    });
    expect(screen.queryByText('Or switch to another workspace')).not.toBeInTheDocument();
  });

  it('reconnects a disconnected workspace by exact id without rebinding the project', async () => {
    const handle = mock<FileSystemDirectoryHandle>({ name: 'Replacement' });
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn(async () => handle),
    });

    render(
      <WorkspaceUnavailableRecovery
        reason='disconnected'
        workspaceId={testWorkspaceId('existing')}
        workspaceName='Existing Workspace'
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => {
      expect(mockReplaceWorkspaceHandle).toHaveBeenCalledExactlyOnceWith(testWorkspaceId('existing'), handle);
    });
    expect(globalThis.window.showDirectoryPicker).toHaveBeenCalledExactlyOnceWith({
      id: `tau-workspace-${testWorkspaceId('existing')}`,
      mode: 'readwrite',
    });
    expect(mockSend).toHaveBeenCalledExactlyOnceWith({ type: 'reloadWorkspace' });
    expect(mockRefreshWorkspaceCatalog).toHaveBeenCalledOnce();
    expect(mockWorkspaceConnected).toHaveBeenCalledExactlyOnceWith({ workspaceId: testWorkspaceId('existing') });
    expect(mockBindProjectToWorkspace).not.toHaveBeenCalled();
    expect(mockConnectWorkspace).not.toHaveBeenCalled();
  });

  it('says why a folder nested with another workspace was refused (project identity OQ10)', async () => {
    const { WorkspaceOverlapError } = await import('@taucad/ui-core/filesystem/workspace-errors');
    const refusal = new WorkspaceOverlapError('workspace', { workspaceId: testWorkspaceId('other') });
    mockReplaceWorkspaceHandle.mockRejectedValueOnce(refusal);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn(async () => mock<FileSystemDirectoryHandle>({ name: 'Parts' })),
    });

    render(
      <WorkspaceUnavailableRecovery
        reason='disconnected'
        workspaceId={testWorkspaceId('existing')}
        workspaceName='Existing'
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledExactlyOnceWith(refusal.message);
    });
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('leaves the workspace disconnected when the picker is cancelled', async () => {
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', {
      configurable: true,
      value: vi.fn(async () => {
        throw new DOMException('Cancelled', 'AbortError');
      }),
    });

    render(
      <WorkspaceUnavailableRecovery
        reason='disconnected'
        workspaceId={testWorkspaceId('existing')}
        workspaceName='Existing'
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => {
      expect(mockWorkspaceOpenFailed).toHaveBeenCalledExactlyOnceWith({
        workspaceId: testWorkspaceId('existing'),
        reason: 'aborted',
      });
    });
    expect(mockReplaceWorkspaceHandle).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });
});
