// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolListDirectory } from '#routes/w.$workspace.$project/chat-message-tool-list-directory.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('@taucad/chat-ui/components/chat-tool-card', () => ({
  ChatToolCard({
    children,
    status,
    isCollapsible,
    variant,
  }: {
    readonly children: React.ReactNode;
    readonly status?: string;
    readonly isCollapsible?: boolean;
    readonly variant?: string;
  }): React.JSX.Element {
    return (
      <div
        data-testid='chat-tool-card'
        data-status={status ?? ''}
        data-variant={variant ?? ''}
        data-collapsible={isCollapsible === false ? 'false' : 'true'}
      >
        {children}
      </div>
    );
  },
  ChatToolCardHeader({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card-header'>{children}</div>;
  },
  ChatToolCardIcon(): React.JSX.Element {
    return <span data-testid='chat-tool-card-icon' />;
  },
  ChatToolCardTitle({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card-title'>{children}</div>;
  },
  ChatToolCardContent({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card-content'>{children}</div>;
  },
  ChatToolCardBody({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
    return <div data-testid='chat-tool-card-body'>{children}</div>;
  },
  ChatToolCardListItem({
    children,
    icon: Icon,
    iconNode,
  }: {
    readonly children: React.ReactNode;
    readonly icon?: React.ComponentType<{ className?: string }>;
    readonly iconNode?: React.ReactNode;
  }): React.JSX.Element {
    const renderedIcon = iconNode ?? (Icon ? <Icon /> : undefined);
    const iconKind = iconNode ? 'node' : Icon ? 'component' : 'none';

    return (
      <div data-testid='chat-tool-card-list-item' data-icon-kind={iconKind}>
        {renderedIcon}
        <span>{children}</span>
      </div>
    );
  },
}));

vi.mock('@taucad/chat-ui/components/chat-tool-label', () => ({
  ChatToolLabel({
    verb,
    children,
  }: {
    readonly verb: React.ReactNode;
    readonly children?: React.ReactNode;
  }): React.JSX.Element {
    return (
      <span data-testid='chat-tool-label'>
        <span data-testid='chat-tool-verb'>{verb}</span>
        {children ? <> {children}</> : undefined}
      </span>
    );
  },
}));

vi.mock('#components/chat/chat-tool-error.js', () => ({
  ChatToolError({
    errorText,
    action,
    reasons,
  }: {
    readonly errorText: string;
    readonly action?: string;
    readonly reasons?: Readonly<Record<string, string>>;
  }): React.JSX.Element {
    return (
      <div data-testid='chat-tool-error' data-action={action} data-reasons={JSON.stringify(reasons ?? {})}>
        {errorText}
      </div>
    );
  },
}));

vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({
  FileExtensionIcon({ filename }: { readonly filename: string }): React.JSX.Element {
    return <span data-testid='file-extension-icon' data-filename={filename} />;
  },
}));

const editorSendMock = vi.fn();

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink({ children, path }: { readonly children: React.ReactNode; readonly path: string }): React.JSX.Element {
    return (
      <span
        data-testid='file-link'
        data-path={path}
        onClick={() => {
          editorSendMock({ type: 'openFile', path, source: 'user', lineNumber: 1, column: 1 });
        }}
      >
        {children}
      </span>
    );
  },
}));

vi.mock('#components/files/directory-link.js', () => ({
  DirectoryLink({ children, path }: { readonly children: React.ReactNode; readonly path: string }): React.JSX.Element {
    return (
      <span
        data-testid='directory-link'
        data-path={path}
        onClick={() => {
          editorSendMock({ type: 'revealFileInTree', path, expandTarget: true });
        }}
      >
        {children}
      </span>
    );
  },
}));

type ListDirectoryInvocation = ToolInvocation<typeof toolName.listDirectory>;
type ListDirectoryOutputAvailable = Extract<ListDirectoryInvocation, { state: 'output-available' }>;
type ListDirectoryEntry = ListDirectoryOutputAvailable['output']['entries'][number];

const textEntry = (name: string, size: number, lineCount: number): ListDirectoryEntry => ({
  name,
  type: 'file',
  size,
  contentKind: 'text',
  lineCount,
});

const binaryEntry = (name: string, size: number): ListDirectoryEntry => ({
  name,
  type: 'file',
  size,
  contentKind: 'binary',
});

