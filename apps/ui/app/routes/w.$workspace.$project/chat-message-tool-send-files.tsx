/**
 * The transcript's record of one `send_files` call: the delivery card (chat file delivery blueprint, "The delivery
 * card", design v3 "a row per part").
 *
 * The card answers four questions in reading order: what this is (the caption), which part (its picture, once, and its
 * name), in which formats (a control each, saying the format and the size) and how to get it (press a format, or
 * "Download all"). A part's name opens it in the viewer; a picture or a view opens the chat's carousel.
 */

import { useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { Download, File as FileIcon, FileArchive, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { base64ToUint8Array } from 'uint8array-extras';
import { isCaptureReference } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { parseToolErrorEnvelope } from '@taucad/chat/utils';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardTitle,
  ChatToolRowAction,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { attachmentAbsentLabel, useAttachmentSource } from '@taucad/chat-ui/hooks/use-attachment-source';
import { attachmentUrlPrefix } from '@taucad/chat-ui/utils/attachment.utils';
import { countOf, formatCount } from '@taucad/chat-ui/utils/count-of';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import { FileExtensionIcon, getIconIdForFilename } from '@taucad/ui-kit/icons/file-extension-icon';
import { ProjectContext } from '@taucad/ui-core/contexts/project-context';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';
import { downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';
import { zipDownloadCeiling } from '@taucad/ui-core/utils/zip-download.utils';
import { useChatAttachmentDirectories } from '#components/chat/attachment-preview.js';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useAnalytics } from '#hooks/use-analytics.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { useOptionalFileManager } from '#hooks/use-file-manager.js';
import {
  capturePicturesOf,
  deliveredFileMedia,
  deliveredViewMedia,
  deliveryKindOf,
  deliveryOf,
  useViewerKernels,
} from '#routes/w.$workspace.$project/chat-image-carousel.js';
import type { DeliveredFile, DeliveredView, Delivery } from '#routes/w.$workspace.$project/chat-image-carousel.js';
import { ChatMessageMedia } from '#routes/w.$workspace.$project/chat-message-media.js';
import {
  deliveryArchiveName,
  deliveryFormatOf,
  deliveryFormatWords,
  deliverySectionsOf,
  deliverySlug,
  deliveryStemOf,
  groupDeliveredFiles,
} from '#utils/delivered-parts.utils.js';
import type { DeliveredPart, DeliveryDisplayKind } from '#utils/delivered-parts.utils.js';

type SendFilesPart = AdmittedToolPart<typeof toolName.sendFiles>;
type SentPart = Extract<SendFilesPart, { state: 'output-available' }>;

/** The largest file one download reads: the RPC binary read's bound, which the handler checks at send. */
const deliveryReadBytes = 256 * 1024 * 1024;

// ---------------------------------------------------------------------------
// What the card found on mount
// ---------------------------------------------------------------------------

/** What the card's stat found for a file: there as sent, there at another size, gone, or not on this device yet. */
type FileState = 'present' | 'changed' | 'missing' | 'absent';

type CheckedFile = DeliveredFile &
  Readonly<{
    state: FileState;
    /** The size the stat found, else the receipt's. */
    size?: number;
    kind: DeliveryDisplayKind;
  }>;

type Part = DeliveredPart<CheckedFile>;

const isAvailable = (file: CheckedFile): boolean => file.state !== 'missing' && file.state !== 'absent';

/**
 * Each delivered file's state, found by one stat when the card mounts, never when the row is stored: a project file by
 * its size against the receipt, a capture by whether its bytes are on this device. Nothing is announced (closeout R10).
 *
 * @param files - The delivered files.
 * @param directory - The chat's attachment directory.
 * @returns The state and current size of each file by path; a file not yet checked reads as sent.
 */
function useFileStates(
  files: readonly DeliveredFile[],
  directory: string | undefined,
): ReadonlyMap<string, Readonly<{ state: FileState; size?: number }>> {
  const fileManager = useOptionalFileManager();
  const [found, setFound] = useState<ReadonlyMap<string, Readonly<{ state: FileState; size?: number }>>>(new Map());
  // The files the card checks, as a value: `files` is a fresh array on every render.
  const key = JSON.stringify(files.map(({ path, byteLength, isCapture }) => ({ path, byteLength, isCapture })));
  useEffect(() => {
    if (fileManager === undefined) {
      return undefined;
    }
    let isActive = true;
    const wanted = JSON.parse(key) as ReadonlyArray<Pick<DeliveredFile, 'path' | 'byteLength' | 'isCapture'>>;
    const check = async (
      file: Pick<DeliveredFile, 'path' | 'byteLength' | 'isCapture'>,
    ): Promise<readonly [string, Readonly<{ state: FileState; size?: number }>]> => {
      if (file.isCapture) {
        const isHere =
          directory !== undefined &&
          (await fileManager.recordFiles
            .exists(`${directory}/${file.path.slice(attachmentUrlPrefix.length)}`)
            .catch(() => false));
        return [file.path, { state: isHere ? 'present' : 'absent' }];
      }
      try {
        const stat = await fileManager.stat(file.path);
        if (stat.type !== 'file') {
          return [file.path, { state: 'missing' }];
        }
        if (stat.pending === true) {
          return [file.path, { state: 'absent' }];
        }
        return [file.path, { state: stat.size === file.byteLength ? 'present' : 'changed', size: stat.size }];
      } catch {
        return [file.path, { state: 'missing' }];
      }
    };
    const run = async (): Promise<void> => {
      const results = await Promise.all(wanted.map(async (file) => check(file)));
      if (isActive) {
        setFound(new Map(results));
      }
    };
    // async-iife: bootstrap — one stat per file when the card mounts; a card that unmounted ignores the answers
    void run();
    return () => {
      isActive = false;
    };
  }, [directory, fileManager, key]);
  return found;
}

// ---------------------------------------------------------------------------
// Download: the current bytes, under the names the card lists
// ---------------------------------------------------------------------------

/** The bytes a data URL carries. */
const dataUrlBytes = (url: string): Uint8Array<ArrayBuffer> => base64ToUint8Array(url.slice(url.indexOf(',') + 1));

/** The name a file is saved under: its receipt name, with the extension of what the card shows for a capture. */
const savedNameOf = (file: CheckedFile): string => {
  if (!file.isCapture || file.urlType === file.mimeType) {
    return file.name;
  }
  return `${deliveryStemOf(file.name)}.${deliveryFormatOf(file.urlType.replace('/', '.'))}`;
};

/** Names made unique within one archive: a second `model.stl` is `model-2.stl`. */
const uniqueNames = (names: readonly string[]): string[] => {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), count);
    if (count === 1) {
      return name;
    }
    const format = deliveryFormatOf(name);
    return format === '' ? `${name}-${String(count)}` : `${deliveryStemOf(name)}-${String(count)}.${format}`;
  });
};

