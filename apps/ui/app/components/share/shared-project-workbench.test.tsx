import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import { createOpenWaitRecord, openWaitContext } from '#hooks/use-wait-start.js';
import type { OpenWait } from '#hooks/use-wait-start.js';
import { SharedProjectHydrator, SharedProjectWorkbench } from '#components/share/shared-project-workbench.js';
import { killMemory, modelKeyOf } from '#lib/kill-memory.js';
import { readBuildId } from '#lib/build-identity.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { publicationIdSchema } from '@taucad/project-core/publication-id';
import type { ParsedPublication } from '@taucad/publish-ui/components/share/parsed-publication';

const fileManager = vi.hoisted(() => {
  let visiblePaths: string[] = [];
  let pendingPaths: string[] = [];
  let releaseRootListing: (() => void) | undefined;
  let rootListing: Promise<void> = Promise.resolve();

  const mount = vi.fn();
  const unmount = vi.fn();
  const clientWriteFiles = vi.fn();
  const writeFiles = vi.fn();
  const listDirectory = vi.fn();
  const whenServicesReady = vi.fn();

  const reset = (): void => {
    visiblePaths = ['node_modules'];
    pendingPaths = [];
    rootListing = new Promise<void>((resolve) => {
      releaseRootListing = resolve;
    });

    mount.mockReset().mockResolvedValue(undefined);
    unmount.mockReset();
    clientWriteFiles.mockReset().mockResolvedValue(undefined);
    writeFiles.mockReset().mockImplementation(async (files: Record<string, unknown>) => {
      pendingPaths = Object.keys(files);
    });
    listDirectory.mockReset().mockImplementation(async () => {
      await rootListing;
      visiblePaths = [...new Set([...visiblePaths, ...pendingPaths])].sort();
      return [];
    });
    whenServicesReady.mockReset().mockResolvedValue({ treeService: { listDirectory } });
  };

  return {
    clientWriteFiles,
    listDirectory,
    mount,
    releaseRootListing: () => {
      releaseRootListing?.();
    },
    reset,
    unmount,
    visiblePaths: () => visiblePaths,
    whenServicesReady,
    writeFiles,
  };
});

vi.mock('#hooks/use-file-manager.js', () => ({
  FileManagerProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
  useFileManager: () => ({
    client: { writeFiles: fileManager.clientWriteFiles },
    workspace: { mount: fileManager.mount, unmount: fileManager.unmount },
    whenServicesReady: fileManager.whenServicesReady,
    writeFiles: fileManager.writeFiles,
  }),
}));

// Stands in for the provider that creates the kernel and its runtime worker.
const projectProvider = vi.hoisted(() => vi.fn());
const viewPing = vi.hoisted(() => vi.fn());
vi.mock('@taucad/publish-ui/components/share/use-view-ping', () => ({ useViewPing: viewPing }));

vi.mock('#hooks/project-provider.js', () => ({
  ProjectProvider: (props: { readonly children: React.JSX.Element; readonly profile: string }): React.JSX.Element => {
    projectProvider(props);
    return props.children;
  },
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: vi.fn(),
  useParameterSetActor: () => undefined,
}));

vi.mock('@taucad/ui/hooks/use-mobile', () => ({
  useIsMobile: () => true,
}));

vi.mock('#hooks/use-editor-document-session.js', () => ({
  EditorDocumentSessionProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element =>
    children,
}));

vi.mock('@taucad/viewer/hooks/use-webgl-context-tracker', () => ({
  WebglContextTrackerProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
}));

vi.mock('#routes/w.$workspace.$project/revision-provider.js', () => ({
  RevisionProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-provider.js', () => ({
  ProjectWorkspaceProvider: ({ children }: { readonly children: React.JSX.Element }): React.JSX.Element => children,
}));

vi.mock('#routes/w.$workspace.$project/chat-viewer-dockview.js', () => ({
  ViewerDockview: () => null,
  ViewerFrame: () => null,
}));

vi.mock('#routes/w.$workspace.$project/chat-workbench-dockview.js', () => ({
  WorkbenchDockview: () => <p>Workbench panes</p>,
}));

vi.mock('#routes/w.$workspace.$project/chat-parameters.js', () => ({
  ChatParameters: () => <p>Parameters body</p>,
}));

/* The shown surface as the shared profile's editor record holds it, kept in React state here. */
vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', async () => {
  const { useState } = await import('react');
  return {
    useChatInterfaceState: () => {
      const [activeTab, setActiveTab] = useState('viewer');
      return {
        activeTab,
        drawerOpen: activeTab !== 'viewer',
        snapPoints: [0.6, 1],
        activeSnapPoint: 0.6,
        handleTabChange: setActiveTab,
        handleDrawerChange: (open: boolean) => {
          if (!open) {
            setActiveTab('viewer');
          }
        },
        handleSnapChange: () => undefined,
      };
    },
  };
});

