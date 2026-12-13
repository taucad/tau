// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as fileOperation from '#components/chat/chat-tool-file-operation.js';
import { CollapsibleFileOperation } from '#components/chat/chat-tool-file-operation.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';

type ViewportRef = {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- mirrors React `RefObject` shape produced by `useRef<HTMLDivElement>(null)`
  current: HTMLElement | null | undefined;
};

// ── Resize observer harness ───────────────────────────────────────────────
//
// `FourLineViewport` measures its own `scrollHeight` against `clientHeight`
// inside a `useResizeObserver` callback. jsdom does not lay out content, so we
// replace the hook with a controllable harness that:
//   1. captures the latest `onResize` callback and the observed ref
//   2. lets each test stub `scrollHeight` / `clientHeight` on the viewport
//   3. lets each test fire `onResize` to drive the overflow state
//
// The overall shape mirrors the pattern in
// `chat-message-reasoning.test.tsx` for the chat-history scroller.

type ResizeObserverHarness = {
  onResize: (() => void) | undefined;
  ref: ViewportRef | undefined;
};

const resizeHarness: ResizeObserverHarness = {
  onResize: undefined,
  ref: undefined,
};

vi.mock('#hooks/use-resize-observer.js', () => ({
  useResizeObserver(options: { readonly ref: ViewportRef; readonly onResize?: () => void }) {
    resizeHarness.ref = options.ref;
    resizeHarness.onResize = options.onResize;
    return { width: undefined, height: undefined };
  },
}));

// Stub the code viewers so these tests stay on the tool card, not on highlighting.
vi.mock('@taucad/editor-ui/components/code/code-viewer', () => ({
  CodeViewer({
    text,
    language,
    className,
  }: {
    readonly text: string;
    readonly language: string;
    readonly className?: string;
  }): React.JSX.Element {
    return (
      <div
        data-testid='code-viewer'
        data-language={language}
        className={typeof className === 'string' ? className : ''}
      >
        {text}
      </div>
    );
  },
}));

vi.mock('@taucad/editor-ui/components/code/diff-viewer', () => ({
  DiffViewer({
    originalContent,
    modifiedContent,
    language,
  }: {
    readonly originalContent: string;
    readonly modifiedContent: string;
    readonly language: string;
  }): React.JSX.Element {
    return (
      <div
        data-testid='diff-viewer'
        data-language={language}
        data-original={originalContent}
        data-modified={modifiedContent}
      />
    );
  },
  // Stand-in: every line of both sides, enough for the "Show all N lines" control.
  getDiffLineCount(originalContent: string, modifiedContent: string): number {
    return originalContent.split('\n').length + modifiedContent.split('\n').length;
  },
  // Real implementation: returns first changed line in the modified content.
  // Inlined so tests do not depend on the diff package and so we keep the
  // file-line-1 exception observable through `FileLink`.
  getFirstChangedLine(originalContent: string, modifiedContent: string): number {
    if (originalContent === modifiedContent) {
      return 1;
    }

    const originalLines = originalContent.split('\n');
    const modifiedLines = modifiedContent.split('\n');
    const limit = Math.min(originalLines.length, modifiedLines.length);

    for (let index = 0; index < limit; index += 1) {
      if (originalLines[index] !== modifiedLines[index]) {
        return index + 1;
      }
    }

    return limit + 1;
  },
}));

vi.mock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink({
    children,
    path,
    lineNumber,
  }: {
    readonly children: React.ReactNode;
    readonly path: string;
    readonly lineNumber?: number;
    readonly asChild?: boolean;
    readonly className?: string;
  }): React.JSX.Element {
    return (
      <a
        data-testid='file-link'
        data-path={path}
        data-line-number={lineNumber === undefined ? '' : String(lineNumber)}
        href={`#${path}`}
      >
        {children}
      </a>
    );
  },
}));

vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({
  FileExtensionIcon(): React.JSX.Element {
    return <span data-testid='file-extension-icon' />;
  },
}));

const projectSend = vi.hoisted(() => vi.fn());

// The Open actions read the project from the shared context; its default stands in for a project provider.
vi.mock('@taucad/ui-core/contexts/project-context', async () => {
  const { createContext } = await import('react');
  return {
    ProjectContext: createContext({
      projectId: 'project-1',
      projectRef: { send: projectSend },
      editorRef: { send: vi.fn() },
    }),
  };
});

