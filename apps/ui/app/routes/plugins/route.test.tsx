import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { MemoryProvider } from '@taucad/filesystem/backend';
import type { WatchEvent } from '@taucad/filesystem';
import type { FileContentResult } from '@taucad/fs-client/file-content-service';
import { FileContentService } from '@taucad/fs-client/file-content-service';
import { WorkerChangeChannel } from '@taucad/fs-client/worker-change-channel';
import { WorkspacePathResolver } from '@taucad/fs-client/workspace-path-resolver';
import { RefreshGenerationGuard } from '@taucad/fs-client/refresh-generation-guard';
import type { ComposedViewClient } from '@taucad/fs-client/composed-view-client';
import { withAuthorityDigest } from '@taucad/ui-core/lib/composed-view-client.fixture';
import type { SkillMetadata } from '@taucad/chat';
import { ObservationService } from '@taucad/fs-client/observation-service';
import { useObservation } from '@taucad/fs-client/react/use-observation';
import type { ObservationWatch } from '@taucad/fs-client/observation-service';

const mockReadFile = vi.fn<(path: string) => Promise<Uint8Array<ArrayBuffer>>>();
const mockWriteFiles = vi.fn<(files: Record<string, { content: Uint8Array<ArrayBuffer> }>) => Promise<void>>();
const mockExists = vi.fn<(path: string) => Promise<boolean>>();
type TestCatalog = { commands: SkillMetadata[]; prompt: SkillMetadata[] };
const catalogHealth = vi.hoisted(() => ({
  status: 'ready' as 'ready' | 'closed',
  retry: vi.fn(),
  service: undefined as ObservationService<TestCatalog> | undefined,
}));
const mockUseSkillsCatalog = vi.fn<() => SkillMetadata[]>();

const mockWatchReady = vi.fn<() => ObservationWatch>();
const contentObservations = new Map<string, ObservationService<FileContentResult>>();
const contentService = {
  observeContent: (path: string) => {
    let service = contentObservations.get(path);
    if (!service) {
      service = new ObservationService<FileContentResult>({
        resource: path,
        watch: () => mockWatchReady(),
        read: async () => {
          try {
            return { kind: 'text', content: await mockReadFile(path) };
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
              return { kind: 'orphaned' };
            }
            throw error;
          }
        },
      });
      contentObservations.set(path, service);
    }
    return service;
  },
};
let actualContentService: FileContentService | undefined;
const openWatch = (): ObservationWatch => ({
  ready: Promise.resolve(),
  closed: new Promise<void>(() => {
    /* Open until this mounted owner is disposed. */
  }),
  dispose: () => undefined,
});

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({
    readFile: mockReadFile,
    writeFiles: mockWriteFiles,
    exists: mockExists,
    contentService: actualContentService ?? contentService,
  }),
}));

vi.mock('#hooks/use-skills-catalog.js', () => ({
  useSkillsCatalog: mockUseSkillsCatalog,
  useSkillsCatalogState: () => {
    const snapshot = useObservation(catalogHealth.service);
    return catalogHealth.service
      ? {
          commands: snapshot.value?.commands ?? [],
          prompt: snapshot.value?.prompt ?? [],
          status: snapshot.status,
          retry: () => catalogHealth.service?.refresh(),
        }
      : { commands: mockUseSkillsCatalog(), prompt: [], status: catalogHealth.status, retry: catalogHealth.retry };
  },
}));

const { default: PluginsRoute } = await import('#routes/plugins/route.js');

const decoder = new TextDecoder();
const encoder = new TextEncoder();
type FileWrites = Record<string, { content: Uint8Array<ArrayBuffer> }>;
type DecodedManifest = {
  readonly skills?: Record<
    string,
    {
      readonly status?: string;
      readonly source?: string;
      readonly installedPath?: string;
      readonly shadowPath?: string;
      readonly version?: string;
    }
  >;
};

function renderRoute(): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <PluginsRoute />
    </MemoryRouter>,
  );
}

function getWrittenContent(writeArgument: FileWrites, path: string): Uint8Array<ArrayBuffer> {
  const write = writeArgument[path];
  if (!write) {
    throw new Error(`Expected write for ${path}`);
  }
  return write.content;
}