/**
 * The card's downloads: one file under its own name, or several as one archive named by the caption. A file is read
 * as it is now; a presented capture gives the picture the card shows.
 *
 * @param caption - The call's caption.
 * @param directory - The chat's attachment directory.
 * @returns Whether a read is under way, and the download.
 */
function useDownload(
  caption: string,
  directory: string | undefined,
): Readonly<{ isReading: boolean; download: (files: readonly CheckedFile[], kind: string) => void }> {
  const fileManager = useOptionalFileManager();
  const analytics = useAnalytics();
  const [isReading, setIsReading] = useState(false);
  const download = useCallback(
    (files: readonly CheckedFile[], kind: string): void => {
      const [first] = files;
      if (first === undefined || fileManager === undefined) {
        return;
      }
      const read = async (file: CheckedFile): Promise<Uint8Array<ArrayBuffer>> => {
        if (!file.isCapture) {
          return fileManager.readRawBytes(file.path, { sizeLimit: deliveryReadBytes });
        }
        if (file.url.startsWith('data:')) {
          return dataUrlBytes(file.url);
        }
        if (directory === undefined) {
          throw new Error('No chat directory');
        }
        return fileManager.recordFiles.readFile(`${directory}/${file.url.slice(attachmentUrlPrefix.length)}`);
      };
      const run = async (): Promise<void> => {
        const { maxBytes } = zipDownloadCeiling();
        const total = files.reduce((sum, file) => sum + (file.size ?? file.byteLength ?? 0), 0);
        if (files.length > 1 && total > maxBytes) {
          toast.error(
            `These files are larger than the ${formatBytes(maxBytes)} a ZIP download can hold in this browser. Download them one at a time.`,
          );
          return;
        }
        setIsReading(true);
        const names = uniqueNames(files.map((file) => savedNameOf(file)));
        let reading = first;
        try {
          const artifacts = [];
          for (const [index, file] of files.entries()) {
            reading = file;
            // oxlint-disable-next-line no-await-in-loop -- one file at a time, so a failure names the file it was
            artifacts.push({ name: names[index]!, mimeType: file.urlType, bytes: await read(file) });
          }
          await downloadExportArtifactSet(artifacts, {
            singleFileName: names[0]!,
            archiveName: deliveryArchiveName(caption),
          });
          analytics.capture('chat_files_downloaded', { kind, count: files.length });
        } catch {
          toast.error(`Couldn’t read ${savedNameOf(reading)}. It may have been moved or deleted.`);
        } finally {
          setIsReading(false);
        }
      };
      // async-iife: bootstrap — a press starts one download and the control shows its progress.
      void run();
    },
    [analytics, caption, directory, fileManager],
  );
  return { isReading, download };
}

