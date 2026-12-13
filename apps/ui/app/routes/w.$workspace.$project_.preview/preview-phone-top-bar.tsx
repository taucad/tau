/**
 * Preview's compact top bar (canvas HDR-12, charter D11, W9).
 *
 * A `HeaderBar` as the shell pages' phone bar draws it (Mobile UI Policy, Rule 6): Back to the project at the start
 * (named "Back to Bracket"), the page title centred, then Preview's More menu at the end. The panes (Parameters, Files,
 * Export, Details and the rest) open from the phone shell's bottom bar (Mobile UI Policy, Rule 14). Each destination is
 * here once (I4): Export lives in All, and Back is the way to the editor, so More holds no Edit.
 */
import { Heading } from '@taucad/ui/components/heading';
import { useCallback, useRef, useState } from 'react';
import { Download, Settings } from 'lucide-react';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { Button } from '@taucad/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { PageParentCrumb } from '#components/layout/page.js';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { ProjectSettingsDialog } from '#routes/w.$workspace.$project_.preview/project-settings-dialog.js';

/** The menu that holds Preview's page actions on the compact bar. */
export const previewMoreActionsLabel = 'More preview actions';

/**
 * A tooltip that stays shut on a coarse pointer. There a bar control's tooltip could open only from focus, and the
 * focus it gets is the focus the drawer, the menu or the settings dialog hands back on close: the tooltip would pop
 * over the bar after every tap. The project bar avoids it by never handing focus to a tooltipped control; More must
 * take focus back (T6), so its tooltip declines to open instead.
 */
const useBarTooltip = (): { readonly open: boolean; readonly onOpenChange: (open: boolean) => void } => {
  const [open, setOpen] = useState(false);
  const onOpenChange = useCallback((next: boolean) => {
    if (next && globalThis.matchMedia('(pointer: coarse)').matches) {
      return;
    }
    setOpen(next);
  }, []);
  return { open, onOpenChange };
};

/**
 * The compact Preview bar, over the phone shell.
 *
 * @param props - The project and its actions.
 * @returns The 52px bar.
 * @public
 */
export function PreviewPhoneTopBar({
  projectName,
  editorUrl,
  onDownloadSource,
}: {
  readonly projectName: string | undefined;
  /** The project's editor, the crumb's parent. */
  readonly editorUrl: string;
  readonly onDownloadSource: () => void;
}): React.JSX.Element {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [isSettingsOpen, setSettingsOpen] = useState(false);
  const parent = projectName ?? 'Project';
  const moreTooltip = useBarTooltip();
  const openSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);
  return (
    <header data-slot='preview-top-bar' className='shrink-0 bg-background'>
      <HeaderBar
        className='h-13 pb-2'
        /* Rule 6: one chrome circle at the start, Back to the project's editor (the crumb's way back, I6). */
        start={<PageParentCrumb to={editorUrl} label={parent} />}
        end={
          <PreviewMoreMenu
            onDownloadSource={onDownloadSource}
            moreRef={moreRef}
            onOpenSettings={openSettings}
            tooltip={moreTooltip}
          />
        }
      >
        <Heading level={1} variant='label' className='truncate'>
          <span className='sr-only'>{parent} </span>
          Preview
        </Heading>
      </HeaderBar>
      <ProjectSettingsDialog
        controlled={{
          open: isSettingsOpen,
          onOpenChange: setSettingsOpen,
          returnFocus: () => moreRef.current?.focus(),
        }}
      />
    </header>
  );
}

/** Preview's More menu: Download source and Project settings. */
function PreviewMoreMenu({
  onDownloadSource,
  onOpenSettings,
  moreRef,
  tooltip,
}: {
  readonly onDownloadSource: () => void;
  readonly onOpenSettings: () => void;
  readonly moreRef: React.Ref<HTMLButtonElement>;
  readonly tooltip: ReturnType<typeof useBarTooltip>;
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <Tooltip {...tooltip}>
        <DropdownMenuTrigger asChild>
          <TooltipTrigger asChild>
            <Button
              ref={moreRef}
              type='button'
              variant='ghost'
              size='icon'
              glyph='lg'
              aria-label={previewMoreActionsLabel}
            >
              <MoreIcon aria-hidden />
            </Button>
          </TooltipTrigger>
        </DropdownMenuTrigger>
        <TooltipContent>{previewMoreActionsLabel}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align='end'>
        <DropdownMenuItem onSelect={onDownloadSource}>
          <Download aria-hidden />
          Download source
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onOpenSettings}>
          <Settings aria-hidden />
          Project settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