function decodeManifest(writeArgument: FileWrites): DecodedManifest {
  return JSON.parse(
    decoder.decode(getWrittenContent(writeArgument, '.agents/plugins/installed.json')),
  ) as DecodedManifest;
}

function getFirstWrite(): FileWrites {
  const call = mockWriteFiles.mock.calls.at(0);
  if (!call) {
    throw new Error('Expected writeFiles to be called');
  }
  const [writeArgument] = call;
  return writeArgument;
}

describe('PluginsRoute', () => {
  it('should preserve a search typed before hydration and apply its filter', async () => {
    const content = (
      <MemoryRouter>
        <PluginsRoute />
      </MemoryRouter>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(content);
    document.body.append(container);
    const input = within(container).getByRole<HTMLInputElement>('searchbox', { name: 'Search plugins' });
    input.value = 'zz-early-plugin-no-match';
    input.focus();
    input.setSelectionRange(3, 7);
    const onRecoverableError = vi.fn();
    const root = hydrateRoot(container, content, { onRecoverableError });
    try {
      expect(await within(container).findByText('No plugins match “zz-early-plugin-no-match”')).toBeInTheDocument();
      expect(within(container).getByRole('searchbox', { name: 'Search plugins' })).toBe(input);
      expect(input).toHaveValue('zz-early-plugin-no-match');
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd]).toEqual([3, 7]);
      expect(onRecoverableError).not.toHaveBeenCalled();
      await userEvent.click(within(container).getByRole('button', { name: 'Clear filters' }));
      expect(input).toHaveValue('');
      expect(within(container).queryByText('No plugins match “zz-early-plugin-no-match”')).not.toBeInTheDocument();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  beforeEach(() => {
    for (const service of contentObservations.values()) {
      service.dispose();
    }
    contentObservations.clear();
    vi.clearAllMocks();
    actualContentService = undefined;
    mockWatchReady.mockReset().mockImplementation(openWatch);
    catalogHealth.status = 'ready';
    catalogHealth.service = undefined;
    mockReadFile.mockRejectedValue(Object.assign(new Error('manifest missing'), { code: 'ENOENT' }));
    mockWriteFiles.mockResolvedValue(undefined);
    mockExists.mockResolvedValue(false);
    mockUseSkillsCatalog.mockReturnValue([]);
  });

  it('gives the filters and a row install control their touch reach at phone and touch-tablet sizes', () => {
    renderRoute();

    // The 32px filters of a touch tablet reach into the desktop's 8px row gap (Rules 1 and 10).
    const plugins = screen.getByRole('button', { name: 'Plugins' });
    expect(plugins.parentElement).toHaveClass('touch-reach-y-1');
    expect(plugins.parentElement).not.toHaveClass('md:pointer-coarse:touch-reach-y-1.5');
    const filters = screen.getByRole('button', { name: 'All' }).parentElement;
    expect(filters).toHaveClass('touch-gap-y-2');
    expect(filters).not.toHaveClass('md:pointer-coarse:touch-gap-y-3');
    // A row's install control reaches 10px: the 24px tablet control's 44, capped at 4px for the 36px phone one.
    expect(screen.getByRole('button', { name: 'Install Woodworking' })).toHaveClass('touch-reach-2.5');
  });

  it('should expose unavailable catalog recovery without marking skill installs authoritative', async () => {
    catalogHealth.status = 'closed';
    renderRoute();
    expect(screen.getByText('Skill updates unavailable')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry skill updates' }));
    expect(catalogHealth.retry).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
    expect(mockWriteFiles).not.toHaveBeenCalled();
  });

  it('should refuse installs throughout held catalog retry until a fresh settled catalog is ready', async () => {
    const closed = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const fresh = Promise.withResolvers<TestCatalog>();
    const watch = vi
      .fn<() => ObservationWatch>()
      .mockReturnValueOnce({ ready: Promise.resolve(), closed: closed.promise, dispose: vi.fn() })
      .mockReturnValueOnce({
        ready: ready.promise,
        closed: new Promise<void>(() => {
          /* Replacement remains connected until cleanup. */
        }),
        dispose: vi.fn(),
      });
    const read = vi
      .fn<() => Promise<TestCatalog>>()
      .mockResolvedValueOnce({ commands: [], prompt: [] })
      .mockReturnValue(fresh.promise);
    const service = new ObservationService<TestCatalog>({ resource: '.agents/catalog', watch, read });
    catalogHealth.service = service;
    const pane = renderRoute();
    try {
      await waitFor(() => {
        expect(read).toHaveBeenCalledOnce();
      });
      await act(async () => {
        closed.resolve();
      });
      expect(screen.getByText('Skill updates unavailable')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole('button', { name: 'Retry skill updates' }));
      expect(screen.getByText('Skill updates pending')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledOnce();
      await act(async () => {
        ready.resolve();
      });
      await waitFor(() => {
        expect(read).toHaveBeenCalledTimes(2);
      });
      expect(screen.getByText('Skill updates pending')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      await act(async () => {
        fresh.resolve({ commands: [], prompt: [] });
      });
      await waitFor(() => {
        expect(screen.queryByText('Skill updates pending')).not.toBeInTheDocument();
      });
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      await waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalledOnce();
      });
    } finally {
      pane.unmount();
      service.dispose();
      ready.resolve();
      fresh.resolve({ commands: [], prompt: [] });
    }
  });

  it('should retry a closed manifest in the same mounted route only after fresh watch acknowledgement', async () => {
    const firstClosed = Promise.withResolvers<void>();
    const nextReady = Promise.withResolvers<void>();
    const disposeFirst = vi.fn();
    mockWatchReady
      .mockReturnValueOnce({ ready: Promise.resolve(), closed: firstClosed.promise, dispose: disposeFirst })
      .mockReturnValueOnce({
        ready: nextReady.promise,
        closed: new Promise<void>(() => {
          /* Replacement remains connected. */
        }),
        dispose: vi.fn(),
      });
    mockReadFile.mockResolvedValue(encoder.encode(JSON.stringify({ skills: {} })));
    renderRoute();
    const heading = screen.getByRole('heading', { level: 1, name: 'Plugins' });
    await waitFor(() => {
      expect(mockReadFile).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      firstClosed.resolve();
    });
    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
    expect(mockWriteFiles).not.toHaveBeenCalled();
    // Recovery uses the existing mounted owner; remounting must not substitute for Retry.
    const retry = await screen.findByRole('button', { name: 'Retry plugin updates' });
    mockReadFile.mockResolvedValue(
      encoder.encode(
        JSON.stringify({
          skills: {
            woodworking: {
              status: 'installed',
              source: 'tau-store',
              installedPath: '.agents/skills/woodworking/SKILL.md',
              version: '1.0.0',
              updatedAt: '2026-10-09T00:00:00.000Z',
            },
          },
        }),
      ),
    );
    await userEvent.click(retry);
    await waitFor(() => {
      expect(mockWatchReady).toHaveBeenCalledTimes(2);
    });
    expect(disposeFirst).toHaveBeenCalledOnce();
    expect(mockReadFile).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
    expect(mockWriteFiles).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Retry plugin updates' })).toBeInTheDocument();
    await act(async () => {
      nextReady.resolve();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Woodworking installed' })).toBeInTheDocument();
    });
    expect(mockReadFile).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('heading', { level: 1, name: 'Plugins' })).toBe(heading);
    expect(screen.queryByRole('button', { name: 'Retry plugin updates' })).not.toBeInTheDocument();
    expect(mockWriteFiles).not.toHaveBeenCalled();
  });

  it('reacquires fresh physical manifest bytes after retry instead of publishing the cached empty manifest', async () => {
    const path = '.agents/plugins/installed.json';
    const provider = new MemoryProvider();
    await provider.writeFile(path, '{}\n');
    const paths = new WorkspacePathResolver('/home');
    const proxy = withAuthorityDigest(mock<ComposedViewClient>());
    proxy.readFile.mockImplementation(async (absolutePath) => {
      const relativePath = paths.toRelativePath(absolutePath);
      if (relativePath === undefined) {
        throw new Error(`Unexpected Home read: ${absolutePath}`);
      }
      return provider.readFile(relativePath);
    });
    const ready = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const rootEvents = new Set<(event: WatchEvent) => void>();
    let holdExact = false;
    const channel = new WorkerChangeChannel({
      transport: {
        listen: () => () => undefined,
        watchReady: (request, callback) => {
          const root = request.paths.includes('.agents');
          if (root) {
            rootEvents.add(callback);
          }
          return {
            ready: !root && holdExact ? ready.promise : Promise.resolve(),
            closed:
              root || holdExact
                ? new Promise<void>(() => {
                    /* Remain open until this dependency lease is retired. */
                  })
                : closed.promise,
            unsubscribe: () => {
              rootEvents.delete(callback);
            },
          };
        },
      },
    });
    const content = new FileContentService({ proxy, paths, channel, refreshGuard: new RefreshGenerationGuard() });
    actualContentService = content;
    const rootLease = content.watchReady({ paths: ['.agents'] }, () => undefined);
    mockReadFile.mockImplementation(async (file) => content.resolveBytes(file));
    expect(decoder.decode(await content.resolveBytes(path))).toBe('{}\n');
    expect(proxy.readFile).toHaveBeenCalledOnce();
    const pane = renderRoute();
    try {
      const heading = screen.getByRole('heading', { level: 1, name: 'Plugins' });
      await waitFor(() => {
        expect(proxy.readFile).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole('button', { name: 'Retry plugin updates' })).not.toBeInTheDocument();
      });
      await act(async () => {
        closed.resolve();
      });
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      holdExact = true;
      await userEvent.click(await screen.findByRole('button', { name: 'Retry plugin updates' }));
      const fresh =
        JSON.stringify({
          skills: {
            woodworking: {
              status: 'installed',
              source: 'tau-store',
              installedPath: '.agents/skills/woodworking/SKILL.md',
              version: '1.0.0',
              updatedAt: '2026-10-08T00:00:00.000Z',
            },
          },
        }) + '\n';
      await provider.writeFile(path, fresh);
      act(() => {
        for (const callback of rootEvents) {
          callback({ type: 'change', path });
        }
      });
      expect(decoder.decode(await provider.readFile(path))).toBe(fresh);
      expect(decoder.decode(await content.resolveBytes(path))).toBe('{}\n');
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      expect(mockWriteFiles).not.toHaveBeenCalled();
      await act(async () => {
        ready.resolve();
      });
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Woodworking installed' })).toBeInTheDocument();
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Plugins' })).toBe(heading);
      expect(mockWriteFiles).not.toHaveBeenCalled();
    } finally {
      pane.unmount();
      rootLease.dispose();
      content.dispose();
    }
  });

  it('settles its installed label after a successful content write with watch delivery delayed', async () => {
    const path = '.agents/plugins/installed.json';
    const provider = new MemoryProvider();
    await provider.writeFile(path, '{}\n');
    const paths = new WorkspacePathResolver('/home');
    const proxy = withAuthorityDigest(mock<ComposedViewClient>());
    proxy.readFile.mockImplementation(async (absolute) => {
      const relative = paths.toRelativePath(absolute);
      if (relative === undefined) {
        throw new Error(`Unexpected Home read: ${absolute}`);
      }
      return provider.readFile(relative);
    });
    proxy.writeFiles.mockImplementation(async (files) => {
      await Promise.all(
        Object.entries(files).map(async ([absolute, file]) => {
          const relative = paths.toRelativePath(absolute);
          if (relative === undefined) {
            throw new Error(`Unexpected Home write: ${absolute}`);
          }
          await provider.writeFile(relative, file.content);
        }),
      );
    });
    const channel = new WorkerChangeChannel({
      transport: {
        listen: () => () => undefined,
        watchReady: () => ({
          ready: Promise.resolve(),
          closed: new Promise<void>(() => {
            /* Watch delivery is deliberately delayed after the write receipt. */
          }),
          unsubscribe: () => undefined,
        }),
      },
    });
    const content = new FileContentService({ proxy, paths, channel, refreshGuard: new RefreshGenerationGuard() });
    actualContentService = content;
    mockReadFile.mockImplementation(async (file) => content.resolveBytes(file));
    const written = Promise.withResolvers<void>();
    mockWriteFiles.mockImplementation(async (files) => {
      await content.writeFiles(files, 'user');
      written.resolve();
    });
    const pane = renderRoute();
    try {
      await waitFor(() => {
        expect(proxy.readFile).toHaveBeenCalledOnce();
      });
      await act(async () => {
        await Promise.resolve();
      });
      await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
      await waitFor(() => {
        expect(mockWriteFiles).toHaveBeenCalledOnce();
      });
      await act(async () => {
        await written.promise;
      });
      const physical = JSON.parse(decoder.decode(await provider.readFile(path))) as DecodedManifest;
      expect(physical.skills?.['woodworking']?.status).toBe('installed');
      expect(await content.resolveBytes(path)).toEqual(await provider.readFile(path));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Woodworking installed' })).toBeInTheDocument();
      });
      await userEvent.click(screen.getByRole('button', { name: 'Woodworking installed' }));
      expect(mockWriteFiles).toHaveBeenCalledOnce();
    } finally {
      pane.unmount();
      content.dispose();
    }
  });

  it('should lead with the page title inside the shell main', () => {
    renderRoute();

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Plugins');
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search plugins' })).toBeInTheDocument();
  });

  it('reports malformed manifest bytes and prevents a default-state install write', async () => {
    mockReadFile.mockResolvedValue(encoder.encode('{bad json'));
    renderRoute();
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));
    expect(mockWriteFiles).not.toHaveBeenCalled();
  });

  it('should install a Tau Plugin Store skill as a visible .agents skill and update the manifest', async () => {
    renderRoute();

    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));

    await waitFor(() => {
      expect(mockWriteFiles).toHaveBeenCalledTimes(1);
    });

    const writeArgument = getFirstWrite();
    expect(writeArgument['.agents/skills/woodworking/SKILL.md']).toBeDefined();
    expect(decoder.decode(getWrittenContent(writeArgument, '.agents/skills/woodworking/SKILL.md'))).toContain(
      'name: woodworking',
    );
    const manifest = decodeManifest(writeArgument);
    const installedSkill = manifest.skills?.['woodworking'];
    expect(installedSkill?.status).toBe('installed');
    expect(installedSkill?.source).toBe('tau-store');
    expect(installedSkill?.installedPath).toBe('.agents/skills/woodworking/SKILL.md');
    expect(installedSkill?.version).toBe('1.0.0');
  });

  it('should preserve an existing user skill by writing the store copy to shadow metadata', async () => {
    mockExists.mockResolvedValue(true);
    mockUseSkillsCatalog.mockReturnValue([
      {
        name: 'woodworking',
        description: 'User-authored woodworking guidance',
        path: '.agents/skills/woodworking',
        source: 'user',
      },
    ]);

    renderRoute();

    await userEvent.click(screen.getByRole('button', { name: 'Install Woodworking' }));

    await waitFor(() => {
      expect(mockWriteFiles).toHaveBeenCalledTimes(1);
    });

    const writeArgument = getFirstWrite();
    expect(writeArgument['.agents/skills/woodworking/SKILL.md']).toBeUndefined();
    expect(writeArgument['.agents/plugins/tau-store/shadowed/woodworking/SKILL.md']).toBeDefined();
    const manifest = decodeManifest(writeArgument);
    const installedSkill = manifest.skills?.['woodworking'];
    expect(installedSkill?.status).toBe('shadowed');
    expect(installedSkill?.shadowPath).toBe('.agents/plugins/tau-store/shadowed/woodworking/SKILL.md');
  });

  it('should render filesystem-backed install state from the manifest', async () => {
    mockReadFile.mockResolvedValue(
      encoder.encode(
        JSON.stringify({
          skills: {
            woodworking: {
              status: 'installed',
              source: 'tau-store',
              installedPath: '.agents/skills/woodworking/SKILL.md',
              version: '1.0.0',
              updatedAt: '2026-06-02T00:00:00.000Z',
            },
          },
        }),
      ),
    );

    renderRoute();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Woodworking installed' })).toBeInTheDocument();
    });
  });

  it('should render create-skill as an installed system skill without an install action', async () => {
    renderRoute();

    await waitFor(() => {
      expect(mockReadFile).toHaveBeenCalledWith('.agents/plugins/installed.json');
    });

    expect(screen.getByRole('heading', { name: 'System' })).toBeInTheDocument();
    expect(screen.getByText('Create Skill')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create Skill installed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install Create Skill' })).not.toBeInTheDocument();
  });
  it('should filter by kind only while a kind is pressed, and list plugins and skills together otherwise', async () => {
    const user = userEvent.setup();
    renderRoute();
    const sections = (): string[] => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    const plugins = screen.getByRole('button', { name: 'Plugins', pressed: false });
    const skills = screen.getByRole('button', { name: 'Skills', pressed: false });
    expect(sections()).toEqual(['Featured', 'System', 'Skills']);

    await user.click(plugins);
    expect(plugins).toHaveAttribute('aria-pressed', 'true');
    expect(sections()).toEqual(['Featured']);

    await user.click(skills);
    expect(plugins).toHaveAttribute('aria-pressed', 'false');
    expect(skills).toHaveAttribute('aria-pressed', 'true');
    expect(sections()).toEqual(['System', 'Skills']);

    await user.click(skills);
    expect(skills).toHaveAttribute('aria-pressed', 'false');
    expect(sections()).toEqual(['Featured', 'System', 'Skills']);
  });

  it('should keep only what Tau builds while Built by Tau is pressed', async () => {
    const user = userEvent.setup();
    renderRoute();
    expect(screen.getByText('GitHub')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Built by Tau' }));

    expect(screen.getByRole('button', { name: 'Built by Tau' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument();
    expect(screen.getByText('Tau Plugin Store')).toBeInTheDocument();
    expect(screen.getByText('Create Skill')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install Woodworking' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByText('GitHub')).toBeInTheDocument();
  });

  it('should show no-match instead of empty sections and restore every section from Clear filters', async () => {
    const user = userEvent.setup();
    renderRoute();
    const search = screen.getByRole('searchbox', { name: 'Search plugins' });

    await user.type(search, 'github');
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(['Featured']);
    expect(screen.getByRole('status')).toMatchTextContent(/^1 of \d+ match$/);

    await user.clear(search);
    await user.type(search, 'no such plugin');
    expect(screen.queryByRole('heading', { level: 2, name: 'Featured' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Skills' })).not.toBeInTheDocument();
    expect(screen.getByText('No plugins match “no such plugin”')).toBeInTheDocument();
    expect(screen.getByRole('status')).toMatchTextContent(/^0 of \d+ match$/);

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Featured',
      'System',
      'Skills',
    ]);
    expect(screen.getByRole('status')).toMatchTextContent(/^\d+ plugins and skills$/);
  });

  it('should name and title each row by its true state, a shadowed skill included', async () => {
    mockReadFile.mockResolvedValue(
      encoder.encode(
        JSON.stringify({
          skills: {
            woodworking: {
              status: 'shadowed',
              source: 'tau-store',
              installedPath: '.agents/skills/woodworking/SKILL.md',
              shadowPath: '.agents/plugins/tau-store/shadowed/woodworking/SKILL.md',
              version: '1.0.0',
              updatedAt: '2026-06-02T00:00:00.000Z',
            },
          },
        }),
      ),
    );
    renderRoute();

    const shadowed = await screen.findByRole('button', { name: 'Woodworking installed, shadowed by your own skill' });
    expect(shadowed).toHaveAttribute('title', 'Woodworking installed, shadowed by your own skill');
    expect(screen.getByRole('button', { name: 'GitHub is not available yet' })).toHaveAttribute(
      'title',
      'GitHub is not available yet',
    );
    expect(screen.getByRole('button', { name: 'Create Skill installed' })).toHaveAttribute(
      'title',
      'Create Skill installed',
    );
  });
});
