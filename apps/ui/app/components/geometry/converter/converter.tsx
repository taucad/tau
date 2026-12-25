import { useCallback, useId, useState } from 'react';
import type { ExportFile } from '@taucad/types';
import { Download } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Loader } from '@taucad/ui/components/loader';
import { toast } from '@taucad/ui/components/sonner';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Label } from '@taucad/ui/components/label';
import { downloadBlob } from '@taucad/utils/file';
import { FormatSelector } from '#components/geometry/converter/format-selector.js';
import { ConverterFileTree } from '#components/geometry/converter/converter-file-tree.js';
import { formatDisplayName } from '#components/geometry/converter/converter-utils.js';
import { cn } from '@taucad/ui/utils/cn';
import { createExportArtifactZip } from '@taucad/ui-core/utils/export-artifact-set.utils';
import type { ConverterExportFormat, ConverterImportFormat } from '@taucad/converter/runtime';

/** The File System Access API's save picker, which TypeScript's DOM library does not declare. */
type SaveFilePickerWindow = Readonly<{
  showSaveFilePicker: (options: Readonly<{ suggestedName: string }>) => Promise<FileSystemFileHandle>;
}>;

type UploadedFileInfo = {
  readonly name: string;
  readonly format: ConverterImportFormat;
  readonly size: number;
};

export type ExportedFile = {
  readonly filename: string;
  readonly content: Uint8Array<ArrayBuffer>;
  readonly format: ConverterExportFormat;
};

type ConverterProperties = {
  readonly availableFormats: readonly ConverterExportFormat[];
  readonly exportFormat: (format: ConverterExportFormat) => Promise<ExportFile[]>;
  readonly selectedFormats: ConverterExportFormat[];
  readonly shouldUseZipForMultiple: boolean;
  readonly uploadedFile?: UploadedFileInfo;
  readonly onFormatToggle: (format: ConverterExportFormat) => void;
  readonly onClearSelection: () => void;
  readonly onZipToggle: (useZip: boolean) => void;
  readonly onExport?: (files: ExportedFile[]) => void;
  readonly formatSelectorProperties?: Omit<
    React.ComponentProps<typeof FormatSelector>,
    'selectedFormats' | 'onFormatToggle' | 'onClearSelection'
  >;
  readonly className?: string;
};