vi.mock('#components/share/fork-action.js', () => ({
  ForkAction: () => <button type='button'>Remix</button>,
}));

vi.mock('#routes/w.$workspace.$project/project-export-action.js', () => ({
  ProjectExportAction: () => <button type='button'>Export</button>,
}));

const sharedFiles = {
  'main.ts': { content: new Uint8Array([1]) },
  'lib/profile.ts': { content: new Uint8Array([2]) },
  'tau.json': { content: new Uint8Array([3]) },
  'package.json': { content: new Uint8Array([4]) },
  '.tau/parameters/main.ts.json': { content: new Uint8Array([5]) },
};

const projectId = exampleId(projectIdSchema, 'shared-test');
const publication: ParsedPublication = {
  id: exampleId(publicationIdSchema, 'pub_workbench'),
  title: 'Workbench fixture',
  visibility: 'public',
  viewerRole: 'public',
  entryPath: 'main.ts',
  ownerSnapshot: null,
  forkCount: 0,
  viewCount: 0,
  createdAt: '2025-01-01T00:00:00.000Z',
};

const TreeProbe = (): React.JSX.Element => (
  <output data-testid='shared-tree'>{fileManager.visiblePaths().join('|')}</output>
);

describe('SharedProjectHydrator', () => {
  beforeEach(() => {
    fileManager.reset();
  });

  it('should expose every hydrated project file before rendering the shared workbench', async () => {
    const rendered = render(
      <SharedProjectHydrator
        files={sharedFiles}
        rootDirectory='/previews/shared-test'
        storageRootKey='memory:preview:shared-test'
      >
        <TreeProbe />
      </SharedProjectHydrator>,
    );

    expect(screen.getByRole('main', { name: 'Opening shared project' })).toBeInTheDocument();
    await waitFor(() => {
      expect(fileManager.listDirectory).toHaveBeenCalledWith('');
    });
    expect(screen.queryByTestId('shared-tree')).not.toBeInTheDocument();

    await act(async () => {
      fileManager.releaseRootListing();
    });

    expect(await screen.findByTestId('shared-tree')).toHaveTextContent(
      ['.tau/parameters/main.ts.json', 'lib/profile.ts', 'main.ts', 'node_modules', 'package.json', 'tau.json'].join(
        '|',
      ),
    );
    expect(fileManager.mount).toHaveBeenCalledWith('/previews/shared-test', {
      backend: 'memory',
      storageRootKey: 'memory:preview:shared-test',
      // RC6: the shared project's own files, hydrated into a throwaway root.
      class: 'authored',
    });
    expect(fileManager.writeFiles).toHaveBeenCalledWith(sharedFiles);
    expect(fileManager.clientWriteFiles).not.toHaveBeenCalled();

    rendered.unmount();
    expect(fileManager.unmount).toHaveBeenCalledWith('/previews/shared-test');
  });
});

/** The page's open, counted from the link. */
const pageOpen: OpenWait = { startedAt: 0, isRevealed: true, record: createOpenWaitRecord() };

const renderWorkbench = (viewedPublication: ParsedPublication = publication): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <MemoryRouter>
        <SharedProjectWorkbench
          shouldTrackView
          projectId={projectId}
          publication={viewedPublication}
          hydratedFiles={sharedFiles}
        />
      </MemoryRouter>
    </TooltipProvider>,
  );

