// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudProject } from '#hooks/use-cloud-projects.js';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Deployment environment keys.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));

/**
 * **Reconnect** on a kept browser folder handle (project identity W8, OQ5): the prompt's own click asks the folder's
 * permission through the real permission request, the catalog refreshes, and the copy that folder holds opens. Only
 * the handle and the stores around it are stand-ins.
 */

const projectId = projectIdSchema.parse('proj_eeeeeeeeeeeeeeeeeeeee');
const entry: CloudProject = { id: projectId, name: 'Twin Shaft', role: 'owner' };

const { handle, catalog, mockRefreshCatalog, mockCreateProject } = vi.hoisted(() => {
  const state = { refreshed: false };
  return {
    /* A browser folder handle kept from an earlier session: its permission lapsed with that session. */
    handle: {
      kind: 'directory',
      name: 'Drive',
      queryPermission: vi.fn(async () => 'prompt'),
      requestPermission: vi.fn(async () => 'granted'),
    },
    catalog: state,
    mockRefreshCatalog: vi.fn(async () => {
      state.refreshed = true;
    }),
    mockCreateProject: vi.fn(),
  };
});

vi.mock('#runtime/app-runtime-provider.js', () => ({ useOptionalAppRuntime: () => undefined }));
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWorkingCopiesOfProject: async () => [
    {
      workingCopyId: 'wc_reconnectcopy00000000',
      projectId,
      origin: 'cloned',
      backend: 'webaccess',
      workspaceId: 'wsp_drive',
      providerBasePath: '/twin-shaft',
    },
  ],
  getWorkspace: async (workspaceId: string) => ({ workspaceId, handle }),
  getWorkspaceMetadata: async () => ({ name: 'Drive' }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    createProject: mockCreateProject,
    /* The listing reads the folder away until the catalog has been refreshed with the granted folder, which then
     * lists its copy. */
    getProjectListing: async () => ({
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
      ...(catalog.refreshed
        ? {
            projects: [
              {
                projectId,
                slugs: { workspaceSlug: 'drive', projectSlug: 'twin-shaft' },
                library: { workingCopyId: 'wc_reconnectcopy00000000', projectId, lastActivityAt: 3 },
              },
            ],
          }
        : {
            projects: [],
            awayCopies: [{ workingCopyId: 'wc_reconnectcopy00000000', projectId, place: 'Drive/twin-shaft' }],
          }),
    }),
    getProjectLibraryState: async () => undefined,
    refreshWorkspaceCatalog: mockRefreshCatalog,
  }),
}));

const { useAwayCopyPrompt } = await import('#components/project-library/away-copy-dialog.js');
const { useOpenCloudProject } = await import('#hooks/use-open-cloud-project.js');

function Harness(): React.JSX.Element {
  const prompt = useAwayCopyPrompt();
  const open = useOpenCloudProject(prompt.ask);
  const location = useLocation();
  return (
    <>
      <button type='button' onClick={async () => open(entry)}>
        Open
      </button>
      <output aria-label='Location'>{location.pathname}</output>
      {prompt.dialog}
    </>
  );
}

describe('Reconnect on a kept browser folder', () => {
  beforeEach(() => {
    catalog.refreshed = false;
    handle.requestPermission.mockClear();
    mockRefreshCatalog.mockClear();
    mockCreateProject.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('should ask the folder’s permission, refresh the catalog and open the copy it holds', async () => {
    render(
      <MemoryRouter initialEntries={['/projects']}>
        <Harness />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Drive/twin-shaft');
    expect(handle.requestPermission).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent('/w/drive/twin-shaft');
    });
    expect(handle.requestPermission).toHaveBeenCalledExactlyOnceWith({ mode: 'readwrite' });
    expect(mockRefreshCatalog).toHaveBeenCalledOnce();
    expect(mockCreateProject).not.toHaveBeenCalled();
  });
});