// ---------------------------------------------------------------------------
// A part's row
// ---------------------------------------------------------------------------

/** What leads a part: 64 × 48, the render's 4:3 at the height of a part's two lines. */
const partLeadClassName = 'h-12 w-16 shrink-0';

/**
 * A truncated name's full text: a project file's path from the project root; an export artifact's or a capture's name
 * alone, since its folder or stored name is an internal identifier (closeout R11).
 */
const titleOf = (file: CheckedFile): string =>
  file.isCapture || file.path.startsWith('.tau/') ? file.name : file.path;

const sizeOf = (file: CheckedFile): string => formatBytes(file.size ?? file.byteLength ?? 0);

/** The catalogue draws its own coloured square for a model format; anything else is a logo or a glyph. */
const hasFormatBadge = (name: string): boolean => {
  const format = deliveryFormatOf(name);
  const iconId = getIconIdForFilename(name);
  return iconId !== undefined && (iconId === format || (format === 'stp' && iconId === 'step'));
};

/** The tile of a file with no picture: its format badge, logo or a quiet glyph, in the lead's box. */
function FileTile({ file, isDimmed }: { readonly file: CheckedFile; readonly isDimmed: boolean }): React.JSX.Element {
  const format = deliveryFormatOf(file.name);
  const Glyph =
    format === 'zip' ? FileArchive : ['pdf', 'txt', 'md', 'csv', 'json'].includes(format) ? FileText : FileIcon;
  return (
    <span
      aria-hidden='true'
      data-slot='delivery-tile'
      className={cn(
        partLeadClassName,
        'flex items-center justify-center rounded-md border bg-background text-muted-foreground [&_svg]:size-5',
        isDimmed && 'grayscale',
      )}
    >
      {hasFormatBadge(file.name) ? (
        <FileExtensionIcon filename={file.name} className='size-5' />
      ) : getIconIdForFilename(file.name) === undefined ? (
        <Glyph aria-hidden='true' />
      ) : (
        <FileExtensionIcon filename={file.name} className='size-5' />
      )}
    </span>
  );
}

/** The file a part's name opens in the viewer: its first model that is there, in the order sent. */
const openerOf = (part: Part): CheckedFile | undefined =>
  part.files.find((file) => file.kind === 'model' && isAvailable(file));

/**
 * The render a part shows: the first among its models that are there and unchanged. Every format of a part comes from
 * one build, so one format's render serves the part.
 */
const renderOf = (part: Part): string | undefined =>
  part.files.find((file) => file.kind === 'model' && file.state === 'present' && file.renderPath !== undefined)
    ?.renderPath;

/**
 * A part's picture, once, whatever the number of formats. It carries no format badge: the formats are the controls
 * beside it. It is a pointer shortcut to the viewer and decoration to assistive technology; the part's name is the
 * control. A part with no render, or whose render is not on this device yet, shows its format tile.
 */
