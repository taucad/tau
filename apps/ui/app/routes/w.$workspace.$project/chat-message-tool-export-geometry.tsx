import { AlertTriangle, ChevronDown, Download, FileOutput } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useSelector } from '@xstate/react';
import { waitFor } from 'xstate';
import { toast } from 'sonner';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import type { FileExtension } from '@taucad/types';
import { fileExtensions } from '@taucad/types/constants';
import { randomUuid } from '@taucad/utils/id';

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
import type { ChatToolIconTone } from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolProse } from '@taucad/chat-ui/components/chat-tool-prose';
import { countOf, formatCount } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useExportToDisk } from '@taucad/files-ui/components/files/use-export-to-disk';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ExportFormatComboboxLabel, getExportFormatValue } from '@taucad/files-ui/components/files/export-selector';
import { groupExportFormatsByFidelity } from '@taucad/workbench-panes/export/export-source';
import { ButtonGroup } from '@taucad/ui/components/button-group';
import { Loader } from '@taucad/ui/components/loader';
import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useProject } from '#hooks/use-project.js';
import { deriveAvailableFormats } from '@taucad/files-ui/utils/export-formats.utils';
import { downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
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
 * The row's own controls, beside its trigger: "Download" always saves the files this step made, under a name and a
 * label that never change; the menu beside it makes a new file in another format from the same source and downloads it
 * at once, remembering nothing on the row.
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
  const { geometryUnits, projectRef } = useProject();
  const { openPanel } = useProjectWorkspace();
  const source = getBasename(targetFile);
  const filenameBase = useMemo(() => filenameBaseFromTargetFile(targetFile), [targetFile]);
  const { exportToDisk, isExporting } = useExportToDisk(filenameBase);
  const [isReading, setIsReading] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const cadActor = geometryUnits.get(targetFile);
  const availableFormats = useSelector(cadActor, (state) =>
    deriveAvailableFormats(state?.context.kernelClient, state?.context.activeKernelId),
  );
  const groupedFormats = useMemo(() => groupExportFormatsByFidelity(availableFormats), [availableFormats]);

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

  const onExportAs = useCallback(
    async (format: FileExtension) => {
      const failed = `Couldn’t export ${source} as ${exportFormatWords(format)}. Try again.`;
      const claimId = randomUuid();
      projectRef.send({ type: 'claimGeometryUnit', claimId, entryPath: targetFile });
      try {
        let claimedActor = projectRef.getSnapshot().context.geometryUnits.get(targetFile);
        if (!claimedActor) {
          const projectState = await waitFor(
            projectRef,
            (state) => state.context.geometryUnits.has(targetFile) || state.matches('error'),
          );
          claimedActor = projectState.context.geometryUnits.get(targetFile);
        }
        if (!claimedActor) {
          toast.error(failed);
          return;
        }
        // The document export pins its own evaluation; a view may be absent or fail independently.
        await exportToDisk(claimedActor, format);
      } catch {
        toast.error(failed);
      } finally {
        projectRef.send({ type: 'releaseGeometryUnit', claimId });
      }
    },
    [exportToDisk, projectRef, source, targetFile],
  );

  const onFormatSelect = useCallback(
    (formatValue: string) => {
      setIsMenuOpen(false);
      void onExportAs(formatValue as FileExtension);
    },
    [onExportAs],
  );

  /* Both halves are the row's own controls (`ChatToolRowAction`), joined by the shared ButtonGroup: the row box owns
     their size, look and place, so neither can stand taller than the row or nearer than the stack's gap to the block
     above it. */
  return (
    <ButtonGroup aria-label='Download'>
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
      <ComboBoxResponsive
        className="data-[slot='popover-content']:w-55"
        description={`Makes a new file from ${source} and downloads it.`}
        emptyListMessage='No other formats for this model.'
        footer={
          <>
            <div className='border-t' />
            <div className='p-1'>
              <MenuItemButton
                onClick={() => {
                  setIsMenuOpen(false);
                  openPanel('export');
                }}
              >
                Open Export
              </MenuItemButton>
            </div>
          </>
        }
        getValue={getExportFormatValue}
        groupedItems={groupedFormats}
        isOpen={isMenuOpen}
        onOpenChange={setIsMenuOpen}
        onSelect={onFormatSelect}
        popoverProperties={{ align: 'end' }}
        renderLabel={(item) => <ExportFormatComboboxLabel item={item} selectedItem={undefined} />}
        searchPlaceHolder='Filter formats…'
        title='Export in another format'
      >
        <ChatToolRowAction
          kind='icon'
          aria-expanded={isMenuOpen}
          aria-haspopup='listbox'
          aria-label='Export in another format'
          aria-busy={isExporting}
        >
          {isExporting ? <Loader /> : <ChevronDown />}
        </ChatToolRowAction>
      </ComboBoxResponsive>
    </ButtonGroup>
  );
}

/** What an opened export row holds: where it came from, the files of a set, a mesh that is not closed, the warnings. */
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
      <p>
        From <ViewerLink path={targetFile}>{getBasename(targetFile)}</ViewerLink>
      </p>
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
 * The transcript's record of one `export_model` call: the file it made and what it was made from, its size, and how many
 * warnings the build carries, with a Download control beside the line and the warnings, grouped by kind, on opening.
 *
 * The glyph reports the step (closeout R14): an export that wrote what was asked keeps its own glyph with no tone,
 * whatever the model's warnings; only a mesh that is not closed, the one check the export makes on its own bytes, takes
 * the warning triangle.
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
          <ChatToolCardHeader
            actions={
              <ExportDownloadControl
                exportId={output.exportId}
                exportedFormat={exportedFormatFor(output.to, output.files[0]?.name)}
                files={output.files}
                targetFile={input.targetFile}
              />
            }
          >
            <ChatToolCardIcon
              icon={isLeaky ? AlertTriangle : FileOutput}
              {...(isLeaky ? ({ tone: 'warning' } satisfies { tone: ChatToolIconTone }) : {})}
            />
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
