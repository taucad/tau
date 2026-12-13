import { AlertTriangle, Download, FileOutput } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import type { FileExtension } from '@taucad/types';
import { fileExtensions } from '@taucad/types/constants';

import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardContent,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardListItem,
  ChatToolCardTitle,
  ChatToolRowAction,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf, formatCount } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { Loader } from '@taucad/ui/components/loader';
import { useFileManager } from '#hooks/use-file-manager.js';
import { downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';

/** Largest artifact one download reads, the RPC binary read's own bound. */
const exportArtifactReadBytes = 256 * 1024 * 1024;

/** The Download label shows from the row's `@xs` width; below it the control is its icon alone. */
const downloadLabelClassName = 'hidden @xs/export:inline';

function getBasename(path: string): string {
  const index = path.lastIndexOf('/');
  if (index === -1) {
    return path;
  }

  return path.slice(index + 1);
}

function filenameBaseFromTargetFile(targetFile: string): string {
  const basename = getBasename(targetFile);
  const extensionIndex = basename.lastIndexOf('.');

  if (extensionIndex <= 0) {
    return basename;
  }

  return basename.slice(0, extensionIndex);
}

function exportedFormatFor(to: string, primaryName: string | undefined): FileExtension | undefined {
  const requested = fileExtensions.find((format) => format === to);
  if (requested !== undefined) {
    return requested;
  }
  return fileExtensions
    .filter((format) => primaryName?.endsWith(`.${format}`))
    .sort((first, second) => second.length - first.length)[0];
}

/**
 * How a sentence names what an export was asked to make: a catalogue file format upper-case (`STL`, `STEP`), any other
 * export id in words as given (`netlist`), never the file's extension.
 *
 * @param to - The export the call asked for.
 * @returns The format's words.
 */
export const exportFormatWords = (to: string): string =>
  fileExtensions.some((format) => format === to.toLowerCase()) ? to.toUpperCase() : to;

type ExportOutput = Extract<AdmittedToolPart<typeof toolName.exportModel>, { state: 'output-available' }>['output'];
type ExportedFile = ExportOutput['files'][number];
type ExportWarning = NonNullable<ExportOutput['warnings']>[number];

/** Every run of digits, so two warnings that differ only in a number read as one kind. */
const digitRuns = /\d+/gu;

/** One kind of warning: the first message seen of it, and how many warnings share it. */
type ExportWarningGroup = Readonly<{ message: string; count: number }>;

/**
 * Folds an export's warnings into kinds, in the order each kind is first seen: two warnings are the same kind when
 * their messages are equal once every run of digits is replaced ("Port pin1 on LED1 is missing a trace" and "Port pin2
 * on LED3 is missing a trace"). The counts add up to the warnings given.
 *
 * @param warnings - The export's warnings.
 * @returns One group per kind, with its first message and its count.
 */
export const groupExportWarnings = (warnings: ReadonlyArray<Pick<ExportWarning, 'message'>>): ExportWarningGroup[] => {
  const groups = new Map<string, { message: string; count: number }>();
  for (const { message } of warnings) {
    const kind = message.replaceAll(digitRuns, '#');
    const group = groups.get(kind);
    if (group === undefined) {
      groups.set(kind, { message, count: 1 });
    } else {
      group.count += 1;
    }
  }
  return [...groups.values()];
};

/**
 * What an export made, as its headline names it: the file made. The source file is named in the opened row, so the
 * size and warnings stay readable in a narrow chat column.
 *
 * @param files - The files the export wrote.
 * @param targetFile - The source file, named only when the export wrote nothing.
 * @returns `netlist.txt`, `part-1.stl and 11 more`.
 */
export const exportTarget = (files: ReadonlyArray<Pick<ExportedFile, 'name'>>, targetFile: string): string => {
  const [first] = files;
  if (first === undefined) {
    return getBasename(targetFile);
  }
  return files.length === 1 ? first.name : `${first.name} and ${formatCount(files.length - 1)} more`;
};

/**
 * The headline's outcome: the files' size, then whether a mesh is not closed, then how many warnings the build carries.
 *
 * @param output - The export.
 * @returns For example `1.0 KB · 29 warnings` or `14.0 MB · not watertight`.
 */
export const exportOutcome = (output: Pick<ExportOutput, 'files' | 'validation' | 'warnings'>): string => {
  const bytes = output.files.reduce((total, file) => total + file.byteLength, 0);
  const warnings = output.warnings?.length ?? 0;
  return [
    formatBytes(bytes),
    ...(output.validation?.watertight === false ? ['not watertight'] : []),
    ...(warnings === 0 ? [] : [countOf(warnings, 'warning')]),
  ].join(' · ');
};

/**
 * The opened row's one quiet control, at the far edge of its first line: "Download" saves the files this step made,
 * under a name and a label that never change. Exporting in another format belongs to the Export panel, not to a
 * transcript row.
 */
function ExportDownloadControl({
  files,
  targetFile,
  exportedFormat,
  exportId,
}: {
  readonly files: readonly ExportedFile[];
  readonly targetFile: string;
  readonly exportedFormat: FileExtension | undefined;
  readonly exportId: string;
}): React.JSX.Element {
  const fileManager = useFileManager();
  const filenameBase = useMemo(() => filenameBaseFromTargetFile(targetFile), [targetFile]);
  const [isReading, setIsReading] = useState(false);

  const onDownload = useCallback(async () => {
    setIsReading(true);
    try {
      const artifacts = await Promise.all(
        /* An artifact is binary (STEP, GLB, STL, 3MF) and can pass the open-time limit: it is read raw (L3 D-3). */
        files.map(async (file) => ({
          ...file,
          bytes: await fileManager.readRawBytes(file.artifactPath, { sizeLimit: exportArtifactReadBytes }),
        })),
      );
      await downloadExportArtifactSet(artifacts, {
        singleFileName: files[0]!.name,
        archiveName: `${filenameBase}-${exportedFormat ?? exportId}.zip`,
      });
    } catch {
      toast.error('Couldn’t read the exported file. Export it again.');
    } finally {
      setIsReading(false);
    }
  }, [exportId, exportedFormat, fileManager, filenameBase, files]);

  /* The row's own control (`ChatToolRowAction`): the row box owns its size and look, `ghost` inside an activity group,
     so it can't stand taller than the line it sits on. */
  return (
    <ChatToolRowAction
      aria-label={files.length === 1 ? `Download ${files[0]!.name}` : `Download ${formatCount(files.length)} files`}
      aria-busy={isReading}
      disabled={isReading || files.length === 0}
      onClick={() => {
        void onDownload();
      }}
    >
      {isReading ? <Loader /> : <Download />}
      <span className={downloadLabelClassName}>Download</span>
    </ChatToolRowAction>
  );
}

/**
 * What an opened export row holds: where it came from with the Download beside it, the files of a set, a mesh that is
 * not closed, the warnings.
 */
function ExportBody({
  output,
  targetFile,
}: {
  readonly output: ExportOutput;
  readonly targetFile: string;
}): React.JSX.Element {
  const groups = groupExportWarnings(output.warnings ?? []);
  return (
    <ChatToolCardBody>
      <div className='flex min-w-0 items-center gap-2'>
        <p className='min-w-0 flex-1 truncate'>
          From <ViewerLink path={targetFile}>{getBasename(targetFile)}</ViewerLink>
        </p>
        <ExportDownloadControl
          exportId={output.exportId}
          exportedFormat={exportedFormatFor(output.to, output.files[0]?.name)}
          files={output.files}
          targetFile={targetFile}
        />
      </div>
      {output.files.length > 1 ? (
        <ChatToolCappedList
          label='Exported files'
          rows={output.files.map((file) => (
            <ChatToolCardListItem key={file.artifactPath} icon={FileOutput}>
              <span className='text-foreground'>{file.name}</span> · {formatBytes(file.byteLength)}
            </ChatToolCardListItem>
          ))}
        />
      ) : undefined}
      {output.validation?.watertight === false ? (
        <ChatToolCardListItem icon={AlertTriangle} iconClassName='text-warning'>
          The mesh isn’t watertight: some edges aren’t shared by exactly two triangles.
        </ChatToolCardListItem>
      ) : undefined}
      {groups.length === 0 ? undefined : (
        <ChatToolCappedList
          label='Warnings'
          rows={groups.map((group) => (
            <ChatToolCardListItem key={group.message} icon={AlertTriangle} iconClassName='text-warning'>
              <span className='text-foreground'>
                <ChatToolProse text={group.message} isInline />
              </span>
              {group.count > 1 ? ` · and ${formatCount(group.count - 1)} similar` : undefined}
            </ChatToolCardListItem>
          ))}
        />
      )}
    </ChatToolCardBody>
  );
}

/**
 * The transcript's record of one `export_model` call, a row of its activity group: the file it made, its size, and how
 * many warnings the build carries. Opened, it names what the file was made from with one quiet Download beside it, then
 * the files of a set and the warnings, grouped by kind.
 *
 * The row leads with the step glyph its file list uses, as every row of a group leads with one, and holds no control on
 * its line. A mesh that is not closed, the one check the export makes on its own bytes, shows as "not watertight" in
 * the outcome and gives the glyph and the card their warning tone.
 *
 * @param props - The tool part this message carries.
 * @param props.part - The `export_model` invocation, in whatever state it is in.
 * @returns The row.
 */
export function ChatMessageToolExportGeometry({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.exportModel>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const targetFile = part.input?.targetFile;
      const to = part.input?.to;
      const target =
        targetFile === undefined || targetFile === ''
          ? 'model…'
          : `${getBasename(targetFile)}${to === undefined || to === '' ? '' : ` as ${exportFormatWords(to)}`}…`;

      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={FileOutput} />
            <ChatToolCardTitle>
              <ChatToolHeadline verb='Exporting' target={target} />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output, input } = part;
      const isLeaky = output.validation?.watertight === false;

      return (
        <ChatToolCard
          className='@container/export'
          variant='minimal'
          status={isLeaky ? 'warning' : 'ready'}
          isDefaultOpen={false}
        >
          <ChatToolCardHeader>
            {isLeaky ? <ChatToolCardIcon icon={FileOutput} tone='warning' /> : <ChatToolCardIcon icon={FileOutput} />}
            <ChatToolCardTitle>
              <ChatToolHeadline
                verb='Exported'
                target={exportTarget(output.files, input.targetFile)}
                outcome={exportOutcome(output)}
              />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          <ChatToolCardContent>
            <ExportBody output={output} targetFile={input.targetFile} />
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const targetFile = part.input?.targetFile;
      const to = part.input?.to;
      return (
        <ChatToolError
          errorText={part.errorText}
          action={
            targetFile === undefined || targetFile === ''
              ? 'export the model'
              : `export ${getBasename(targetFile)}${to === undefined || to === '' ? '' : ` as ${exportFormatWords(to)}`}`
          }
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.exportModel} state: ${part.state}`);
    }
  }
}