function PartLead({ part, onOpen }: { readonly part: Part; readonly onOpen: () => void }): React.JSX.Element {
  const opener = openerOf(part);
  const render = renderOf(part);
  const directory = useChatAttachmentDirectories()?.transcript;
  const project = useContext(ProjectContext);
  const source = useAttachmentSource(directory, { url: render ?? '', mediaType: 'image/webp' });
  if (render === undefined || opener === undefined || source.status !== 'ready') {
    return <FileTile file={opener ?? part.files[0]!} isDimmed={!part.files.some((file) => isAvailable(file))} />;
  }
  return (
    /* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a pointer shortcut on decoration, as the activity line's thumbnails are; the part's name is the accessible control */
    <span
      aria-hidden='true'
      data-slot='model-render'
      className={cn(partLeadClassName, 'group/render block cursor-action')}
      onClick={() => {
        project?.projectRef.send({ type: 'openInViewer', entryPath: opener.path });
        onOpen();
      }}
    >
      {/* A render is transparent with dark edges, so it stands on a light ground in every theme, as a view does. */}
      <span className='block size-full overflow-hidden rounded-md border bg-white transition-colors group-hover/render:border-foreground/40'>
        <img alt='' src={source.src} className='size-full object-contain' />
      </span>
    </span>
  );
}

/**
 * A part's name: its files' shared name. With a model that is there it opens the viewer, named for the file it opens;
 * otherwise plain words, muted once no file of the part is left.
 */
function PartName({
  part,
  className,
  onOpen,
}: {
  readonly part: Part;
  readonly className: string;
  readonly onOpen: () => void;
}): React.JSX.Element {
  const opener = openerOf(part);
  if (opener !== undefined) {
    return (
      <ViewerLink asChild path={opener.path} tone='foreground'>
        {/* oxlint-disable-next-line tau-lint/no-trivial-button-base -- ViewerLink puts its cube glyph inside this button beside the name, so it is a surface with its own content, as the canvas draws it */}
        <ButtonBase
          aria-label={`Open ${opener.name} in the viewer`}
          title={titleOf(opener)}
          className={cn(
            '-mx-1 w-fit max-w-[calc(100%+var(--spacing)*2)] min-w-0 truncate rounded-sm px-1 text-start',
            className,
          )}
          onClick={onOpen}
        >
          {part.name}
        </ButtonBase>
      </ViewerLink>
    );
  }
  const isGone = !part.files.some((file) => isAvailable(file));
  return (
    <span
      data-slot='delivery-name'
      title={titleOf(part.files[0]!)}
      className={cn('min-w-0 truncate', isGone ? 'text-muted-foreground' : 'text-foreground', className)}
    >
      {part.name}
    </span>
  );
}

/**
 * One format of a part: the control that downloads it, saying the format and the size (D16). It is the closeout's row
 * action, 24 px in every row.
 */
function FormatChip({
  file,
  isReading,
  onDownload,
}: {
  readonly file: CheckedFile;
  readonly isReading: boolean;
  readonly onDownload: (file: CheckedFile) => void;
}): React.JSX.Element {
  return (
    <ChatToolRowAction
      /* The size is in the name too: the label replaces the control's words for assistive technology. */
      aria-label={`Download ${file.name}, ${sizeOf(file)}`}
      title={titleOf(file)}
      disabled={isReading}
      onClick={() => {
        onDownload(file);
      }}
    >
      <Download />
      {deliveryFormatWords(file.name)}
      <span data-slot='delivery-format-size' className='font-normal text-muted-foreground tabular-nums'>
        {sizeOf(file)}
      </span>
    </ChatToolRowAction>
  );
}

/** A part's formats that can be had, as controls, in the order sent (D17: a format that cannot be had has none). */
function FormatChips({
  part,
  isReading,
  onDownload,
}: {
  readonly part: Part;
  readonly isReading: boolean;
  readonly onDownload: (file: CheckedFile) => void;
}): React.JSX.Element {
  return (
    <>
      {part.files
        .filter((file) => isAvailable(file))
        .map((file) => (
          <FormatChip key={file.path} file={file} isReading={isReading} onDownload={onDownload} />
        ))}
    </>
  );
}

