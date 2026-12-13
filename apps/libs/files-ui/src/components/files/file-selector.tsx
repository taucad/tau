import type { ReactNode } from 'react';
import { useState, useMemo, useCallback, useLayoutEffect, useRef } from 'react';
import { ChevronDown, Folder } from 'lucide-react';
import { useDirectoryListing } from '@taucad/fs-client/react/use-directory-listing';
import { classifyDirectoryListingError } from '@taucad/fs-client/directory-listing';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { compareFileEntries, FileBrowser, useFileBrowser } from '@taucad/workbench-panes/files/file-selector';
import type { FileBrowserStatus, FileSelectorDataSource } from '@taucad/workbench-panes/files/file-selector';
import type { FilesEntry } from '@taucad/workbench-panes/files/files-source';
import { useOptionalFileServices } from '#hooks/use-file-services.js';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerDivider,
  DrawerList,
  DrawerPushPage,
  DrawerTitle,
  DrawerTrigger,
  drawerBarTitleClass,
} from '@taucad/ui/components/drawer';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { usePushPageHost } from '@taucad/ui/components/view-stack';
import { Slot as SlotPrimitive } from 'radix-ui';
import { Popover, PopoverContent, PopoverTrigger } from '@taucad/ui/components/popover';
import { Button } from '@taucad/ui/components/button';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { cn } from '@taucad/ui/utils/cn';
import { Loader } from '@taucad/ui/components/loader';
import { OmniScroller } from '@taucad/ui-kit/components/omni-scroller';

type FileSelectorProps = {
  readonly popoverProperties?: React.ComponentProps<typeof PopoverContent>;
  /** Explicit data source. When omitted, auto-resolves from FileManagerProvider context. */
  readonly dataSource?: FileSelectorDataSource & { readonly revision?: number };
  /** Include directories in search results (only applies to context-based data source). */
  readonly shouldIncludeDirectories?: boolean;
  /** Choose a folder instead of a file: only folders are listed, and `''` selects the root. */
  readonly shouldShowDirectoriesOnly?: boolean;
  /** The root folder's name in the breadcrumbs and, when choosing folders, on the trigger when the root is chosen. */
  readonly rootLabel?: string;
  /** The trigger's id, so a visible label can name it. */
  readonly id?: string;
  /** The ids naming the trigger. */
  readonly 'aria-labelledby'?: string;
  readonly selectedFile: string | undefined;
  readonly onSelect: (file: string) => void;
  readonly placeholder?: string;
  readonly isLoading?: boolean;
  readonly isDisabled?: boolean;
  readonly children?: ReactNode;
  readonly className?: string;
  readonly title?: string;
  readonly description?: string;
  readonly searchPlaceholder?: string;
  readonly emptyMessage?: string;
  readonly virtualizationThreshold?: number;
  /** Directory path to show when opened. If not provided, navigates to parent of selectedFile. */
  readonly initialPath?: string;
  /**
   * Whether the picker is open, for a caller that opens it from a control of its own (a row of another page): with it
   * the picker draws no trigger. Pushed in a drawer, it stacks on the page that opened it, and Back returns there.
   */
  readonly isOpen?: boolean;
  /** Called as the picker opens or closes, with `isOpen`. */
  readonly onOpenChange?: (open: boolean) => void;
};

function useFileSelectorContextSearch(
  shouldIncludeDirectories?: boolean,
): { searchFiles: (query: string) => Promise<FilesEntry[]> } | undefined {
  const treeService = useOptionalFileServices()?.treeService;

  const searchFiles = useCallback(
    async (query: string): Promise<FilesEntry[]> => {
      if (!treeService) {
        return [];
      }
      const items = await treeService.searchFilesDebounced(query, {
        caller: 'file-selector',
        maxResults: 100,
        includeDirectories: shouldIncludeDirectories,
      });
      return items.map((f) => ({
        name: f.name,
        path: f.path,
        isFolder: f.type === 'dir',
        size: f.size,
      }));
    },
    [treeService, shouldIncludeDirectories],
  );

  return useMemo(() => (treeService ? { searchFiles } : undefined), [treeService, searchFiles]);
}