export function Converter({
  availableFormats,
  exportFormat,
  selectedFormats,
  shouldUseZipForMultiple,
  uploadedFile,
  onFormatToggle,
  onClearSelection,
  onZipToggle,
  onExport,
  formatSelectorProperties,
  className,
}: ConverterProperties): React.JSX.Element {
  const zipId = useId();
  const locationId = useId();
  const projectId = useId();
  const [isExporting, setIsExporting] = useState(false);
  const [shouldChooseLocation, setShouldChooseLocation] = useState(false);
  const [shouldSaveToProject, setShouldSaveToProject] = useState(false);

  const zipFilename = uploadedFile ? uploadedFile.name.replace(/\.[^.]+$/, '-converted.zip') : 'converted-models.zip';

  // Check if File System Access API is supported
  const isFileSystemAccessSupported =
    'showSaveFilePicker' in globalThis.window && typeof globalThis.window.showSaveFilePicker === 'function';

  const saveFileWithPicker = useCallback(async (blob: Blob, filename: string): Promise<void> => {
    try {
      const handle = await (globalThis as unknown as SaveFilePickerWindow).showSaveFilePicker({
        suggestedName: filename,
      });

      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        // User cancelled, rethrow to stop the export
        throw error;
      }

      throw new Error('Failed to save file');
    }
  }, []);

  const handleDownload = useCallback(async (): Promise<void> => {
    if (selectedFormats.length === 0) {
      toast.warning('Cannot export: no formats selected');
      return;
    }

    setIsExporting(true);

    try {
      const operation = (async () => {
        const results = await Promise.all(
          selectedFormats.map(async (format) => ({
            format,
            files: await exportFormat(format),
          })),
        );
        for (const { format, files } of results) {
          if (files.length === 0) {
            throw new Error(`${formatDisplayName(format)} export returned no artifacts`);
          }
        }

        const exportedFiles = results.flatMap(({ format, files }) =>
          files.map((file) => ({
            filename: selectedFormats.length === 1 ? file.name : `${format}/${file.name}`,
            content: file.bytes,
            format,
          })),
        );
        if (onExport && shouldSaveToProject) {
          onExport(exportedFiles);
        }

        const requiresZip =
          (shouldUseZipForMultiple && results.length > 1) || results.some(({ files }) => files.length > 1);
        if (requiresZip) {
          const blob = await createExportArtifactZip(
            results.map(({ format, files }) => ({
              ...(results.length > 1 ? { directory: format } : {}),
              files,
            })),
          );
          if (shouldChooseLocation) {
            await saveFileWithPicker(blob, zipFilename);
          } else {
            downloadBlob(blob, zipFilename);
          }
          return;
        }

        for (const { files } of results) {
          const file = files[0]!;
          const blob = new Blob([file.bytes], { type: file.mimeType });
          if (shouldChooseLocation) {
            // oxlint-disable-next-line no-await-in-loop -- Sequential file picker dialogs are intentional.
            await saveFileWithPicker(blob, file.name);
          } else {
            downloadBlob(blob, file.name);
          }
        }
      })();

      toast.promise(operation, {
        loading: `Exporting ${selectedFormats.length} format(s)...`,
        success: `Exported ${selectedFormats.length} format(s)`,
        error(error: unknown) {
          if (error instanceof Error && error.name === 'AbortError') {
            return 'Export cancelled';
          }
          return error instanceof Error ? `Failed to export files: ${error.message}` : 'Failed to export files';
        },
      });
      await operation;
    } catch {
      // The toast owns export errors, including a cancelled native save dialog.
    } finally {
      setIsExporting(false);
    }
  }, [
    exportFormat,
    selectedFormats,
    shouldUseZipForMultiple,
    zipFilename,
    shouldChooseLocation,
    saveFileWithPicker,
    onExport,
    shouldSaveToProject,
  ]);

  return (
    <div data-slot='converter' className={cn('@container/converter flex flex-col gap-5', className)}>
      <FormatSelector
        formats={availableFormats}
        selectedFormats={selectedFormats}
        onFormatToggle={onFormatToggle}
        onClearSelection={onClearSelection}
        {...formatSelectorProperties}
      />

      <div className='flex flex-col gap-3'>
        <Button
          aria-busy={isExporting}
          disabled={selectedFormats.length === 0 || isExporting}
          className='h-auto w-full whitespace-normal'
          onClick={handleDownload}
        >
          {isExporting ? <Loader /> : <Download className='size-4 shrink-0' />}
          <span className='min-w-0 wrap-break-word'>
            {selectedFormats.length === 0
              ? 'Select formats to download'
              : selectedFormats.length === 1
                ? `Download ${selectedFormats[0]?.toUpperCase()}`
                : shouldUseZipForMultiple
                  ? `Download ${selectedFormats.length} formats as ZIP`
                  : `Download ${selectedFormats.length} formats`}
          </span>
        </Button>

        {selectedFormats.length > 1 ? (
          <div className='flex items-center space-x-2'>
            <Checkbox
              id={zipId}
              checked={shouldUseZipForMultiple}
              onCheckedChange={(checked) => {
                onZipToggle(checked === true);
              }}
            />
            <Label
              htmlFor={zipId}
              className='cursor-action rounded-sm text-sm leading-none font-normal transition-colors peer-disabled:cursor-not-allowed peer-disabled:opacity-70 hover:bg-accent'
            >
              Download as ZIP file
            </Label>
          </div>
        ) : undefined}

        <details className='text-xs text-muted-foreground'>
          <summary className='w-fit rounded-xs select-none focus-visible:focus-outline-outside'>
            Download options
          </summary>
          <div className='mt-3 space-y-3'>
            <p>Formats with supporting files download together as ZIP.</p>
            {/* Save to project toggle */}
            {onExport ? (
              <div className='flex items-center space-x-2'>
                <Checkbox
                  id={projectId}
                  checked={shouldSaveToProject}
                  onCheckedChange={(checked) => {
                    setShouldSaveToProject(checked === true);
                  }}
                />
                <Label
                  htmlFor={projectId}
                  className='cursor-action rounded-sm text-sm leading-none font-normal transition-colors peer-disabled:cursor-not-allowed peer-disabled:opacity-70 hover:bg-accent'
                >
                  Save exported files to project
                </Label>
              </div>
            ) : undefined}

            {/* Custom download location toggle */}
            {isFileSystemAccessSupported ? (
              <div className='flex flex-col gap-2'>
                <div className='flex items-center space-x-2'>
                  <Checkbox
                    id={locationId}
                    checked={shouldChooseLocation}
                    onCheckedChange={(checked) => {
                      setShouldChooseLocation(checked === true);
                    }}
                  />
                  <Label
                    htmlFor={locationId}
                    className='cursor-action rounded-sm text-sm leading-none font-normal transition-colors peer-disabled:cursor-not-allowed peer-disabled:opacity-70 hover:bg-accent'
                  >
                    Choose download location
                  </Label>
                </div>
                <p className='pl-6 text-xs text-muted-foreground'>
                  {shouldChooseLocation
                    ? 'You will be prompted to choose where to save each file'
                    : 'Downloads to your default downloads folder'}
                </p>
              </div>
            ) : undefined}

            {/* File tree preview */}
            <ConverterFileTree
              selectedFormats={selectedFormats}
              fileName={uploadedFile?.name}
              asZip={shouldUseZipForMultiple}
            />
          </div>
        </details>
      </div>
    </div>
  );
}
