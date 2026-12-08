import { AlertTriangle, CheckCircle, ChevronDown, Download, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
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
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { useExportToDisk } from '@taucad/files-ui/components/files/use-export-to-disk';
import { ViewerLink } from '@taucad/files-ui/components/files/viewer-link';
import { ExportFormatComboboxLabel, getExportFormatValue } from '@taucad/files-ui/components/files/export-selector';
import { groupExportFormatsByFidelity } from '@taucad/workbench-panes/export/export-source';
import { Button, buttonVariants } from '@taucad/ui/components/button';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { useFileManager } from '#hooks/use-file-manager.js';
import { useProject } from '#hooks/use-project.js';
import { deriveAvailableFormats } from '@taucad/files-ui/utils/export-formats.utils';
import { cn } from '@taucad/ui/utils/cn';
import { downloadExportArtifactSet } from '@taucad/ui-core/utils/export-artifact-set.utils';
import { useProjectWorkspace } from '#routes/w.$workspace.$project/project-workspace-context.js';
import { InlineProse } from '#routes/w.$workspace.$project/chat-tool-rows.js';
import { formatBytes } from '@taucad/ui-core/lib/format-bytes';

/** Matches {@link chat-tool-file-operation.tsx} action buttons — label hidden until `@xs/code`. */
/** Largest artifact one download reads, the RPC binary read's own bound. */
const exportArtifactReadBytes = 256 * 1024 * 1024;
const exportActionLabelClassName = '**:data-[slot=label]:hidden @xs/code:**:data-[slot=label]:flex';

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

function ExportTargetLink({ targetFile }: { readonly targetFile: string }): React.JSX.Element {
  const basename = getBasename(targetFile);

  return <ViewerLink path={targetFile}>{basename}</ViewerLink>;
}

function ExportGeometryDownloadSplitButton({
  files,
  targetFile,
  exportedFormat,
}: {
  readonly files: ReadonlyArray<{
    readonly name: string;
    readonly artifactPath: string;
    readonly mimeType: string;
    readonly byteLength: number;
  }>;
  readonly targetFile: string;
  readonly exportedFormat: FileExtension | undefined;
}): React.JSX.Element {
  const fileManager = useFileManager();
  const { geometryUnits, projectRef } = useProject();
  const { openPanel } = useProjectWorkspace();
  const filenameBase = useMemo(() => filenameBaseFromTargetFile(targetFile), [targetFile]);
  const { exportToDisk, isExporting } = useExportToDisk(filenameBase);
  const [isArtifactDownloadBusy, setIsArtifactDownloadBusy] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [selectedFormat, setSelectedFormat] = useState<FileExtension | undefined>(exportedFormat);
  const isDownloadBusy = isArtifactDownloadBusy || isExporting;

  useEffect(() => {
    queueMicrotask(() => {
      setSelectedFormat(exportedFormat);
    });
  }, [exportedFormat]);

  const cadActor = geometryUnits.get(targetFile);

  const availableFormats = useSelector(cadActor, (state) =>
    deriveAvailableFormats(state?.context.kernelClient, state?.context.activeKernelId),
  );

  const groupedFormats = useMemo(() => groupExportFormatsByFidelity(availableFormats), [availableFormats]);

  const selectedFormatEntry = useMemo(
    () => availableFormats.find((entry) => entry.format === selectedFormat),
    [availableFormats, selectedFormat],
  );

  const onOpenExporter = useCallback(() => {
    openPanel('export');
  }, [openPanel]);

  const onDownload = useCallback(async () => {
    if (selectedFormat !== undefined && selectedFormat !== exportedFormat) {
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
          toast.error('Export failed');
          return;
        }
        // The document export pins its own evaluation; a view may be absent or fail independently.
        await exportToDisk(claimedActor, selectedFormat);
      } catch {
        toast.error('Export failed');
      } finally {
        projectRef.send({ type: 'releaseGeometryUnit', claimId });
      }
      return;
    }

    setIsArtifactDownloadBusy(true);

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
        archiveName: `${filenameBase}-${exportedFormat ?? 'export'}.zip`,
      });
    } catch {
      toast.error('Failed to read exported file');
    } finally {
      setIsArtifactDownloadBusy(false);
    }
  }, [exportToDisk, exportedFormat, fileManager, filenameBase, files, projectRef, selectedFormat, targetFile]);

  const handleFormatSelect = useCallback((formatValue: string) => {
    setSelectedFormat(formatValue as FileExtension);
  }, []);

  const formatLabel = selectedFormat?.toUpperCase() ?? 'files';

  const downloadTooltip = useMemo(() => {
    if (selectedFormat === exportedFormat) {
      return `Download ${formatLabel}`;
    }

    return `Export and download as ${formatLabel}`;
  }, [exportedFormat, formatLabel, selectedFormat]);

  const splitButtonClassName = cn(
    buttonVariants({ variant: 'outline', size: 'xs' }),
    'h-6 gap-0 p-0 hover:bg-background',
  );

  return (
    <div className={splitButtonClassName}>
      <Tooltip>
        <TooltipTrigger asChild>
          <ButtonBase
            aria-label={`Download ${formatLabel}`}
            className={cn(
              'inline-flex h-full min-w-0 items-center justify-center gap-1 rounded-l-md px-2 hover:bg-accent',
              exportActionLabelClassName,
            )}
            disabled={isDownloadBusy}
            onClick={() => {
              void onDownload();
            }}
            type='button'
          >
            <Download className='size-3.5 shrink-0' />
            <span data-slot='label'>Download </span>
            <span className='uppercase @max-sm/code:hidden'>{selectedFormat ?? 'files'}</span>
          </ButtonBase>
        </TooltipTrigger>
        <TooltipContent side='top'>{downloadTooltip}</TooltipContent>
      </Tooltip>
      <div aria-hidden className='w-px self-stretch bg-border' />
      <Tooltip>
        <ComboBoxResponsive
          className="data-[slot='popover-content']:w-55"
          description='Choose an export format or open the full Export panel.'
          emptyListMessage='No export formats available.'
          footer={
            <>
              <div className='border-t' />
              <div className='p-1'>
                <MenuItemButton
                  onClick={() => {
                    setExportMenuOpen(false);
                    onOpenExporter();
                  }}
                >
                  Open Export
                </MenuItemButton>
              </div>
            </>
          }
          getValue={getExportFormatValue}
          groupedItems={groupedFormats}
          isOpen={exportMenuOpen}
          onOpenChange={setExportMenuOpen}
          onSelect={handleFormatSelect}
          popoverProperties={{ align: 'end' }}
          renderLabel={(item, selectedItem) => <ExportFormatComboboxLabel item={item} selectedItem={selectedItem} />}
          searchPlaceHolder='Filter formats…'
          title='Export formats'
          value={selectedFormatEntry}
        >
          <TooltipTrigger asChild>
            <Button
              aria-expanded={exportMenuOpen}
              aria-haspopup='listbox'
              aria-label='More export options'
              variant='ghost'
              size='icon-xs'
              glyph='sm'
              className='h-full rounded-l-none hover:bg-accent dark:hover:bg-accent'
              type='button'
            >
              <ChevronDown className='text-muted-foreground' />
            </Button>
          </TooltipTrigger>
        </ComboBoxResponsive>
        <TooltipContent side='top'>Choose export format</TooltipContent>
      </Tooltip>
    </div>
  );
}