/** Why a file cannot be had, or that it has changed: one line under the part's formats, led by the format. */
const noteOf = (file: CheckedFile): string | undefined => {
  const words =
    file.state === 'missing'
      ? 'No longer in the project'
      : file.state === 'absent'
        ? attachmentAbsentLabel
        : file.state === 'changed'
          ? 'Changed since it was sent'
          : undefined;
  return words === undefined ? undefined : `${deliveryFormatWords(file.name)} · ${words}`;
};

/** What the card's stat found that a person should know, a line for each file it concerns. */
function PartNotes({ part }: { readonly part: Part }): React.JSX.Element | undefined {
  const notes = part.files.flatMap((file) => {
    const note = noteOf(file);
    return note === undefined ? [] : [{ path: file.path, note }];
  });
  return notes.length === 0 ? undefined : (
    <ul data-slot='delivery-notes' className='flex flex-col text-xs wrap-break-word text-muted-foreground'>
      {notes.map(({ path, note }) => (
        <li key={path}>{note}</li>
      ))}
    </ul>
  );
}

const partStateOf = (part: Part): string =>
  part.files.every((file) => file.state === 'present')
    ? 'present'
    : part.files.some((file) => isAvailable(file))
      ? 'partial'
      : 'gone';

/**
 * A part in a set: its picture, its name over its formats, then what the stat found. 20 px of name, 4 px, 24 px of
 * controls: 48 px beside a 48 px picture.
 */