const buildOutputPart = (overrides: {
  readonly path: string;
  readonly entries: readonly ListDirectoryEntry[];
}): ListDirectoryOutputAvailable => ({
  toolCallId: 'tc_1',
  state: 'output-available',
  input: { path: overrides.path },
  output: {
    path: overrides.path,
    entries: [...overrides.entries],
  },
});

afterEach(() => {
  cleanup();
  editorSendMock.mockReset();
});

/** The row's headline, as one sentence. */
const headlineText = (): string | undefined => document.querySelector('[data-slot="tool-headline"]')?.textContent;

describe('ChatMessageToolListDirectory — mixed listing dual-rendering contract', () => {
  it('renders Folder rows wrapped in DirectoryLink and extension-iconed file rows wrapped in FileLink in the same pass', () => {
    const part = buildOutputPart({
      path: '',
      entries: [
        { name: '.tau', type: 'dir', size: 1 },
        textEntry('main.ts', 1024, 100),
        binaryEntry('preview.glb', 1_363_149),
      ],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    const directoryLinks = screen.getAllByTestId('directory-link');
    expect(directoryLinks.map((node) => node.dataset['path'])).toEqual(['.tau']);

    const fileLinks = screen.getAllByTestId('file-link');
    expect(fileLinks.map((node) => node.dataset['path'])).toEqual(['main.ts', 'preview.glb']);

    const fileExtensionIcons = screen.getAllByTestId('file-extension-icon');
    expect(fileExtensionIcons.map((node) => node.dataset['filename'])).toEqual(['main.ts', 'preview.glb']);
    expect(screen.getByText(/100 lines, 1KB/)).toBeInTheDocument();
    expect(screen.getByText(/binary, 1.3MB/)).toBeInTheDocument();

    const items = screen.getAllByTestId('chat-tool-card-list-item');
    expect(items[0]?.dataset['iconKind']).toBe('component');
    expect(items[1]?.dataset['iconKind']).toBe('node');
    expect(items[2]?.dataset['iconKind']).toBe('node');
  });

  it('fires openFile when a file row is clicked (no expandTarget)', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();

    const part = buildOutputPart({
      path: 'src/utils',
      entries: [textEntry('helpers.ts', 100, 3)],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    await user.click(screen.getByTestId('file-link'));

    expect(editorSendMock).toHaveBeenCalledTimes(1);
    expect(editorSendMock).toHaveBeenCalledWith({
      type: 'openFile',
      path: 'src/utils/helpers.ts',
      source: 'user',
      lineNumber: 1,
      column: 1,
    });
  });

  it('fires revealFileInTree with expandTarget:true when a directory row is clicked', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();

    const part = buildOutputPart({
      path: 'src',
      entries: [{ name: 'utils', type: 'dir', size: 3 }],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    const directoryRowLink = screen
      .getAllByTestId('directory-link')
      .find((node) => node.dataset['path'] === 'src/utils');
    expect(directoryRowLink).toBeDefined();
    if (!directoryRowLink) {
      return;
    }

    await user.click(directoryRowLink);

    expect(editorSendMock).toHaveBeenCalledWith({
      type: 'revealFileInTree',
      path: 'src/utils',
      expandTarget: true,
    });
  });

  it('names the count and the listed folder, a nested folder as a link', () => {
    const part = buildOutputPart({
      path: 'src/utils',
      entries: [textEntry('a.ts', 1, 1)],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    expect(headlineText()).toBe('Listed 1 item in src/utils');
    const target = document.querySelector<HTMLElement>('[data-slot="tool-headline-target"]');
    expect(target).not.toBeNull();
    const headerLink = within(target ?? document.body).getByTestId('directory-link');
    expect(headerLink.dataset['path']).toBe('src/utils');
  });

  it('names a root listing the project root, in plain text', () => {
    const part = buildOutputPart({
      path: '',
      entries: [textEntry('a.ts', 1, 1), textEntry('b.ts', 1, 1)],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    const target = document.querySelector<HTMLElement>('[data-slot="tool-headline-target"]');
    expect(within(target ?? document.body).queryByTestId('directory-link')).toBeNull();
    expect(headlineText()).toBe('Listed 2 items in the project root');
  });

  it('reads an empty folder as Listed, the folder and empty, on one line', () => {
    const part = buildOutputPart({ path: 'enclosure', entries: [] });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(part))} />);

    expect(screen.getByTestId('chat-tool-card').dataset['collapsible']).toBe('false');
    expect(headlineText()).toBe('Listed enclosure · empty');
    expect(document.querySelector('[data-slot="tool-headline-outcome"]')?.textContent).toBe(' · empty');
    expect(screen.queryByTestId('chat-tool-card-body')).toBeNull();
  });

  it('reads an empty project root the same way', () => {
    render(
      <ChatMessageToolListDirectory
        part={admittedForTest(admittedForTest(buildOutputPart({ path: '', entries: [] })))}
      />,
    );

    expect(headlineText()).toBe('Listed the project root · empty');
  });

  it('shows the first 8 of 80 entries and opens the rest with a real control', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 80 }, (_, index) =>
      textEntry(`part-${String(index).padStart(3, '0')}.scad`, 10, 1),
    );
    render(
      <ChatMessageToolListDirectory
        part={admittedForTest(admittedForTest(buildOutputPart({ path: 'lib/parts', entries })))}
      />,
    );

    const body = screen.getByTestId('chat-tool-card-body');
    expect(within(body).getAllByTestId('chat-tool-card-list-item')).toHaveLength(8);
    const more = within(body).getByRole('button', { name: 'Show 72 more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(within(body).getAllByTestId('chat-tool-card-list-item')).toHaveLength(80);
    expect(more).toHaveAccessibleName('Show less');
    expect(body.textContent).not.toContain('more items');
  });

  it('counts the entries past the draw cap as not shown, never as a control', () => {
    const entries = Array.from({ length: 1440 }, (_, index) =>
      textEntry(`part-${String(index).padStart(4, '0')}.scad`, 10, 1),
    );
    render(
      <ChatMessageToolListDirectory
        part={admittedForTest(admittedForTest(buildOutputPart({ path: 'lib/parts', entries })))}
      />,
    );

    expect(headlineText()).toBe('Listed 1,440 items in lib/parts');
    expect(screen.getByRole('button', { name: 'Show 192 more' })).toBeVisible();
    expect(screen.getByText('1,240 more not shown')).toBeVisible();
  });

  it('names the folder it could not list, and reads a missing one as a missing folder', () => {
    render(
      <ChatMessageToolListDirectory
        part={admittedForTest({
          toolCallId: 'list-1',
          state: 'output-error',
          input: { path: 'exports/' },
          errorText: JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'Not found' }),
        })}
      />,
    );

    const error = screen.getByTestId('chat-tool-error');
    expect(error.dataset['action']).toBe('list exports');
    expect(JSON.parse(error.dataset['reasons'] ?? '{}')).toStrictEqual(
      Object.fromEntries([['FILE_NOT_FOUND', 'folder not found']]),
    );
  });

  it('shows only the verb until the call is complete', () => {
    render(
      <ChatMessageToolListDirectory
        part={admittedForTest({ toolCallId: 'list-1', state: 'input-streaming', input: { path: 'li' } })}
      />,
    );

    expect(screen.getByTestId('chat-tool-verb').textContent).toBe('Listing a folder…');
    expect(screen.queryByText(/li…/u)).toBeNull();
  });

  it('joins root paths as basenames and nested paths with slash', () => {
    const rootPart = buildOutputPart({
      path: '',
      entries: [{ name: 'foo', type: 'dir', size: 0 }, textEntry('bar.ts', 0, 1)],
    });

    const { unmount } = render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(rootPart))} />);

    expect(screen.getByTestId('directory-link').dataset['path']).toBe('foo');
    expect(screen.getByTestId('file-link').dataset['path']).toBe('bar.ts');

    unmount();

    const nestedPart = buildOutputPart({
      path: 'a/b',
      entries: [{ name: 'c', type: 'dir', size: 0 }, textEntry('d.ts', 0, 1)],
    });

    render(<ChatMessageToolListDirectory part={admittedForTest(admittedForTest(nestedPart))} />);

    const directoryLinks = screen.getAllByTestId('directory-link');
    const fileLinks = screen.getAllByTestId('file-link');
    expect(directoryLinks.map((node) => node.dataset['path'])).toEqual(['a/b', 'a/b/c']);
    expect(fileLinks.map((node) => node.dataset['path'])).toEqual(['a/b/d.ts']);
  });
});
