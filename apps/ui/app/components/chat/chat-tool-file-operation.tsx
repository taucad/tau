import type { ToolUIPart } from 'ai';
import type { DiffStatsWithContent } from '@taucad/chat';
import { useState, useEffect, useRef, useCallback } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { Pencil, FilePlus, Trash2, ChevronDown } from 'lucide-react';
import { CodeViewer } from '@taucad/editor-ui/components/code/code-viewer';
import { DiffViewer, getFirstChangedLine } from '@taucad/editor-ui/components/code/diff-viewer';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { cn } from '@taucad/ui/utils/cn';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { useResizeObserver } from '#hooks/use-resize-observer.js';
import { ChangeIndicator } from '@taucad/chat-ui/components/change-indicator';
import { OpenRenderButton } from '@taucad/files-ui/components/files/open-render-button';
import { shouldShowOpenRenderButton } from '@taucad/files-ui/components/files/open-render-button.ignore';
import type { CodeLanguage } from '@taucad/editor-ui/lib/code-language-resolution';
import { resolveHighlightLanguageForPath } from '@taucad/editor-ui/lib/code-language-resolution';

const fileOperationActionLabelClassName = '**:data-[slot=label]:hidden @xs/code:**:data-[slot=label]:flex';

/**
 * Fixed height of the collapsed preview viewport — exactly four `text-xs`
 * lines at the line-height used by both `DiffViewer` (1.6) and `CodeViewer`
 * (1.45), with a couple of pixels for vertical padding.
 */
const collapsedViewportClassName = 'max-h-[5rem]';

/**
 * Pixel height of the streaming preview box. Kept numerically aligned with
 * `collapsedViewportClassName` so the height does not jump when streaming
 * finishes and the diff snaps in.
 */
const streamingViewportClassName = 'h-[5rem]';

/**
 * Height cap of an expanded preview: a long diff scrolls inside it instead of
 * growing the transcript by thousands of pixels.
 */
const expandedViewportClassName = 'max-h-80';

/**
 * Extract the filename from a path.
 */
function getFilename(path: string): string {
  return fileNameOf(path);
}

/**
 * What a failed file step tried, for its error line: `read lid.scad`, or `read the file` when the call named none.
 */
export function fileAction(verb: string, targetFile: string | undefined): string {
  return targetFile === undefined || targetFile === '' ? `${verb} the file` : `${verb} ${fileNameOf(targetFile)}`;
}