describe('SharedProjectWorkbench', () => {
  beforeEach(() => {
    fileManager.reset();
    projectProvider.mockReset();
    viewPing.mockReset();
    globalThis.sessionStorage.clear();
    // The paused-model suite records kills here; in a shuffled order they would pause these models too.
    globalThis.localStorage.clear();
  });

  it('should not start a kernel for a shared model until the viewer chooses to run it', async () => {
    renderWorkbench();

    expect(screen.getByRole('main', { name: publication.title })).toBeInTheDocument();
    expect(screen.getByText(/executes that code in this browser/)).toBeInTheDocument();
    expect(projectProvider).not.toHaveBeenCalled();
    expect(fileManager.mount).not.toHaveBeenCalled();
    expect(viewPing).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Run this model' }));
    await act(async () => {
      fileManager.releaseRootListing();
    });

    await waitFor(() => {
      expect(projectProvider).toHaveBeenCalledWith(expect.objectContaining({ profile: 'shared' }));
      expect(viewPing).toHaveBeenCalledWith(expect.objectContaining({ publicationId: publication.id }));
    });
  });

  it('should run the same shared model again in this session without asking', async () => {
    const first = renderWorkbench();
    await userEvent.click(screen.getByRole('button', { name: 'Run this model' }));
    first.unmount();
    projectProvider.mockReset();
    fileManager.reset();

    renderWorkbench();
    await act(async () => {
      fileManager.releaseRootListing();
    });

    expect(screen.queryByRole('button', { name: 'Run this model' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(projectProvider).toHaveBeenCalled();
    });
  });

  it('should run a publication for its owner without asking', async () => {
    renderWorkbench({ ...publication, viewerRole: 'owner' });
    await act(async () => {
      fileManager.releaseRootListing();
    });

    expect(screen.queryByRole('button', { name: 'Run this model' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(projectProvider).toHaveBeenCalled();
    });
  });

  it('should count the open from the link, or from the press that let the model run', async () => {
    const clock = { at: 2000, now: () => clock.at };
    const renderAt = (viewerRole: ParsedPublication['viewerRole']): ReturnType<typeof render> =>
      render(
        <WaitClockProvider clock={clock}>
          <openWaitContext.Provider value={pageOpen}>
            <MemoryRouter>
              <SharedProjectWorkbench
                projectId={projectId}
                publication={{ ...publication, viewerRole }}
                hydratedFiles={sharedFiles}
              />
            </MemoryRouter>
          </openWaitContext.Provider>
        </WaitClockProvider>,
      );
    const revealDelay = (): string | undefined =>
      document
        .querySelector<HTMLElement>('[data-slot=wait-indicator-body]')
        ?.style.getPropertyValue('--wait-reveal-delay');

    const owned = renderAt('owner');
    expect(screen.getByRole('main', { name: 'Opening shared project' })).toBeInTheDocument();
    expect(revealDelay()).toBe('-1700ms');
    owned.unmount();

    renderAt('public');
    clock.at = 9000;
    await userEvent.click(screen.getByRole('button', { name: 'Run this model' }));
    expect(revealDelay()).toBe('300ms');
  });

  it("should open its panes from the phone shell's bottom bar on phones, with no Workbench button", async () => {
    renderWorkbench();
    await userEvent.click(screen.getByRole('button', { name: 'Run this model' }));
    await act(async () => {
      fileManager.releaseRootListing();
    });

    // One phone shell serves the project page and the shared pages (Mobile UI Policy, Rule 14).
    const navigation = await screen.findByRole('navigation', { name: 'Workbench' });
    expect(within(await screen.findByRole('banner')).queryByRole('button', { name: 'Workbench' })).toBeNull();
    await userEvent.click(within(navigation).getByRole('button', { name: 'Parameters' }));

    const drawer = await screen.findByRole('dialog', { name: 'Project workbench' });
    expect(await within(drawer).findByText('Parameters body')).toBeInTheDocument();
    expect(screen.queryByText('Workbench panes')).toBeNull();
  });
});

describe('SharedProjectWorkbench paused model (crash capture blueprint)', () => {
  const owned: ParsedPublication = { ...publication, viewerRole: 'owner' };
  const build = (): string | undefined => {
    const id = readBuildId();
    return id === 0 ? undefined : String(id);
  };

  beforeEach(() => {
    fileManager.reset();
    projectProvider.mockReset();
    globalThis.localStorage.clear();
  });

  it('pauses a model that stopped the page here last time, starts no kernel, and runs once on Try again', async () => {
    killMemory.record(modelKeyOf(owned.id), build(), Date.now());
    renderWorkbench(owned);

    expect(screen.getByRole('heading', { name: 'We paused this model' })).toBeInTheDocument();
    /* No thumbnail in the fixture: the facts line names the entry file. */
    expect(screen.getByText('main.ts')).toBeInTheDocument();
    expect(projectProvider).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      fileManager.releaseRootListing();
    });
    await waitFor(() => {
      expect(projectProvider).toHaveBeenCalled();
    });
  });

  it('shows the repeat state after a kill that followed Try again', () => {
    killMemory.record(modelKeyOf(owned.id), build(), Date.now() - 1000);
    killMemory.record(modelKeyOf(owned.id), build(), Date.now());
    renderWorkbench(owned);

    expect(screen.getByRole('heading', { name: 'This model can’t run on this device yet' })).toBeInTheDocument();
    expect(projectProvider).not.toHaveBeenCalled();
  });

  it('runs a model with no kill memory as before', async () => {
    renderWorkbench(owned);

    expect(screen.queryByRole('heading', { name: 'We paused this model' })).not.toBeInTheDocument();
    await act(async () => {
      fileManager.releaseRootListing();
    });
    await waitFor(() => {
      expect(projectProvider).toHaveBeenCalled();
    });
  });
});
