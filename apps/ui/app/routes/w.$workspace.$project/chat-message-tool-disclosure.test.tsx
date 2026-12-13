// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { ChatMessageToolWebSearch } from '#routes/w.$workspace.$project/chat-message-tool-web-search.js';
import { ChatMessageToolWebBrowser } from '#routes/w.$workspace.$project/chat-message-tool-web-browser.js';
import { ChatMessageToolListDirectory } from '#routes/w.$workspace.$project/chat-message-tool-list-directory.js';
import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';
import { ChatMessageToolGlobSearch } from '#routes/w.$workspace.$project/chat-message-tool-glob-search.js';
import { ChatMessageToolGetKernelResult } from '#routes/w.$workspace.$project/chat-message-tool-get-kernel-result.js';
import { ChatMessageToolScreenshot } from '#routes/w.$workspace.$project/chat-message-tool-screenshot.js';
import { ChatMessageToolTestModel } from '#routes/w.$workspace.$project/chat-message-tool-test-model.js';
import { ChatMessageToolExportGeometry } from '#routes/w.$workspace.$project/chat-message-tool-export-geometry.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#hooks/use-cookie.js', () => ({ useCookie: () => [false, vi.fn(), vi.fn()] }));
vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: { status: string }) => unknown) => selector({ status: 'idle' }),
}));
vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { children: ReactNode }) => <a href='#file'>{children}</a>,
}));
vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink: ({ children }: { children: ReactNode }) => <a href='#viewer'>{children}</a>,
}));
vi.mock('#components/files/directory-link.js', () => ({
  DirectoryLink: ({ children }: { children: ReactNode }) => <a href='#directory'>{children}</a>,
}));
vi.mock('@taucad/editor-ui/components/markdown/markdown-viewer', () => ({
  MarkdownViewer: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

const loading = { toolCallId: 'loading', state: 'input-streaming' } as const;
const input = { targetFile: 'main.scad' };

describe('tool disclosure content parity', () => {
  it.each([
    ['web search', <ChatMessageToolWebSearch key='web search' part={admittedForTest(admittedForTest(loading))} />],
    ['web browser', <ChatMessageToolWebBrowser key='web browser' part={admittedForTest(admittedForTest(loading))} />],
    ['directory', <ChatMessageToolListDirectory key='directory' part={admittedForTest(admittedForTest(loading))} />],
    ['grep', <ChatMessageToolGrep key='grep' part={admittedForTest(admittedForTest(loading))} />],
    ['glob', <ChatMessageToolGlobSearch key='glob' part={admittedForTest(admittedForTest(loading))} />],
    ['kernel', <ChatMessageToolGetKernelResult key='kernel' part={admittedForTest(admittedForTest(loading))} />],
    ['screenshot', <ChatMessageToolScreenshot key='screenshot' part={admittedForTest(admittedForTest(loading))} />],
    ['test', <ChatMessageToolTestModel key='test' part={admittedForTest(admittedForTest(loading))} />],
    ['export', <ChatMessageToolExportGeometry key='export' part={admittedForTest(admittedForTest(loading))} />],
  ])('does not expose an empty loading disclosure for %s', (_name, row) => {
    render(row);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['ready', 'Rendered'],
    ['error', 'Couldn’t render'],
  ] as const)('shows truthful %s kernel status without empty diagnostics', (status, verb) => {
    render(
      <ChatMessageToolGetKernelResult
        part={admittedForTest(
          admittedForTest({ toolCallId: 'kernel', state: 'output-available', input, output: { status } }),
        )}
      />,
    );
    expect(screen.getByText(verb)).toBeInTheDocument();
    expect(screen.queryByText(/0 warnings/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('does not expose a disclosure for zero test results', () => {
    render(
      <ChatMessageToolTestModel
        part={admittedForTest({
          toolCallId: 'test',
          state: 'output-available',
          input: {},
          output: { passes: [], failures: [], passed: 0, total: 0 },
        })}
      />,
    );
    expect(screen.getByText('No tests ran')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps the reported image count without a toggle when image data is unavailable', () => {
    render(
      <ChatMessageToolScreenshot
        part={admittedForTest({
          toolCallId: 'image',
          state: 'output-available',
          input: { ...input, angles: ['isometric'] },
          output: { images: [{ view: 'front', dataUrl: 'offloaded:image' }] },
        })}
      />,
    );
    expect(screen.getByText('Captured').parentElement).toHaveTextContent('front view');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps a real image disclosure keyboard-operable', async () => {
    render(
      <ChatMessageToolScreenshot
        part={admittedForTest({
          toolCallId: 'image',
          state: 'output-available',
          input: { ...input, angles: ['isometric'] },
          output: { images: [{ view: 'front', dataUrl: 'data:image/png;base64,AA==' }] },
        })}
      />,
    );
    const toggle = screen.getByRole('button', { name: /Captured front view/u });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('img', { name: 'front view' })).toBeInTheDocument();
  });
});
