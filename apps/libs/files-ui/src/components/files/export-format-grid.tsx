import { useCallback } from 'react';
import { Check } from 'lucide-react';
import type { FileExtension } from '@taucad/types';
import { Button } from '@taucad/ui/components/button';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
import { cn } from '@taucad/ui/utils/cn';
import { groupExportFormatsByFidelity } from '@taucad/workbench-panes/export/export-source';
import type { FormatEntry } from '#utils/export-formats.utils.js';
import { exportTargetLabel, exportTargetOf, getFormatInfo } from '#utils/export-formats.utils.js';

/**
 * Picks one entry: its extension, and its export ID when it stands for one of several exports of that extension.
 */
export type SelectExportFormat = (format: FileExtension, exportId?: string) => void;

/** The tooltip's heading and text: an export's own title, or the format's catalog name and description. */
function entryInfo(entry: FormatEntry): { name: string; description: string } | undefined {
  if (entry.exportId !== undefined) {
    return { name: entry.title ?? entry.exportId, description: `${entry.format.toUpperCase()} file` };
  }
  return getFormatInfo(entry.format);
}

const formatGridCols = 'grid grid-cols-1 gap-1.5 @[10rem]:grid-cols-2 @[16rem]:grid-cols-3';

function ExportFormatButton({
  entry,
  isExporting,
  onSelectFormat,
}: {
  readonly entry: FormatEntry;
  readonly isExporting: boolean;
  readonly onSelectFormat: SelectExportFormat;
}) {
  const { format, exportId, direct: isDirect } = entry;
  const info = entryInfo(entry);
  const handleClick = useCallback(() => {
    if (exportId === undefined) {
      onSelectFormat(format);
    } else {
      onSelectFormat(format, exportId);
    }
  }, [format, exportId, onSelectFormat]);

  const button = (
    <Button
      variant='outline'
      size='xs'
      glyph='sm'
      disabled={isExporting}
      className={cn('justify-start hover:border-primary/50', exportId === undefined && 'uppercase')}
      onClick={handleClick}
    >
      <FileExtensionIcon filename={`file.${format}`} className='shrink-0' />
      <span className='flex-1 text-left'>{exportTargetLabel(entry)}</span>
    </Button>
  );

  if (!info) {
    return button;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side='right' className='max-w-56'>
        <p className='font-semibold'>{info.name}</p>
        <p className='mt-0.5 text-[10px] leading-snug text-white/70'>{info.description}</p>
        {!isDirect && <p className='mt-1 text-[10px] text-white/50 italic'>Transcoded</p>}
      </TooltipContent>
    </Tooltip>
  );
}

export type ExportFormatLayout = 'grid' | 'list';

export type ExportFormatGridProps = {
  readonly formats: FormatEntry[];
  readonly isExporting: boolean;
  readonly onSelectFormat: SelectExportFormat;
  readonly layout?: ExportFormatLayout;
  readonly selectedFormat?: FileExtension;
  /** The selected entry's export ID, when it stands for one of several exports of `selectedFormat`. */
  readonly selectedExportId?: string;
};

function ExportFormatListItem({
  entry,
  isExporting,
  isSelected,
  onSelectFormat,
}: {
  readonly entry: FormatEntry;
  readonly isExporting: boolean;
  readonly isSelected: boolean;
  readonly onSelectFormat: SelectExportFormat;
}): React.JSX.Element {
  const { format, exportId, direct: isDirect } = entry;
  const info = entryInfo(entry);
  const handleClick = useCallback(() => {
    if (exportId === undefined) {
      onSelectFormat(format);
    } else {
      onSelectFormat(format, exportId);
    }
  }, [format, exportId, onSelectFormat]);

  const row = (
    <MenuItemButton disabled={isExporting} className={cn(exportId === undefined && 'uppercase')} onClick={handleClick}>
      <FileExtensionIcon filename={`file.${format}`} className='size-3.5 shrink-0' />
      <span className='flex-1 text-left'>{exportTargetLabel(entry)}</span>
      {isSelected ? <Check className='size-3.5 shrink-0' /> : null}
    </MenuItemButton>
  );

  if (!info) {
    return row;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side='right' className='max-w-56'>
        <p className='font-semibold'>{info.name}</p>
        <p className='mt-0.5 text-[10px] leading-snug text-white/70'>{info.description}</p>
        {!isDirect && <p className='mt-1 text-[10px] text-white/50 italic'>Transcoded</p>}
      </TooltipContent>
    </Tooltip>
  );
}

function ExportFormatSection({
  title,
  formats,
  isExporting,
  layout,
  selectedFormat,
  selectedExportId,
  onSelectFormat,
}: {
  readonly title: string;
  readonly formats: FormatEntry[];
  readonly isExporting: boolean;
  readonly layout: ExportFormatLayout;
  readonly selectedFormat?: FileExtension;
  readonly selectedExportId?: string;
  readonly onSelectFormat: SelectExportFormat;
}): React.JSX.Element {
  return (
    <div>
      <p className='mb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase'>{title}</p>
      {layout === 'grid' ? (
        <div className={formatGridCols}>
          {formats.map((entry) => (
            <ExportFormatButton
              key={exportTargetOf(entry)}
              entry={entry}
              isExporting={isExporting}
              onSelectFormat={onSelectFormat}
            />
          ))}
        </div>
      ) : (
        <div className='flex flex-col gap-0.5'>
          {formats.map((entry) => (
            <ExportFormatListItem
              key={exportTargetOf(entry)}
              entry={entry}
              isExporting={isExporting}
              isSelected={selectedFormat === entry.format && selectedExportId === entry.exportId}
              onSelectFormat={onSelectFormat}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ExportFormatSections({
  formats,
  isExporting,
  layout,
  selectedFormat,
  selectedExportId,
  onSelectFormat,
}: {
  readonly formats: FormatEntry[];
  readonly isExporting: boolean;
  readonly layout: ExportFormatLayout;
  readonly selectedFormat?: FileExtension;
  readonly selectedExportId?: string;
  readonly onSelectFormat: SelectExportFormat;
}): React.JSX.Element {
  const groups = groupExportFormatsByFidelity(formats);

  return (
    <div className='flex flex-col gap-3'>
      {groups.map(({ name, items }) => (
        <ExportFormatSection
          key={name}
          title={name}
          formats={items}
          isExporting={isExporting}
          layout={layout}
          selectedFormat={selectedFormat}
          selectedExportId={selectedExportId}
          onSelectFormat={onSelectFormat}
        />
      ))}
    </div>
  );
}

/**
 * Pure presentational grid/list that groups available export formats into MESH and BREP
 * sections. An entry that stands for one of several exports of its extension is labelled with
 * its export's title and extension (`Bill of materials (.csv)`) and selects its export ID. Click semantics are owned by the caller via `onSelectFormat`; controls
 * disable while `isExporting` is true.
 */
export function ExportFormatGrid({
  formats,
  isExporting,
  onSelectFormat,
  layout = 'grid',
  selectedFormat,
  selectedExportId,
}: ExportFormatGridProps): React.JSX.Element {
  return (
    <TooltipProvider>
      <div className='@container'>
        <ExportFormatSections
          formats={formats}
          isExporting={isExporting}
          layout={layout}
          selectedFormat={selectedFormat}
          selectedExportId={selectedExportId}
          onSelectFormat={onSelectFormat}
        />
      </div>
    </TooltipProvider>
  );
}