type ViewportMetrics = {
  scrollHeight: number;
  clientHeight: number;
  scrollWidth?: number;
  clientWidth?: number;
  scrollLeft?: number;
};

const stubViewportMetrics = (element: HTMLElement, viewport: ViewportMetrics): void => {
  const metrics = { scrollWidth: 300, clientWidth: 300, scrollLeft: 0, ...viewport };
  for (const [name, value] of Object.entries(metrics)) {
    Object.defineProperty(element, name, { configurable: true, get: () => value });
  }
};

const triggerResize = (): void => {
  if (!resizeHarness.onResize) {
    throw new Error('useResizeObserver onResize callback not registered');
  }

  act(() => {
    resizeHarness.onResize?.();
  });
};

const getViewportElement = (): HTMLElement => {
  const node = resizeHarness.ref?.current;
  if (!(node instanceof HTMLElement)) {
    throw new Error('FourLineViewport ref not attached');
  }

  return node;
};

const diffElement = (overrides?: {
  originalContent?: string;
  modifiedContent?: string;
  targetFile?: string;
}): React.JSX.Element => {
  const originalContent = overrides?.originalContent ?? 'a\nb\nc';
  const modifiedContent = overrides?.modifiedContent ?? 'a\nx\ny\nz\nc';
  const targetFile = overrides?.targetFile ?? 'main.scad';

  return (
    <TooltipProvider>
      <CollapsibleFileOperation
        operation='edit'
        enableFileLink
        targetFile={targetFile}
        toolStatus='output-available'
        content={modifiedContent}
        diffStats={{
          linesAdded: 3,
          linesRemoved: 1,
          originalContent,
          modifiedContent,
        }}
      />
    </TooltipProvider>
  );
};

/**
 * Mutation rows are collapsed until the reader opens them, so every preview
 * assertion has to open the row first.
 */