function PartRow({
  part,
  isReading,
  onDownload,
  onOpen,
}: {
  readonly part: Part;
  readonly isReading: boolean;
  readonly onDownload: (file: CheckedFile) => void;
  readonly onOpen: () => void;
}): React.JSX.Element {
  return (
    <div
      data-slot='delivery-row'
      data-kind={openerOf(part) === undefined ? 'file' : 'model'}
      data-state={partStateOf(part)}
      className='flex min-w-0 items-start gap-2.5'
    >
      <PartLead part={part} onOpen={onOpen} />
      {/* Under a coarse pointer the name's target is 32 px, so the lines stand 8 px apart and it stops short of the
          controls under it. */}
      <div className='flex min-w-0 flex-1 flex-col gap-1 pointer-coarse:gap-2'>
        <PartName
          part={part}
          className='block text-sm pointer-coarse:-mt-2 pointer-coarse:-mb-1 pointer-coarse:pt-2 pointer-coarse:pb-1'
          onOpen={onOpen}
        />
        <div data-slot='delivery-formats' className='flex min-w-0 flex-wrap gap-1'>
          <FormatChips part={part} isReading={isReading} onDownload={onDownload} />
        </div>
        <PartNotes part={part} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pictures and views
// ---------------------------------------------------------------------------

const stripClassName = '-mx-2.5 flex gap-2 overflow-x-auto px-2.5 py-0.5';
const stripTileClassName = 'h-24 rounded-lg bg-background [&_img]:h-full [&_img]:max-h-none [&_img]:max-w-none';
/**
 * A view's tile: a light ground in every theme, since a card picture is transparent with dark edges, and the picture
 * fitted whole, so a project image of another shape (a drawing sheet) is never cropped.
 */
const viewTileClassName =
  'h-24 w-32 rounded-lg bg-white [&_img]:size-full [&_img]:max-h-none [&_img]:max-w-none [&_img]:object-contain';

/** One view's tile: the chat's image button named `Open {label}`, or, with no bytes here, a greyed tile that opens nothing. */
function ViewTile({ view }: { readonly view: DeliveredView }): React.JSX.Element {
  const directory = useChatAttachmentDirectories()?.transcript;
  const source = useAttachmentSource(directory, { url: view.url, mediaType: view.urlType });
  if (source.status === 'absent') {
    return (
      <span
        role='img'
        aria-label={`${view.label}: ${attachmentAbsentLabel}`}
        data-slot='delivery-view-absent'
        className='block h-24 w-32 rounded-lg border bg-muted grayscale'
      />
    );
  }
  return <ChatMessageMedia media={deliveredViewMedia(view)} alt={view.label} className={viewTileClassName} />;
}

/**
 * Labelled views: 128 × 96 tiles in the strip the images use, each with its label under it (D14). The words under a
 * tile repeat its name for sighted readers only.
 */
function ViewStrip({
  views,
  label,
  onOpen,
}: {
  readonly views: readonly DeliveredView[];
  readonly label: string;
  readonly onOpen: () => void;
}): React.JSX.Element {
  return (
    <ul aria-label={label} data-slot='delivery-views' className={stripClassName}>
      {views.map((view) => (
        <li
          key={view.path}
          data-slot='delivery-view'
          className='flex w-32 shrink-0 flex-col gap-1'
          onClickCapture={onOpen}
        >
          <ViewTile view={view} />
          <span
            aria-hidden='true'
            data-slot='delivery-view-label'
            title={view.label}
            className='line-clamp-3 px-0.5 text-xs wrap-break-word text-foreground'
          >
            {view.label}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What a part is called in a list's name when the card divides by source: its source's file name, no extension. */
const sourceName = (source: string): string => deliveryStemOf(source.slice(source.lastIndexOf('/') + 1));

// ---------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------

/** The card's fill, one step off the page in every theme; pictures and tiles inside sit on their own grounds. */
const cardClassName = 'flex min-w-0 flex-col gap-2 rounded-xl border bg-muted p-2.5';

/**
 * A settled hand-over, part-first.
 *
 * A card of one file is one row: the picture, the caption over the name and the format. A card of several files is the
 * caption with "Download all", its pictures (delivered images, then labelled views), and a row for each part. Nothing
 * is drawn twice: a part's render stands once however many formats it has, and a format is named once, on its control.
 */
function SendFilesCard({ delivery }: { readonly delivery: Delivery }): React.JSX.Element {
  const captionId = useId();
  const directory = useChatAttachmentDirectories()?.transcript;
  const capabilities = useViewerKernels();
  const analytics = useAnalytics();
  const found = useFileStates(delivery.files, directory);
  const { isReading, download } = useDownload(delivery.caption, directory);
  const { caption, views } = delivery;
  const files = useMemo(
    () =>
      delivery.files.map((file): CheckedFile => {
        const check = found.get(file.path);
        const size = check?.size ?? file.byteLength;
        return {
          ...file,
          state: check?.state ?? 'present',
          ...(size === undefined ? {} : { size }),
          kind: deliveryKindOf(file, capabilities),
        };
      }),
    [capabilities, delivery.files, found],
  );
  const { images, parts } = groupDeliveredFiles(files, (file) => file.kind);
  const available = files.filter((file) => isAvailable(file));
  const isSet = files.length > 1;
  const [onlyPart] = parts;
  const [onlyImage] = images;
  /* One file that is not a picture: the row is the card. */
  const isRow = files.length === 1 && onlyPart !== undefined;
  const isPicture = parts.length === 0 && images.length === 1 && onlyImage !== undefined;
  const sections = isRow ? [] : deliverySectionsOf(parts, views);
  const isDivided = sections.length > 1;
  const downloadOne = (file: CheckedFile): void => {
    download([file], file.kind);
  };
  const opened = (kind: string) => (): void => {
    analytics.capture('chat_file_opened', { kind, count: 1 });
  };

  /* The card's one control of its own (D3). A card of one file has none: that file's format is the control. */
  const control =
    isSet || isPicture ? (
      <ChatToolRowAction
        aria-label={isSet ? `Download all ${formatCount(available.length)} files` : `Download ${onlyImage!.name}`}
        aria-busy={isReading}
        disabled={isReading || available.length === 0}
        onClick={() => {
          download(available, isSet ? 'all' : 'image');
        }}
      >
        {isReading ? <Loader /> : <Download />}
        {isSet ? 'Download all' : 'Download'}
      </ChatToolRowAction>
    ) : undefined;
  /* The control floats at the end of the caption's first line, so a long caption gives way beside it once and then
     runs the full width. 2 px above and below a 20 px line: the first line stands in the control's 24 px box. */
  const header = (
    <div className='flow-root min-w-0'>
      {control === undefined ? undefined : <span className='float-end ms-2 -mb-1 flex'>{control}</span>}
      <p id={captionId} className='py-0.5 text-sm font-medium wrap-break-word text-foreground'>
        {caption}
      </p>
    </div>
  );

  return (
    <section
      role='group'
      aria-labelledby={captionId}
      data-slot='delivery-card'
      data-layout={isRow ? 'row' : 'set'}
      className={cardClassName}
    >
      {isRow ? (
        /* One file: the row is the card. 24 px of caption over 24 px of name and format, beside a 48 px picture. */
        <div
          data-slot='delivery-row'
          data-kind={openerOf(onlyPart) === undefined ? 'file' : 'model'}
          data-state={partStateOf(onlyPart)}
          className='flex min-w-0 items-start gap-2.5'
        >
          <PartLead part={onlyPart} onOpen={opened('model')} />
          <div className='flex min-w-0 flex-1 flex-col'>
            {header}
            <div data-slot='delivery-formats' className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
              <PartName
                part={onlyPart}
                className='text-xs pointer-coarse:-my-2 pointer-coarse:py-2'
                onOpen={opened('model')}
              />
              <span className='flex min-w-0 flex-wrap gap-1'>
                <FormatChips part={onlyPart} isReading={isReading} onDownload={downloadOne} />
              </span>
            </div>
            <PartNotes part={onlyPart} />
          </div>
        </div>
      ) : (
        header
      )}

      {isPicture ? (
        <div className='flex min-w-0 flex-col gap-1.5' onClickCapture={opened('image')}>
          <ChatMessageMedia
            media={deliveredFileMedia(onlyImage)}
            alt={onlyImage.name}
            className='rounded-lg bg-background [&_img]:max-h-64'
          />
          <span className='text-xs text-muted-foreground'>
            <span className='text-foreground'>{onlyImage.name}</span>
            {` · Image · ${isAvailable(onlyImage) ? sizeOf(onlyImage) : (noteOf(onlyImage)?.split(' · ')[1] ?? '')}`}
          </span>
        </div>
      ) : images.length > 0 ? (
        <ul aria-label='Images' data-slot='delivery-images' className={stripClassName}>
          {images.map((file) => (
            <li key={file.path} className='shrink-0' onClickCapture={opened('image')}>
              <ChatMessageMedia media={deliveredFileMedia(file)} alt={file.name} className={stripTileClassName} />
            </li>
          ))}
        </ul>
      ) : undefined}

      {isRow && views.length > 0 ? <ViewStrip views={views} label='Views' onOpen={opened('view')} /> : undefined}

      {sections.map((section, index) => {
        const name = isDivided && section.source !== undefined ? sourceName(section.source) : undefined;
        if (section.views.length === 0 && section.rows.length === 0) {
          return undefined;
        }
        return (
          <div
            key={section.source ?? 'rest'}
            data-slot='delivery-section'
            /* Sources of a set are told apart by a hairline: 8 px above it from the card's gap, 8 px under it. */
            className={cn('flex min-w-0 flex-col gap-2', isDivided && index > 0 && 'border-t pt-2')}
          >
            {section.views.length === 0 ? undefined : (
              <ViewStrip
                views={section.views}
                label={name === undefined ? 'Views' : `Views of ${name}`}
                onOpen={opened('view')}
              />
            )}
            {section.rows.length === 0 ? undefined : (
              /* Every part shows: a call sends twelve files at most, so twelve rows at most and usually far fewer. */
              <ul
                aria-label={name === undefined ? (isDivided ? 'Other files' : 'Files') : `Files of ${name}`}
                data-slot='delivery-files'
                /* 12 px between parts, 4 px inside one: a part's name and formats read as one thing. */
                className='flex min-w-0 flex-col gap-3'
              >
                {section.rows.map((part) => (
                  <li key={part.key} className='min-w-0'>
                    <PartRow part={part} isReading={isReading} onDownload={downloadOne} onOpen={opened('model')} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** The settled card, from the call and the chat's capture rows. */
function SentFilesCard({ part }: { readonly part: SentPart }): React.JSX.Element {
  const directory = useChatAttachmentDirectories()?.transcript;
  /* Only a call that presents a capture reads the chat's capture rows for its card picture. */
  const presentsCapture = [...part.output.files, ...(part.input.views ?? [])].some((file) =>
    isCaptureReference(file.path),
  );
  const messages = useChatSelector((state) => (presentsCapture ? state.messages : undefined));
  const pictures = useMemo(() => (messages === undefined ? new Map() : capturePicturesOf(messages)), [messages]);
  const delivery = useMemo(() => deliveryOf(part, { directory, pictures }), [directory, part, pictures]);
  return <SendFilesCard delivery={delivery} />;
}

// ---------------------------------------------------------------------------
// In flight and failed
// ---------------------------------------------------------------------------

/**
 * The names a call's files read as before its receipt: a project file's own name, and a capture's name from the
 * caption and its place among the call's captures, as the handler names it. A capture's stored name is never shown.
 *
 * @param input - The call's input, once known.
 * @returns The names, in call order.
 */
const plannedNames = (input: SendFilesPart['input'] | undefined): string[] => {
  let captures = 0;
  return (input?.files ?? []).flatMap((file) => {
    const path = file?.path;
    if (path === undefined || path === '') {
      return [];
    }
    if (isCaptureReference(path)) {
      captures += 1;
      return [`${deliverySlug(input?.caption ?? '')}-${String(captures)}.${deliveryFormatOf(path)}`];
    }
    return [path.slice(path.lastIndexOf('/') + 1)];
  });
};

/** What a call was sending, as its rows say it: one file by name, several by count. */
const sendingWhat = (names: readonly string[]): string | undefined =>
  names.length === 0 ? undefined : names.length === 1 ? names[0]! : countOf(names.length, 'file');

/** The card's own words for the validation failures the shared failure table has no entry for, by the host's message. */
const validationFailures = [
  {
    pattern: /is larger than 256 MiB/u,
    reason: 'too large',
    sentence: 'One of the files is larger than 256 MB, the most a download can read.',
  },
  {
    pattern: /is a folder\./u,
    reason: 'not a file',
    sentence: 'One of the paths is a folder. A folder is sent as its files or as an archive.',
  },
  { pattern: /is listed twice\./u, reason: 'listed twice', sentence: 'One file is listed twice.' },
  {
    pattern: /is not an image a view can show/u,
    reason: 'not an image',
    sentence: 'One of the views isn’t an image. A view is a capture or a picture in the project.',
  },
  {
    pattern: /No file has the source of view/u,
    reason: 'view without a file',
    sentence: 'A view shows a part that none of the files belong to.',
  },
] as const;

/**
 * A failed call: the closeout failure row, `Couldn’t send <what> · <reason>`, with the card's own reason for each
 * validation case, since the host's message for it names a path (closeout R3, R7, R11).
 */
function SendFilesFailed({
  errorText,
  input,
}: {
  readonly errorText: string;
  readonly input: SendFilesPart['input'] | undefined;
}): React.JSX.Element {
  const envelope = parseToolErrorEnvelope(errorText);
  const message = typeof envelope?.message === 'string' ? envelope.message : '';
  const validation =
    envelope?.errorCode === 'VALIDATION_ERROR'
      ? validationFailures
          .map((failure) => ({ failure, at: message.search(failure.pattern) }))
          .filter(({ at }) => at !== -1)
          .toSorted((first, second) => first.at - second.at)[0]?.failure
      : undefined;
  const what = sendingWhat(plannedNames(input));
  return (
    <ChatToolError
      errorText={errorText}
      action={what === undefined ? 'send the files' : `send ${what}`}
      {...(validation === undefined
        ? {}
        : {
            // eslint-disable-next-line @typescript-eslint/naming-convention -- error code
            reasons: { VALIDATION_ERROR: validation.reason },
            explanation: validation.sentence,
          })}
    />
  );
}

/**
 * The transcript's record of one `send_files` call: while it runs, one loading row and no card; settled, the delivery
 * card, which lands in the turn's answer and never folds (R7); failed, the closeout failure row.
 *
 * @param props - The admitted `send_files` part.
 * @returns The row or the card.
 */
export function ChatMessageToolSendFiles({ part }: { readonly part: SendFilesPart }): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      /* While the input streams its paths are partial: the row names the files once the input is known. */
      const what = part.state === 'input-available' ? sendingWhat(plannedNames(part.input)) : undefined;
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardTitle>
              <ChatToolHeadline verb='Sending' target={`${what ?? 'files'}…`} />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      return <SentFilesCard part={part} />;
    }

    case 'output-error': {
      return <SendFilesFailed errorText={part.errorText} input={part.input} />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.sendFiles} state: ${part.state}`);
    }
  }
}