type ExportOutput = Extract<AdmittedToolPart<typeof toolName.exportModel>, { state: 'output-available' }>['output'];

/**
 * What an export made, after the file it was made from: its format, how many files when more than one, and their size.
 *
 * @param output - The export.
 * @param format - The format the files are in, when known.
 * @returns For example `as STL · 12 files · 14.0 MB`.
 */
export const exportFacts = (output: Pick<ExportOutput, 'to' | 'files'>, format: string | undefined): string => {
  const bytes = output.files.reduce((total, file) => total + file.byteLength, 0);
  return [
    `as ${(format ?? output.to).toUpperCase()}`,
    ...(output.files.length > 1 ? [`${String(output.files.length)} files`] : []),
    formatBytes(bytes),
  ].join(' · ');
};

/** Warnings a person acts on, kept to a few lines; the rest is counted. */
const exportNoteLimit = 3;

/**
 * What the export's own checks say needs a look: a mesh that is not closed, and the warnings the export raised.
 *
 * @param output - The export.
 * @returns One line each, or none when the files are as asked.
 */
export const exportNotes = (output: Pick<ExportOutput, 'validation' | 'warnings'>): readonly string[] => {
  const notes = [
    ...(output.validation?.watertight === false
      ? ['The mesh isn’t watertight: some edges aren’t shared by exactly two triangles.']
      : []),
    ...(output.warnings ?? []).map((warning) => warning.message),
  ];
  return notes.length > exportNoteLimit
    ? [...notes.slice(0, exportNoteLimit - 1), `${String(notes.length - exportNoteLimit + 1)} more warnings`]
    : notes;
};

export function ChatMessageToolExportGeometry({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.exportModel>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const targetFile = part.input?.targetFile;

      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Download} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Exporting'>
                <ChatToolDescription>
                  {targetFile === undefined || targetFile === '' ? (
                    'model…'
                  ) : (
                    <>
                      <ExportTargetLink targetFile={targetFile} />…
                    </>
                  )}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { output, input } = part;
      const exportedFormat = exportedFormatFor(output.to, output.files[0]?.name);
      const notes = exportNotes(output);

      return (
        <ChatToolCard className='@container/code' variant='minimal' status='ready' isCollapsible={false}>
          <ChatToolCardHeader className='min-w-0 gap-2'>
            <ChatToolCardIcon
              icon={notes.length === 0 ? CheckCircle : AlertTriangle}
              tone={notes.length === 0 ? undefined : 'warning'}
            />
            <ChatToolCardTitle className='min-w-0 flex-1'>
              <ChatToolLabel verb='Exported'>
                <ChatToolDescription>
                  <ExportTargetLink targetFile={input.targetFile} /> {exportFacts(output, exportedFormat)}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
            <ExportGeometryDownloadSplitButton
              exportedFormat={exportedFormat}
              files={output.files}
              targetFile={input.targetFile}
            />
          </ChatToolCardHeader>
          {notes.length === 0 ? undefined : (
            <ul className='space-y-0.5 pb-1 pl-4.5 text-xs text-muted-foreground'>
              {notes.map((note) => (
                <li key={note} className='wrap-break-word'>
                  <InlineProse text={note} />
                </li>
              ))}
            </ul>
          )}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const targetFile = part.input?.targetFile;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={XCircle}
          noun='geometry export'
          action={
            targetFile === undefined || targetFile === ''
              ? 'export the model'
              : `export ${getBasename(targetFile)}${part.input?.to === undefined ? '' : ` as ${part.input.to.toUpperCase()}`}`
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