const openRow = (name: RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

const renderDiff = (overrides?: { originalContent?: string; modifiedContent?: string; targetFile?: string }) => {
  const result = render(diffElement(overrides));
  openRow(/^Edited/);
  return result;
};

beforeEach(() => {
  resizeHarness.onResize = undefined;
  resizeHarness.ref = undefined;
  projectSend.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('FourLineViewport (via CollapsibleFileOperation)', () => {
  describe('collapsed (default) state', () => {
    it('should show four lines that scroll sideways but never down', () => {
      renderDiff();

      const viewport = getViewportElement();

      expect(viewport.className).toContain('max-h-[5rem]');
      expect(viewport.className).toContain('overflow-x-auto');
      expect(viewport.className).toContain('overflow-y-hidden');
      expect(viewport.className).not.toMatch(/\boverflow-auto\b/u);
    });

    it('should NOT fade the bottom edge while content fits within the 4-line window', () => {
      renderDiff();

      stubViewportMetrics(getViewportElement(), { scrollHeight: 60, clientHeight: 80 });
      triggerResize();

      expect(getViewportElement().parentElement?.className).not.toContain('scroll-shadow-bottom');
    });

    it('should fade the bottom edge, outside the sideways window, when content overflows the 4-line window', () => {
      renderDiff();

      stubViewportMetrics(getViewportElement(), { scrollHeight: 200, clientHeight: 80 });
      triggerResize();

      expect(getViewportElement().parentElement?.className).toContain('scroll-shadow-bottom');
      expect(getViewportElement().className).not.toContain('scroll-shadow-bottom');
    });

    it('should NOT render the control when the content fits in 4 lines', () => {
      renderDiff();

      stubViewportMetrics(getViewportElement(), { scrollHeight: 60, clientHeight: 80 });
      triggerResize();

      expect(screen.queryByRole('button', { name: /^Show all/u })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show less' })).toBeNull();
    });
  });

  describe('sideways scrolling (F1)', () => {
    it('should make a window with long lines a named, focusable group with a right-edge fade', () => {
      renderDiff();

      const viewport = getViewportElement();
      expect(viewport).not.toHaveAttribute('tabindex');
      stubViewportMetrics(viewport, { scrollHeight: 60, clientHeight: 80, scrollWidth: 900, clientWidth: 300 });
      triggerResize();

      const region = screen.getByRole('group', { name: 'Changes to main.scad' });
      expect(region).toBe(getViewportElement());
      expect(region).toHaveAttribute('tabindex', '0');
      expect(region.className).toContain('scroll-shadow-right');
    });

    it('should drop the right-edge fade once scrolled to the line ends', () => {
      renderDiff();

      const viewport = getViewportElement();
      stubViewportMetrics(viewport, {
        scrollHeight: 60,
        clientHeight: 80,
        scrollWidth: 900,
        clientWidth: 300,
        scrollLeft: 600,
      });
      fireEvent.scroll(viewport);

      expect(getViewportElement().className).not.toContain('scroll-shadow-right');
      expect(getViewportElement()).toHaveAttribute('tabindex', '0');
    });

    it('should name a file preview by its contents', () => {
      render(
        <TooltipProvider>
          <CollapsibleFileOperation
            operation='create'
            targetFile='enclosure/lid.scad'
            toolStatus='output-available'
            content='cube(1);'
          />
        </TooltipProvider>,
      );
      openRow(/^Created/u);
      stubViewportMetrics(getViewportElement(), {
        scrollHeight: 20,
        clientHeight: 80,
        scrollWidth: 900,
        clientWidth: 300,
      });
      triggerResize();

      expect(screen.getByRole('group', { name: 'Contents of lid.scad' })).toBeVisible();
    });
  });

  describe('Show all lines control (F4)', () => {
    it('should sit below the code as an always-visible text button that says how many lines there are', () => {
      renderDiff();

      const viewport = getViewportElement();
      stubViewportMetrics(viewport, { scrollHeight: 200, clientHeight: 80 });
      triggerResize();

      // The stand-in counts 3 + 5 lines.
      const control = screen.getByRole('button', { name: 'Show all 8 lines' });
      expect(control).toHaveAttribute('aria-expanded', 'false');
      expect(control).toHaveAttribute('aria-controls', viewport.id);
      expect(control.className).toContain('touch-target');
      expect(control.className).toContain('min-h-6');
      // Never drawn over the code, and never hidden until hover.
      expect(viewport).not.toContainElement(control);
      expect(control.className).not.toMatch(/\babsolute\b/u);
      expect(control.className).not.toMatch(/\bopacity-0\b/u);
    });

    it('should open a bounded window that scrolls, then read Show less in the same place', async () => {
      const user = userEvent.setup();
      renderDiff();

      stubViewportMetrics(getViewportElement(), { scrollHeight: 200, clientHeight: 80 });
      triggerResize();

      const control = screen.getByRole('button', { name: 'Show all 8 lines' });
      await user.click(control);

      const expandedViewport = getViewportElement();
      expect(expandedViewport.className).toContain('overflow-auto');
      // A long diff scrolls inside a bounded viewport instead of growing the transcript.
      expect(expandedViewport.className).toContain('max-h-80');
      expect(expandedViewport.className).not.toContain('max-h-[5rem]');
      expect(expandedViewport.parentElement?.className).not.toContain('scroll-shadow-bottom');
      expect(control).toHaveAccessibleName('Show less');
      expect(control).toHaveAttribute('aria-expanded', 'true');
      expect(control).toHaveFocus();
    });

    it('should restore the 4-line window when Show less is pressed', async () => {
      const user = userEvent.setup();
      renderDiff();

      stubViewportMetrics(getViewportElement(), { scrollHeight: 200, clientHeight: 80 });
      triggerResize();

      await user.click(screen.getByRole('button', { name: 'Show all 8 lines' }));
      stubViewportMetrics(getViewportElement(), { scrollHeight: 200, clientHeight: 80 });
      await user.click(screen.getByRole('button', { name: 'Show less' }));
      triggerResize();

      const collapsedViewport = getViewportElement();
      expect(collapsedViewport.className).toContain('max-h-[5rem]');
      expect(collapsedViewport.className).toContain('overflow-y-hidden');
      expect(collapsedViewport.parentElement?.className).toContain('scroll-shadow-bottom');
      expect(screen.getByRole('button', { name: 'Show all 8 lines' })).toBeInTheDocument();
    });

    it('should group a long count', () => {
      const long = `${Array.from({ length: 2400 }, (_, index) => `line ${String(index)}`).join('\n')}\n`;
      render(
        <TooltipProvider>
          <CollapsibleFileOperation
            operation='create'
            targetFile='big.txt'
            toolStatus='output-available'
            content={long}
          />
        </TooltipProvider>,
      );
      openRow(/^Created/u);
      stubViewportMetrics(getViewportElement(), { scrollHeight: 4000, clientHeight: 80 });
      triggerResize();

      expect(screen.getByRole('button', { name: 'Show all 2,400 lines' })).toBeVisible();
    });
  });

  describe('header actions', () => {
    it('should render Open before optional actions when enableFileLink is set', () => {
      renderDiff({
        targetFile: 'parts/fuselage.ts',
      });

      expect(screen.getByRole('button', { name: 'Open in viewer' })).toBeInTheDocument();
    });

    it('should not render Open for ignored entry suffixes such as geospec.ts', () => {
      renderDiff({
        targetFile: 'mainWing.geospec.ts',
      });

      expect(screen.queryByRole('button', { name: 'Open in viewer' })).toBeNull();
    });

    it('should not render Open while streaming', () => {
      render(
        <TooltipProvider>
          <CollapsibleFileOperation
            operation='edit'
            enableFileLink
            targetFile='main.scad'
            toolStatus='input-streaming'
            content={'line1\nline2\nline3\nline4'}
          />
        </TooltipProvider>,
      );
      openRow(/^Editing/);

      expect(screen.queryByRole('button', { name: 'Open in viewer' })).toBeNull();
    });
  });

  describe('first-changed-line wiring', () => {
    it('should pass the first changed line into FileLink so the diff viewport opens on the change', () => {
      // First diverging modified line is line 2 ("x" replaces "b").
      renderDiff({ originalContent: 'a\nb\nc', modifiedContent: 'a\nx\nc' });

      const fileLink = screen.getByTestId('file-link');
      expect(fileLink.dataset['lineNumber']).toBe('2');
    });

    it('should surface line 1 to FileLink when the change is at the top of the file (documented exception)', () => {
      // First diverging modified line is line 1 — no padding, no contrived
      // shift to row 2; consumer just opens at line 1.
      renderDiff({ originalContent: 'a\nb\nc', modifiedContent: 'z\nb\nc' });

      const fileLink = screen.getByTestId('file-link');
      expect(fileLink.dataset['lineNumber']).toBe('1');
    });
  });

  describe('streaming branch', () => {
    it('should render the streaming preview without a control and without a fade', () => {
      render(
        <CollapsibleFileOperation
          operation='edit'
          targetFile='main.scad'
          toolStatus='input-streaming'
          content={'line1\nline2\nline3\nline4\nline5'}
        />,
      );
      openRow(/^Editing/);

      // Streaming uses its own fixed-height box (not the FourLineViewport),
      // so the resize harness is never wired up.
      expect(resizeHarness.onResize).toBeUndefined();
      expect(screen.queryByRole('button', { name: /^Show all/u })).toBeNull();

      // Renders the trimmed last-4-lines through CodeViewer.
      const codeViewer = screen.getByTestId('code-viewer');
      expect(codeViewer.textContent).toBe('line2\nline3\nline4\nline5');
    });

    it('should resolve markdown files to the markdown highlighter', () => {
      render(
        <TooltipProvider>
          <CollapsibleFileOperation
            operation='edit'
            targetFile='docs/README.md'
            toolStatus='input-streaming'
            content={'# One\n\nbody\n\nmore'}
          />
        </TooltipProvider>,
      );
      openRow(/^Editing/);

      expect(screen.getByTestId('code-viewer')).toHaveAttribute('data-language', 'markdown');
    });

    it('should fall back unknown file extensions to plaintext', () => {
      render(
        <CollapsibleFileOperation
          operation='edit'
          targetFile='notes.unknown'
          toolStatus='input-streaming'
          content={'line1\nline2\nline3\nline4'}
        />,
      );
      openRow(/^Editing/);

      expect(screen.getByTestId('code-viewer')).toHaveAttribute('data-language', 'plaintext');
    });
  });

  describe('language resolution', () => {
    it('should resolve markdown diffs to the markdown highlighter', () => {
      renderDiff({ targetFile: 'README.markdown' });

      expect(screen.getByTestId('diff-viewer')).toHaveAttribute('data-language', 'markdown');
    });
  });
});

describe('File mutation disclosure', () => {
  it('should hide the entire card until the mutation row is opened and keep actions outside the trigger', async () => {
    const user = userEvent.setup();
    render(diffElement());
    const trigger = screen.getByRole('button', { name: 'Edited main.scad · +3 -1' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Edited main.scad' })).not.toBeInTheDocument();
    trigger.focus();
    await user.keyboard('{Enter}');
    const card = screen.getByRole('region', { name: 'Edited main.scad' });
    // Opened, the header still names the file and its counts.
    expect(trigger).toHaveAccessibleName('Edited main.scad · +3 -1');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const open = within(card).getByRole('button', { name: 'Open in viewer' });
    await user.click(open);
    expect(projectSend).toHaveBeenCalled();
    expect(card).toBeVisible();
    trigger.focus();
    await user.keyboard(' ');
    expect(screen.queryByRole('region', { name: 'Edited main.scad' })).not.toBeInTheDocument();
  });

  it('should preserve a manual collapse across streamed content and completion', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <CollapsibleFileOperation operation='edit' targetFile='main.scad' toolStatus='input-streaming' content='old' />,
    );
    const trigger = screen.getByRole('button', { name: /^Editing main\.scad ?…$/u });
    await user.click(trigger);
    await user.click(trigger);
    rerender(
      <CollapsibleFileOperation
        operation='edit'
        targetFile='main.scad'
        toolStatus='input-streaming'
        content='new partial'
      />,
    );
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    rerender(
      <CollapsibleFileOperation
        operation='edit'
        targetFile='main.scad'
        toolStatus='output-available'
        content=''
        diffStats={{ linesAdded: 0, linesRemoved: 1, originalContent: 'old', modifiedContent: '' }}
      />,
    );
    expect(trigger).toBe(screen.getByRole('button', { name: 'Edited main.scad · -1' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    await user.click(trigger);
    expect(screen.getByRole('region', { name: 'Edited main.scad' })).toBeVisible();
  });

  it('should stay collapsed when a diff arrives, including empty modified content', () => {
    const { rerender } = render(
      <CollapsibleFileOperation operation='edit' targetFile='' toolStatus='input-streaming' />,
    );
    // With no file and no content yet the row is the verb alone: nothing to open, no empty preview box.
    expect(screen.getByText('Editing a file…')).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(
      <CollapsibleFileOperation
        operation='edit'
        targetFile='main.scad'
        toolStatus='output-available'
        content=''
        diffStats={{ linesAdded: 0, linesRemoved: 1, originalContent: 'old', modifiedContent: '' }}
      />,
    );
    expect(screen.queryByRole('region', { name: 'Edited main.scad' })).not.toBeInTheDocument();
  });

  it('should stay collapsed for a completed edit that carries a full diff', () => {
    render(diffElement());

    expect(screen.getByRole('button', { name: 'Edited main.scad · +3 -1' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('diff-viewer')).not.toBeInTheDocument();
  });
});

describe('File copy and deletion (F6, F9)', () => {
  it('should carry one Copy action that copies the file as written', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <CollapsibleFileOperation
          operation='edit'
          enableFileLink
          targetFile='main.scad'
          toolStatus='output-available'
          diffStats={{ linesAdded: 1, linesRemoved: 1, originalContent: 'a', modifiedContent: 'b' }}
          copyContent='b'
        />
      </TooltipProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Edited main.scad · +1 -1' }));

    const copy = screen.getByRole('button', { name: 'Copy file contents' });
    expect(copy).toHaveTextContent('Copy');
  });

  it('should carry no Copy action on a deletion', async () => {
    const user = userEvent.setup();
    render(
      <TooltipProvider>
        <CollapsibleFileOperation
          operation='delete'
          targetFile='lib/skids.ts'
          toolStatus='output-available'
          diffStats={{ linesAdded: 0, linesRemoved: 3, originalContent: 'one\ntwo\nthree\n', modifiedContent: '' }}
          copyContent='one'
        />
      </TooltipProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Deleted skids.ts · -3' }));

    expect(screen.queryByRole('button', { name: 'Copy file contents' })).not.toBeInTheDocument();
  });

  it('should show a deleted file’s content on the first open, with no second toggle', async () => {
    const user = userEvent.setup();
    render(
      <CollapsibleFileOperation
        operation='delete'
        targetFile='lib/skids.ts'
        toolStatus='output-available'
        diffStats={{ linesAdded: 0, linesRemoved: 3, originalContent: 'one\ntwo\nthree\n', modifiedContent: '' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Deleted skids.ts · -3' }));

    const card = screen.getByRole('region', { name: 'Deleted lib/skids.ts' });
    expect(within(card).getByTestId('code-viewer')).toHaveTextContent('one');
    expect(within(card).queryByRole('button', { name: /deleted/u })).not.toBeInTheDocument();
  });

  it('should no longer export the uncontrolled more-count', () => {
    expect(Object.keys(fileOperation)).not.toContain('ChatToolMoreCount');
  });
});