/** The last segment of a project path: `enclosure/lid.scad` reads `lid.scad`. */
export function fileNameOf(path: string): string {
  const trimmed = path.replace(/\/+$/u, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** The folder part of a project path, without a trailing slash; empty for a file at the root. */
export function folderOf(path: string): string {
  const trimmed = path.replace(/\/+$/u, '');
  const index = trimmed.lastIndexOf('/');
  return index <= 0 ? '' : trimmed.slice(0, index);
}

/** Whether a listed or searched path names the project root. */
export function isProjectRoot(path: string | undefined): boolean {
  return path === undefined || path === '' || path === '/' || path === '.' || path === './';
}

/**
 * Lines a person would count in a text: a final newline ends the last line rather than opening a new one, and an
 * empty text has none.
 */
export function countTextLines(text: string): number {
  if (text === '') {
    return 0;
  }
  const breaks = text.split('\n').length;
  return text.endsWith('\n') ? breaks - 1 : breaks;
}

/** A count with its noun, pluralized: `1 match`, `340 matches`. */
export function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : plural}`;
}

/** A line range in the one style the file cards use: `L10–L49`, or `L7` for a single line. */
export function formatLineRange(start: number, end: number): string {
  return end <= start ? `L${String(start)}` : `L${String(start)}–L${String(end)}`;
}

/**
 * A file's name with its full path on hover: the one path rule of the file cards. A link opens the file (at a line,
 * when given); a plain name sits inside a row's own trigger, where a link would compete with the toggle.
 */
export function FileName({
  path,
  lineNumber,
  isLink = false,
}: {
  readonly path: string;
  readonly lineNumber?: number;
  readonly isLink?: boolean;
}): React.JSX.Element {
  const name = fileNameOf(path) || path;
  if (!isLink) {
    return <span title={path}>{name}</span>;
  }
  return (
    <FileLink path={path} lineNumber={lineNumber}>
      <span title={path}>{name}</span>
    </FileLink>
  );
}

/**
 * One file or folder in a result list: the name first, its folder after it in a muted run that truncates first, and
 * optional metadata at the end. The full path is on hover.
 */
export function FilePathRow({
  path,
  name,
  meta,
  lineNumber,
}: {
  readonly path: string;
  /** The link itself, when the row's name is not a plain file link (a folder's DirectoryLink). */
  readonly name?: React.ReactNode;
  readonly meta?: React.ReactNode;
  readonly lineNumber?: number;
}): React.JSX.Element {
  const folder = folderOf(path);
  return (
    <span className='flex min-w-0 items-baseline gap-1.5' title={path}>
      <span className='shrink-0 text-foreground/80'>
        {name ?? (
          <FileLink path={path} lineNumber={lineNumber}>
            {fileNameOf(path)}
          </FileLink>
        )}
      </span>
      {folder === '' ? undefined : <span className='min-w-0 truncate text-muted-foreground/60'>{folder}</span>}
      {meta === undefined ? undefined : <span className='shrink-0 text-muted-foreground/70'>{meta}</span>}
    </span>
  );
}

/** "N more …" under a bounded list, outside its scroll area so the count is never scrolled away. */
export function ChatToolMoreCount({
  count,
  singular,
  plural,
}: {
  readonly count: number;
  readonly singular: string;
  readonly plural?: string;
}): React.JSX.Element | undefined {
  if (count <= 0) {
    return undefined;
  }
  return (
    <div
      data-slot='chat-tool-more'
      className='border-l border-foreground/20 py-0.5 pl-4 text-xs text-muted-foreground/70'
    >
      {countOf(count, `more ${singular}`, `more ${plural ?? `${singular}s`}`)}
    </div>
  );
}

/**
 * Get the code language for syntax highlighting based on a filename's extension.
 * Falls back to plaintext if the extension is not recognized.
 */
function getLanguageFromFilename(filename: string): CodeLanguage {
  return resolveHighlightLanguageForPath(filename).language;
}

type FourLineViewportProps = {
  readonly children: React.ReactNode;
};

/**
 * Fixed-height preview viewport for the file-operation card. Defaults to a
 * four-line clipped window with no scrolling and a conditional bottom fade
 * indicating "more content below". The expand affordance is a full-width
 * transparent hit-area overlaid on the bottom edge of the viewport; only a
 * small circular chevron badge centred in that hit-area fades in on outer-
 * card hover or keyboard focus, so the bar consumes zero vertical layout
 * and the badge stands out against the dimmed last code line. Expanding
 * grows the viewport up to a bounded height and scrolls inside it.
 */
function FourLineViewport({ children }: FourLineViewportProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);

  const measureOverflow = useCallback(() => {
    const node = viewportRef.current;
    if (!node) {
      return;
    }

    setHasOverflow(node.scrollHeight - node.clientHeight > 1);
  }, []);

  useResizeObserver({
    ref: viewportRef,
    onResize: measureOverflow,
  });

  // Re-measure when expand state flips so the fade is suppressed immediately
  // on expand and restored immediately on collapse without waiting for the
  // next ResizeObserver tick.
  useEffect(() => {
    if (isExpanded) {
      return;
    }
    const frame = requestAnimationFrame(measureOverflow);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [isExpanded, measureOverflow]);

  const showChevron = hasOverflow || isExpanded;

  return (
    <div className='relative border-t'>
      <div
        ref={viewportRef}
        className={cn(
          'w-full',
          isExpanded
            ? cn('overflow-auto', expandedViewportClassName)
            : cn('overflow-hidden', collapsedViewportClassName, hasOverflow && 'scroll-shadow-bottom'),
        )}
      >
        {children}
      </div>
      {showChevron ? (
        <ButtonBase
          aria-label={isExpanded ? 'Collapse code preview' : 'Expand code preview'}
          aria-expanded={isExpanded}
          onClick={() => {
            setIsExpanded((previous) => !previous);
          }}
          className='group/chevron-trigger absolute inset-x-0 bottom-0 flex h-5 w-full items-center justify-center'
        >
          <span
            className={cn(
              'flex size-4 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-xs',
              'opacity-0 transition-opacity duration-150',
              'group-hover/file-op:opacity-100 group-focus-visible/chevron-trigger:opacity-100',
            )}
          >
            <ChevronDown className={cn('size-3 transition-transform duration-150', isExpanded && 'rotate-180')} />
          </span>
        </ButtonBase>
      ) : undefined}
    </div>
  );
}

type CodePreviewProps = {
  readonly content: string;
  readonly language?: CodeLanguage;
};

function CodePreview({ content, language = 'plaintext' }: CodePreviewProps): React.JSX.Element {
  return (
    <FourLineViewport>
      <CodeViewer language={language} text={content} className='overflow-x-auto px-2.5 py-1.5 text-xs' />
    </FourLineViewport>
  );
}

type DiffPreviewProps = {
  readonly originalContent: string;
  readonly modifiedContent: string;
  readonly language?: CodeLanguage;
};

export function DiffPreview({
  originalContent,
  modifiedContent,
  language = 'plaintext',
}: DiffPreviewProps): React.JSX.Element {
  return (
    <FourLineViewport>
      <DiffViewer originalContent={originalContent} modifiedContent={modifiedContent} language={language} />
    </FourLineViewport>
  );
}

const fileOperations = {
  edit: { icon: Pencil, past: 'Edited', active: 'Editing', object: 'a file' },
  create: { icon: FilePlus, past: 'Created', active: 'Creating', object: 'a file' },
  replace: { icon: FilePlus, past: 'Replaced', active: 'Writing', object: 'a file' },
  delete: { icon: Trash2, past: 'Deleted', active: 'Deleting', object: 'a file' },
} as const;

/** The icon each file-operation row carries, in every state (running, done, failed). */
export const fileOperationIcons = {
  edit: fileOperations.edit.icon,
  create: fileOperations.create.icon,
  delete: fileOperations.delete.icon,
} as const;

/**
 * A deleted file's content, shown only when the reader asks for it: the row
 * says how many lines went, and the lines themselves stay one click away.
 */
function DeletedContent({
  content,
  language,
}: {
  readonly content: string;
  readonly language: CodeLanguage;
}): React.JSX.Element {
  const [isShown, setIsShown] = useState(false);
  const lines = countTextLines(content);
  return (
    <>
      <div className='border-t px-2.5 py-1'>
        <ButtonBase
          aria-expanded={isShown}
          onClick={() => {
            setIsShown((previous) => !previous);
          }}
          className={cn('text-xs', textLinkVariants({ tone: 'muted' }))}
        >
          {isShown ? 'Hide the deleted content' : `Show the ${countOf(lines, 'deleted line')}`}
        </ButtonBase>
      </div>
      {isShown ? <CodePreview content={content} language={language} /> : undefined}
    </>
  );
}

type CollapsibleFileOperationProps = {
  readonly operation: keyof typeof fileOperations;
  readonly targetFile: string;
  readonly toolStatus: ToolUIPart['state'];
  readonly content?: string;
  readonly children?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly enableFileLink?: boolean;
  readonly diffStats?: DiffStatsWithContent;
  /** A word after the file's name on a settled row, such as `empty`. */
  readonly note?: string;
};

// oxlint-disable-next-line complexity -- One disclosure owns streaming, snapshot-less, and expanded file presentation.
export function CollapsibleFileOperation({
  operation,
  targetFile,
  toolStatus,
  content,
  children,
  actions,
  footer,
  enableFileLink = false,
  diffStats,
  note,
}: CollapsibleFileOperationProps): React.JSX.Element {
  const isStreaming = toolStatus === 'input-streaming' || toolStatus === 'input-available';
  const [userOpen, setUserOpen] = useState<boolean>();
  const hasPreview = isStreaming
    ? content !== undefined && content.length > 0 && targetFile !== ''
    : operation === 'delete'
      ? (diffStats?.originalContent ?? '') !== ''
      : diffStats !== undefined || (content !== undefined && content.length > 0);
  // Only a row with something to show opens: a pending row without content, a
  // binary delete and an empty file are single lines.
  const isCollapsible = hasPreview || children !== undefined || footer !== undefined;
  // A mutation row never opens itself: the reader's toggle is the only thing
  // that expands it, and that choice survives streaming completion.
  const isOpen = isCollapsible && (userOpen ?? false);
  const { icon, past, active, object } = fileOperations[operation];
  const filename = getFilename(targetFile);
  const language = getLanguageFromFilename(filename);
  const canOpenFile = enableFileLink && !isStreaming && operation !== 'delete' && targetFile !== '';
  const firstChangedLine = diffStats && getFirstChangedLine(diffStats.originalContent, diffStats.modifiedContent);
  const showStats = !isStreaming && diffStats !== undefined && (diffStats.linesAdded > 0 || diffStats.linesRemoved > 0);
  // A single-line row has no opened header to carry the link, so its name is the link.
  const filenameLabel = <FileName path={targetFile} isLink={canOpenFile && !isCollapsible} />;
  const isUnnamed = isStreaming && filename === '';

  const renderContent = (): React.ReactNode => {
    if (isStreaming) {
      if (!content) {
        return undefined;
      }
      return (
        <div className={cn('overflow-hidden border-t', streamingViewportClassName)}>
          <CodeViewer
            language={language}
            text={content.split('\n').slice(-4).join('\n')}
            className='overflow-x-auto p-3 text-xs'
          />
        </div>
      );
    }
    if (diffStats && operation === 'delete') {
      return diffStats.originalContent === '' ? undefined : (
        <DeletedContent content={diffStats.originalContent} language={language} />
      );
    }
    if (diffStats) {
      return (
        <DiffPreview
          originalContent={diffStats.originalContent}
          modifiedContent={diffStats.modifiedContent}
          language={language}
        />
      );
    }
    if (content !== undefined) {
      return <CodePreview content={content} language={language} />;
    }
    return undefined;
  };

  return (
    <ChatToolCard
      variant='minimal'
      status={isStreaming ? 'loading' : 'ready'}
      isCollapsible={isCollapsible}
      isOpen={isOpen}
      onOpenChange={setUserOpen}
    >
      <ChatToolCardHeader className='group/file-mutation-trigger'>
        <ChatToolCardIcon icon={icon} />
        <ChatToolCardTitle>
          {isUnnamed ? (
            <ChatToolLabel verb={`${active} ${object}…`} />
          ) : (
            <ChatToolLabel verb={isStreaming ? active : past}>
              <ChatToolDescription>
                {filenameLabel}
                {isStreaming ? '…' : undefined}
                {showStats ? (
                  <>
                    {' '}
                    <ChangeIndicator
                      linesAdded={diffStats.linesAdded}
                      linesRemoved={diffStats.linesRemoved}
                      colorMode='header-hover'
                    />
                  </>
                ) : undefined}
                {!isStreaming && note !== undefined ? (
                  <span className='text-muted-foreground'> ({note})</span>
                ) : undefined}
              </ChatToolDescription>
            </ChatToolLabel>
          )}
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {isCollapsible ? (
        <ChatToolCardContent className='pl-0'>
          <section
            aria-label={`${isStreaming ? active : past} ${targetFile}`}
            className='group/file-op @container/code my-1 overflow-hidden rounded-md border bg-neutral/10'
          >
            <div className='flex h-7 items-center gap-1 px-2 text-xs text-muted-foreground'>
              <FileExtensionIcon filename={filename} className='size-3 shrink-0' />
              <span className='min-w-0 truncate'>
                {canOpenFile ? (
                  <FileLink path={targetFile} lineNumber={firstChangedLine}>
                    {filenameLabel}
                  </FileLink>
                ) : (
                  filenameLabel
                )}
              </span>
              {showStats ? (
                <ChangeIndicator linesAdded={diffStats.linesAdded} linesRemoved={diffStats.linesRemoved} />
              ) : undefined}
              {isStreaming ? undefined : (
                <div className='ml-auto flex shrink-0 items-center gap-1 opacity-0 group-focus-within/file-op:opacity-100 group-hover/file-op:opacity-100 pointer-coarse:opacity-100'>
                  {canOpenFile && shouldShowOpenRenderButton(targetFile) ? (
                    <OpenRenderButton
                      aria-label='Open in viewer'
                      path={targetFile}
                      size='xs'
                      className={fileOperationActionLabelClassName}
                    />
                  ) : undefined}
                  {actions}
                </div>
              )}
            </div>
            {renderContent()}
            {children}
            {footer}
          </section>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}
