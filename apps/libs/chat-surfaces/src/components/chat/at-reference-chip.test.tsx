import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as renderBare, screen, waitFor } from '@testing-library/react';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { FileEntry } from '@taucad/types';
import type { Chat } from '@taucad/chat';
import { AtReferenceChip } from '#components/chat/at-reference-chip.js';
import { AtReferenceProvider } from '@taucad/chat-ui/components/at-reference-context';
import type { FileTreeService } from '@taucad/fs-client/file-tree-service';

/** The app mounts one TooltipProvider at its root; file chips carry a path tooltip. */
const render = (ui: React.ReactElement) => renderBare(ui, { wrapper: TooltipProvider });

type FileFileEntry = Extract<FileEntry, { type: 'file' }>;
type DirectoryFileEntry = Extract<FileEntry, { type: 'dir' }>;

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children, path }: { children: React.ReactNode; path: string }) => (
    <a data-testid='file-link' data-path={path}>
      {children}
    </a>
  ),
}));

function createEntry(path: string, partial: Partial<FileEntry> = {}): FileEntry {
  const name = partial.name ?? path.split('/').pop()!;
  const size = partial.size ?? 0;
  const isLoaded = partial.isLoaded ?? true;
  const mtimeMs = partial.mtimeMs ?? 0;

  if (partial.type === 'dir') {
    const directoryPartial = partial as Partial<DirectoryFileEntry>;
    return {
      path,
      name,
      type: 'dir',
      size,
      isLoaded,
      mtimeMs,
      isDirectoryResolved: directoryPartial.isDirectoryResolved,
    };
  }

  const filePartial = partial as Partial<FileFileEntry>;
  if (filePartial.contentKind === 'binary') {
    return {
      path,
      name,
      type: 'file',
      size,
      isLoaded,
      mtimeMs,
      contentKind: 'binary',
    };
  }

  return {
    path,
    name,
    type: 'file',
    size,
    isLoaded,
    mtimeMs,
    contentKind: 'text',
    lineCount: filePartial.lineCount ?? 1,
  };
}

function createMockTreeService(entries: FileEntry[] = []): FileTreeService {
  const tree = new Map<string, FileEntry>(entries.map((entry) => [entry.path, entry]));
  return {
    getTreeSnapshot: () => tree,
    getEntry: vi.fn(async (path: string) => tree.get(path)),
  } as unknown as FileTreeService;
}

function createChats(items: Array<{ id: string; name: string }>): Chat[] {
  return items.map((c) => ({
    id: chatNameSchema.parse(c.id),
    name: c.name,
    resourceId: storedProjectIdSchema.parse('r1'),
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  }));
}

function renderChip(path: string, treeService?: FileTreeService, chats: Chat[] = []) {
  return render(
    <AtReferenceProvider treeService={treeService} chats={chats}>
      <AtReferenceChip data-at-reference={path} />
    </AtReferenceProvider>,
  );
}

describe('AtReferenceChip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should render file chip with FileLink for existing file', () => {
    const treeService = createMockTreeService([createEntry('src/app.ts', { name: 'app.ts', type: 'file' })]);

    renderChip('src/app.ts', treeService);

    expect(screen.getByText('app.ts')).toBeInTheDocument();
    expect(screen.getByTestId('file-link')).toHaveAttribute('data-path', 'src/app.ts');
  });

  it('should render folder chip with FileLink for existing folder', () => {
    const treeService = createMockTreeService([createEntry('src/components', { name: 'components', type: 'dir' })]);

    renderChip('src/components', treeService);

    expect(screen.getByText('components')).toBeInTheDocument();
    expect(screen.getByTestId('file-link')).toBeInTheDocument();
  });

  it('should render chat chip for valid transcript path', () => {
    const chats = createChats([{ id: 'chat-123', name: 'Design Discussion' }]);

    renderChip('.tau/chats/chat-123/events.jsonl', createMockTreeService(), chats);

    expect(screen.getByText('Design Discussion')).toBeInTheDocument();
  });

  it('should render plain text for unknown transcript path', () => {
    renderChip('.tau/chats/missing-chat/events.jsonl', createMockTreeService());

    expect(screen.getByText('@.tau/chats/missing-chat/events.jsonl')).toBeInTheDocument();
    expect(screen.queryByTestId('file-link')).not.toBeInTheDocument();
  });

  it('should render plain text for unknown file path', () => {
    renderChip('does/not/exist.ts', createMockTreeService());

    expect(screen.getByText('@does/not/exist.ts')).toBeInTheDocument();
    expect(screen.queryByTestId('file-link')).not.toBeInTheDocument();
  });

  it('should not pass onRemove to ContextChip (read-only)', () => {
    const treeService = createMockTreeService([createEntry('src/app.ts', { name: 'app.ts', type: 'file' })]);

    renderChip('src/app.ts', treeService);

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });

  it('should render fallback mark when no data-at-reference attribute', () => {
    const { container } = render(
      <AtReferenceProvider treeService={createMockTreeService()} chats={[]}>
        <AtReferenceChip>highlighted text</AtReferenceChip>
      </AtReferenceProvider>,
    );

    expect(container.querySelector('mark')).toBeInTheDocument();
    expect(screen.getByText('highlighted text')).toBeInTheDocument();
  });

  it('should render a skill chip for a token the chat knows', () => {
    render(
      <AtReferenceProvider treeService={createMockTreeService()} chats={[]} knownTokens={new Set(['$imagegen'])}>
        <AtReferenceChip data-invocation='$imagegen' />
      </AtReferenceProvider>,
    );

    /* A chip carries its type icon beside the label; plain text has none. */
    expect(screen.getByText('$imagegen').parentElement?.querySelector('svg')).toBeInTheDocument();
    expect(screen.queryByTestId('file-link')).not.toBeInTheDocument();
  });

  it('should render an unknown token as plain text', () => {
    const { container } = render(
      <AtReferenceProvider treeService={createMockTreeService()} chats={[]} knownTokens={new Set(['/create-policy'])}>
        <AtReferenceChip data-invocation='$5' />
      </AtReferenceProvider>,
    );

    expect(container.querySelector('svg')).not.toBeInTheDocument();
    expect(container).toHaveTextContent('$5');
  });

  it('should render fallback mark when neither data attribute is present', () => {
    const { container } = render(
      <AtReferenceProvider treeService={createMockTreeService()} chats={[]}>
        <AtReferenceChip>some text</AtReferenceChip>
      </AtReferenceProvider>,
    );

    expect(container.querySelector('mark')).toBeInTheDocument();
    expect(screen.getByText('some text')).toBeInTheDocument();
  });

  it('should resolve file asynchronously via getEntry when not in lazy tree snapshot', async () => {
    const entry = createEntry('deep/file.ts', { name: 'file.ts' });
    const treeService = createMockTreeService();
    vi.mocked(treeService.getEntry).mockResolvedValue(entry);

    renderChip('deep/file.ts', treeService);

    expect(screen.getByText('@deep/file.ts')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('file.ts')).toBeInTheDocument();
    });
    expect(screen.getByTestId('file-link')).toHaveAttribute('data-path', 'deep/file.ts');
  });
});