const describeListingError = (error: unknown, path: string): string =>
  classifyDirectoryListingError(error, path).message;

/**
 * What the trigger names the selection with: a file by its name, a folder by its whole path since folder names repeat,
 * and the root by its label.
 *
 * @param selectedFile - The selection.
 * @param isDirectory - Whether the selection is a folder.
 * @param rootLabel - The root folder's name.
 * @returns The name, or `undefined` to show the placeholder.
 */
const triggerLabel = (
  selectedFile: string | undefined,
  isDirectory: boolean,
  rootLabel: string | undefined,
): string | undefined => {
  if (isDirectory) {
    return selectedFile === '' ? rootLabel : selectedFile;
  }
  return selectedFile ? selectedFile.split('/').pop() : undefined;
};

/* In a phone drawer or a drawer's page the browser's rows are a group card on the ground (Mobile UI Policy, Rule 5),
   as a responsive combobox's are. */
const sheetListClass = 'drawer-command-rows drawer-command-cards contents drawer-inset-hairlines';

export function FileSelector({
  dataSource: explicitSource,
  shouldIncludeDirectories,
  shouldShowDirectoriesOnly = false,
  rootLabel,
  id,
  'aria-labelledby': ariaLabelledBy,
  selectedFile,
  onSelect,
  placeholder = 'Select file…',
  isLoading = false,
  isDisabled = false,
  children,
  className,
  title = 'Select File',
  description = 'Choose a file from the list',
  searchPlaceholder = 'Filter files…',
  emptyMessage = 'No files found.',
  virtualizationThreshold = 50,
  popoverProperties,
  initialPath,
  isOpen,
  onOpenChange,
}: FileSelectorProps): React.JSX.Element {
  const fileServices = useOptionalFileServices();
  const pushHost = usePushPageHost();
  const contextSearch = useFileSelectorContextSearch(shouldIncludeDirectories ?? shouldShowDirectoriesOnly);
  const isExplicitBrowse = explicitSource !== undefined;

  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = isOpen !== undefined;
  const open = isOpen ?? uncontrolledOpen;
  const [listingReloadToken, setListingReloadToken] = useState(0);
  const isMobile = useIsMobile();

  /* The shared browser lists an explicit source itself; the context source is the tree service's shared listing. */
  const browser = useFileBrowser({
    dataSource: explicitSource,
    search: explicitSource ?? contextSearch,
    isActive: open,
    revision: explicitSource?.revision,
    describeError: describeListingError,
  });
  const { currentPath, reset } = browser;

  const directoryListing = useDirectoryListing(
    !isExplicitBrowse && open ? fileServices?.treeService : undefined,
    currentPath,
    { reloadToken: listingReloadToken },
  );

  const contextEntries = useMemo(
    (): FilesEntry[] =>
      directoryListing.kind === 'ready'
        ? directoryListing.entries
            .map(({ name, path, isFolder, size }) => ({ name, path, isFolder, size }))
            .toSorted(compareFileEntries)
        : [],
    [directoryListing],
  );
  const contextStatus: FileBrowserStatus =
    directoryListing.kind === 'error'
      ? { kind: 'error', message: directoryListing.cause.message }
      : directoryListing.kind === 'ready'
        ? { kind: 'ready' }
        : { kind: 'loading' };

  const handleContextRetry = useCallback(() => {
    setListingReloadToken((n) => n + 1);
  }, []);

  const prepareOpen = useCallback(() => {
    let targetPath = '';
    if (initialPath !== undefined) {
      targetPath = initialPath;
    } else if (selectedFile) {
      const parts = selectedFile.split('/');
      parts.pop();
      targetPath = parts.join('/');
    }
    reset(targetPath);
    setListingReloadToken(0);
  }, [initialPath, selectedFile, reset]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setUncontrolledOpen(nextOpen);
      onOpenChange?.(nextOpen);
      if (nextOpen && !isControlled) {
        prepareOpen();
      }
    },
    [isControlled, onOpenChange, prepareOpen],
  );

  /* A caller that opens the picker itself: it starts at the selection's folder each time it opens. */
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (isControlled && open && !wasOpen.current) {
      prepareOpen();
    }
    wasOpen.current = open;
  }, [isControlled, open, prepareOpen]);

  const handleSelect = useCallback(
    (path: string) => {
      onSelect(path);
      handleOpenChange(false);
    },
    [handleOpenChange, onSelect],
  );

  const selectedLabel = triggerLabel(selectedFile, shouldShowDirectoriesOnly, rootLabel);

  const triggerButton = children ?? (
    <Button
      id={id}
      aria-labelledby={ariaLabelledBy}
      variant='outline'
      className={cn('w-full justify-between', className)}
      disabled={isDisabled || isLoading}
    >
      <div className='flex min-w-0 flex-1 items-center gap-2'>
        {isLoading ? (
          <Loader />
        ) : shouldShowDirectoriesOnly ? (
          <Folder className='shrink-0' />
        ) : selectedFile ? (
          <FileExtensionIcon filename={selectedFile} className='shrink-0' />
        ) : undefined}
        <span className={cn('truncate', selectedLabel === undefined && 'font-normal text-muted-foreground')}>
          {selectedLabel ?? placeholder}
        </span>
      </div>
      <ChevronDown className='shrink-0' />
    </Button>
  );

  const isSearching = browser.searchQuery.length > 0;
  const content = (
    <FileBrowser
      {...browser}
      entries={isExplicitBrowse || isSearching ? browser.entries : contextEntries}
      status={isExplicitBrowse || isSearching ? browser.status : contextStatus}
      selectedFile={selectedFile}
      shouldShowDirectoriesOnly={shouldShowDirectoriesOnly}
      rootLabel={rootLabel}
      searchPlaceholder={searchPlaceholder}
      emptyMessage={emptyMessage}
      virtualizationThreshold={virtualizationThreshold}
      FileIcon={FileExtensionIcon}
      BreadcrumbScroller={OmniScroller}
      onRetry={isExplicitBrowse || isSearching ? browser.onRetry : handleContextRetry}
      onSelect={handleSelect}
    />
  );

  /* Opened from a drawer (a phone's docked workbench pane), the list is a page pushed in that drawer, never a second
     drawer over it (Mobile UI Policy, Rule 5, OP19). */
  if (isMobile && pushHost !== undefined) {
    return (
      <>
        {isControlled ? null : (
          <SlotPrimitive.Slot
            aria-haspopup='dialog'
            aria-expanded={open}
            data-state={open ? 'open' : 'closed'}
            onClick={() => {
              handleOpenChange(!open);
            }}
          >
            {triggerButton}
          </SlotPrimitive.Slot>
        )}
        {open ? (
          <DrawerPushPage
            data-slot='file-selector-page'
            title={title}
            onBack={() => {
              handleOpenChange(false);
            }}
          >
            <span className='sr-only'>{description}</span>
            <DrawerList className={sheetListClass}>{content}</DrawerList>
          </DrawerPushPage>
        ) : null}
      </>
    );
  }

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={handleOpenChange}>
        {isControlled ? null : <DrawerTrigger asChild>{triggerButton}</DrawerTrigger>}
        {/* The drawer keeps its ground, the list's command paints none, and its rows sit in a card on it (Rule 5). */}
        <DrawerContent className='[&_[data-slot=command]]:bg-transparent'>
          {/* Mobile UI Policy, Rule 6a: Close at the start, the title centred, a hairline under the bar. */}
          <DrawerBar
            start={
              <DrawerClose asChild>
                <DrawerAction aria-label='Close'>
                  <CloseIcon aria-hidden />
                </DrawerAction>
              </DrawerClose>
            }
            end={<span aria-hidden />}
          >
            <DrawerTitle className={cn(drawerBarTitleClass, 'text-center')}>{title}</DrawerTitle>
          </DrawerBar>
          <DrawerDivider />
          <DrawerDescription className='sr-only'>{description}</DrawerDescription>
          <DrawerList className={sheetListClass}>{content}</DrawerList>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {isControlled ? null : <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>}
      <PopoverContent {...popoverProperties} className={cn('w-75 p-0', popoverProperties?.className)}>
        {content}
      </PopoverContent>
    </Popover>
  );
}
