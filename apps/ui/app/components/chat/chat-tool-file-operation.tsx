import type { ToolUIPart } from 'ai';
import type { DiffStatsWithContent } from '@taucad/chat';
import { useState, useEffect, useRef, useCallback, useId } from 'react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { CopyButton } from '@taucad/ui/components/copy-button';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { Pencil, FilePlus, Trash2 } from 'lucide-react';
import { CodeViewer } from '@taucad/editor-ui/components/code/code-viewer';
import { DiffViewer, getDiffLineCount, getFirstChangedLine } from '@taucad/editor-ui/components/code/diff-viewer';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { cn } from '@taucad/ui/utils/cn';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { formatCount } from '@taucad/chat-ui/utils/count-of';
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
 * The failure line's reason when a call that names a folder fails with `FILE_NOT_FOUND`: the host uses that one code
 * for a missing file and a missing folder, so a folder caller says which.
 */
export const folderNotFoundReasons: Readonly<Record<string, string>> = {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
  FILE_NOT_FOUND: 'folder not found',
};

/** Whether a path's last segment looks like a file (`main.scad`), not a folder (`enclosure`, `.tau`, `lib/`). */
export function looksLikeFile(path: string): boolean {
  return !path.endsWith('/') && /[^./]\.[^./]+$/u.test(fileNameOf(path));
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

/**
 * Get the code language for syntax highlighting based on a filename's extension.
 * Falls back to plaintext if the extension is not recognized.
 */
function getLanguageFromFilename(filename: string): CodeLanguage {
  return resolveHighlightLanguageForPath(filename).language;
}

type FourLineViewportProps = {
  readonly children: React.ReactNode;
  /** Names the scroll region when it scrolls: `Changes to lid.scad`, `Contents of lid.scad`. */
  readonly label: string;
  /** Lines the preview holds, for its "Show all N lines" control. */
  readonly lineCount: number;
};

/** What a viewport's box holds beyond what it shows. */
type ViewportOverflow = Readonly<{
  /** Lines below the collapsed window: the content is cut. */
  isCut: boolean;
  /** Lines wider than the window: it scrolls sideways. */
  isWide: boolean;
  /** Taller than the expanded window: it scrolls down. */
  isTall: boolean;
  /** Scrolled to its right edge, where the sideways fade would hide the line ends. */
  isAtEnd: boolean;
}>;

const noOverflow: ViewportOverflow = { isCut: false, isWide: false, isTall: false, isAtEnd: false };

const isSameOverflow = (a: ViewportOverflow, b: ViewportOverflow): boolean =>
  a.isCut === b.isCut && a.isWide === b.isWide && a.isTall === b.isTall && a.isAtEnd === b.isAtEnd;

/**
 * The file card's preview window: four lines at first, lines never wrapped (wrapping changes the shape of code), and
 * long lines reached by scrolling sideways, with a fade at the right edge while there is more to the right. When the
 * content is cut, a text control below the code (never over it) reads "Show all 42 lines" and opens a bounded window
 * that scrolls inside itself, then "Show less". Whenever the window scrolls it is a named, focusable group, so the
 * keyboard can scroll it.
 */
function FourLineViewport({ children, label, lineCount }: FourLineViewportProps): React.JSX.Element {
  const viewportRef = useRef<HTMLDivElement>(null);
  const regionId = useId();
  const [isExpanded, setIsExpanded] = useState(false);
  const [overflow, setOverflow] = useState<ViewportOverflow>(noOverflow);

  const measureOverflow = useCallback(() => {
    const node = viewportRef.current;
    if (!node) {
      return;
    }
    const overflowsDown = node.scrollHeight - node.clientHeight > 1;
    const isWide = node.scrollWidth - node.clientWidth > 1;
    setOverflow((previous) => {
      const next: ViewportOverflow = {
        // An opened window no longer shows whether the four-line window cut the content; that answer holds.
        isCut: isExpanded ? previous.isCut : overflowsDown,
        isWide,
        isTall: isExpanded && overflowsDown,
        isAtEnd: isWide && node.scrollLeft + node.clientWidth >= node.scrollWidth - 1,
      };
      return isSameOverflow(previous, next) ? previous : next;
    });
  }, [isExpanded]);

  useResizeObserver({
    ref: viewportRef,
    onResize: measureOverflow,
  });

  // Re-measure when the window opens or closes, without waiting for the next ResizeObserver tick.
  useEffect(() => {
    const frame = requestAnimationFrame(measureOverflow);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [measureOverflow]);

  const isScrollable = overflow.isWide || overflow.isTall;
  const hasControl = overflow.isCut || isExpanded;

  return (
    <div className='border-t'>
      {/* The bottom fade sits on a wrapper so it composes with the sideways fade on the window itself. */}
      <div className={cn(!isExpanded && overflow.isCut && 'scroll-shadow-bottom')}>
        <div
          ref={viewportRef}
          id={regionId}
          onScroll={measureOverflow}
          className={cn(
            'w-full',
            isExpanded
              ? cn('overflow-auto', expandedViewportClassName)
              : cn('overflow-x-auto overflow-y-hidden', collapsedViewportClassName),
            overflow.isWide && !overflow.isAtEnd && 'scroll-shadow-right',
          )}
          {...(isScrollable ? { tabIndex: 0, role: 'group', 'aria-label': label } : {})}
        >
          {children}
        </div>
      </div>
      {hasControl ? (
        <div className='flex border-t px-2.5'>
          <ButtonBase
            aria-expanded={isExpanded}
            aria-controls={regionId}
            onClick={() => {
              setIsExpanded((previous) => !previous);
            }}
            className={cn('touch-target min-h-6 text-xs', textLinkVariants({ tone: 'muted' }))}
          >
            {isExpanded ? 'Show less' : `Show all ${formatCount(lineCount)} lines`}
          </ButtonBase>
        </div>
      ) : undefined}
    </div>
  );
}

type CodePreviewProps = {
  readonly content: string;
  readonly language?: CodeLanguage;
  /** The file's name, for the window's accessible name. */
  readonly fileName: string;
};

function CodePreview({ content, language = 'plaintext', fileName }: CodePreviewProps): React.JSX.Element {
  return (
    <FourLineViewport label={`Contents of ${fileName}`} lineCount={countTextLines(content)}>
      <CodeViewer language={language} text={content} className='w-max min-w-full px-2.5 py-1.5 text-xs' />
    </FourLineViewport>
  );
}

type DiffPreviewProps = {
  readonly originalContent: string;
  readonly modifiedContent: string;
  readonly language?: CodeLanguage;
  /** The file's name, for the window's accessible name. */
  readonly fileName: string;
};

export function DiffPreview({
  originalContent,
  modifiedContent,
  language = 'plaintext',
  fileName,
}: DiffPreviewProps): React.JSX.Element {
  return (
    <FourLineViewport
      label={`Changes to ${fileName}`}
      lineCount={getDiffLineCount(originalContent, modifiedContent)}
    >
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
  /** The file as written, for the card's one Copy action (edit, create and replace; never delete). */
  readonly copyContent?: string;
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
  copyContent,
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
  const canCopy = !isStreaming && operation !== 'delete' && copyContent !== undefined;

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
      // The deleted content shows on the first open, in the same window as every preview.
      return diffStats.originalContent === '' ? undefined : (
        <CodePreview content={diffStats.originalContent} language={language} fileName={filename} />
      );
    }
    if (diffStats) {
      return (
        <DiffPreview
          originalContent={diffStats.originalContent}
          modifiedContent={diffStats.modifiedContent}
          language={language}
          fileName={filename}
        />
      );
    }
    if (content !== undefined) {
      return <CodePreview content={content} language={language} fileName={filename} />;
    }
    return undefined;
  };

  const outcome = showStats ? (
    <ChangeIndicator linesAdded={diffStats.linesAdded} linesRemoved={diffStats.linesRemoved} colorMode='header-hover' />
  ) : isStreaming ? undefined : note;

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
            <ChatToolHeadline
              verb={isStreaming ? active : past}
              target={
                <>
                  {filenameLabel}
                  {isStreaming ? '…' : undefined}
                </>
              }
              targetText={`${filename || targetFile}${isStreaming ? '…' : ''}`}
              outcome={outcome}
            />
          )}
        </ChatToolCardTitle>
      </ChatToolCardHeader>
      {isCollapsible ? (
        <ChatToolCardContent>
          <ChatToolCardBody variant='plain'>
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
                    {canCopy ? (
                      <CopyButton
                        aria-label='Copy file contents'
                        tooltip='Copy file contents'
                        size='xs'
                        className={fileOperationActionLabelClassName}
                        getText={() => copyContent ?? ''}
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
          </ChatToolCardBody>
        </ChatToolCardContent>
      ) : undefined}
    </ChatToolCard>
  );
}
