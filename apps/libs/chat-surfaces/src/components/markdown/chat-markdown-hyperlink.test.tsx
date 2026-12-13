// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { mock } from 'vitest-mock-extended';
import type { FileTreeService } from '@taucad/fs-client/file-tree-service';
import { ChatMarkdownHyperlink, chatFileHref } from '#components/markdown/chat-markdown-hyperlink.js';
import { ProjectContext } from '@taucad/ui-core/contexts/project-context';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectContextValue } from '@taucad/ui-core/contexts/project-context';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  getEntry: vi.fn(),
  writeFile: vi.fn(),
  read: vi.fn(),
  error: vi.fn(),
  bridge: undefined as undefined | { generatedImages: { read: (path: string) => Promise<unknown> } },
}));

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopBridge: () => mocks.bridge,
  nodeHomeRoot: () => '/Users/tester/Tau/home',
}));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectFileSystemConfig: async () => ({ backend: 'node', providerBasePath: 'project-1' }),
}));
vi.mock('@taucad/ui/components/sonner', () => ({ toast: { error: mocks.error } }));

beforeEach(() => {
  mocks.send.mockReset();
  mocks.getEntry.mockReset();
  mocks.writeFile.mockReset();
  mocks.read.mockReset();
  mocks.error.mockReset();
  mocks.bridge = undefined;
});

const project: ProjectContextValue = {
  routeKey: workingCopyIdSchema.parse('wc_project10000000000000'),
  cloudProjectId: undefined,
  projectRef: { send: vi.fn() },
  editorRef: { send: mocks.send },
  modelInteractionRef: mock<ProjectContextValue['modelInteractionRef']>(),
};
const fileManager = mock<FileManagerContextValue>({
  whenServicesReady: async () => ({ treeService: mock<FileTreeService>({ getEntry: mocks.getEntry }) }),
  writeFile: mocks.writeFile,
});

function renderLink(href: string): void {
  render(
    <MemoryRouter initialEntries={['/w/home/project-1']}>
      <ProjectContext.Provider value={project}>
        <FileManagerContext.Provider value={fileManager}>
          <ChatMarkdownHyperlink href={href}>View file</ChatMarkdownHyperlink>
        </FileManagerContext.Provider>
      </ProjectContext.Provider>
    </MemoryRouter>,
  );
}

describe('chatFileHref', () => {
  it('should classify rooted, relative, and file URLs but leave web and app links alone', () => {
    expect(chatFileHref('src/model.ts')).toBe('src/model.ts');
    expect(chatFileHref('/Users/tester/image.png')).toBe('/Users/tester/image.png');
    expect(chatFileHref('file:///Users/tester/image%20one.png')).toBe('/Users/tester/image one.png');
    expect(chatFileHref('https://example.com/image.png')).toBeUndefined();
    expect(chatFileHref('#image.png')).toBeUndefined();
    expect(chatFileHref('/legal/privacy')).toBeUndefined();
    expect(chatFileHref('/robots.txt')).toBeUndefined();
    expect(chatFileHref('notes.txt')).toBe('notes.txt');
    expect(chatFileHref('/broken%ZZ.png')).toBeUndefined();
  });
});

describe('ChatMarkdownHyperlink', () => {
  it('should open and reveal a browser project file without changing the route', async () => {
    mocks.getEntry.mockResolvedValue({ type: 'file' });
    renderLink('src/model.ts');
    await userEvent.click(screen.getByRole('button', { name: 'View file' }));
    expect(mocks.send).toHaveBeenCalledWith({ type: 'openFile', path: 'src/model.ts', source: 'user' });
    expect(mocks.send).toHaveBeenCalledWith({ type: 'revealFileInTree', path: 'src/model.ts' });
    expect(mocks.writeFile).not.toHaveBeenCalled();
  });

  it('should import a desktop generated image into Files, then open it', async () => {
    mocks.getEntry.mockResolvedValue(undefined);
    mocks.read.mockResolvedValue({ path: 'run-1/top.png', bytes: new Uint8Array([1, 2]) });
    mocks.bridge = { generatedImages: { read: mocks.read } };
    renderLink('/Users/tester/.codex/generated_images/run-1/top.png');
    await userEvent.click(screen.getByRole('button', { name: 'View file' }));
    await vi.waitFor(() => {
      expect(mocks.writeFile).toHaveBeenCalledWith('.tau/generated-images/run-1/top.png', new Uint8Array([1, 2]), {
        source: 'user',
      });
    });
    expect(mocks.send).toHaveBeenCalledWith({
      type: 'openFile',
      path: '.tau/generated-images/run-1/top.png',
      source: 'user',
      readOnly: true,
    });
    expect(mocks.send).toHaveBeenCalledWith({
      type: 'revealFileInTree',
      path: '.tau/generated-images/run-1/top.png',
    });
  });

  it('should resolve an absolute path inside a desktop project without importing it', async () => {
    mocks.getEntry.mockResolvedValue({ type: 'file' });
    mocks.bridge = { generatedImages: { read: mocks.read } };
    renderLink('/Users/tester/Tau/home/project-1/main.cs');
    await userEvent.click(screen.getByRole('button', { name: 'View file' }));
    expect(mocks.send).toHaveBeenCalledWith({ type: 'openFile', path: 'main.cs', source: 'user' });
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it('should keep unavailable browser host paths out of the app router', async () => {
    renderLink('/Users/tester/.codex/generated_images/run-1/top.png');
    await userEvent.click(screen.getByRole('button', { name: 'View file' }));
    await vi.waitFor(() => {
      expect(mocks.error).toHaveBeenCalledWith('This file is unavailable in the current project.');
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('should preserve ordinary HTTPS links', () => {
    renderLink('https://example.com/render.png');
    expect(screen.getByRole('link', { name: 'View file' })).toHaveAttribute('href', 'https://example.com/render.png');
  });

  it('should preserve application routes', () => {
    renderLink('/legal/privacy');
    expect(screen.getByRole('link', { name: 'View file' })).toHaveAttribute('href', '/legal/privacy');
  });
});
