import { useCallback, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { DockviewApi, IDockviewHeaderActionsProps, IDockviewPanel } from 'dockview-react';
import { Check, ChevronDown } from 'lucide-react';
import { DockviewTabIcon } from '#components/panes/dockview-tab.js';
import { ReadOnlyGlyph } from '#components/panes/read-only-glyph.js';
import type { DockviewTabIconRenderer, DockviewTabProps } from '#components/panes/dockview-tab.js';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxGroup } from '@taucad/ui/components/combobox-responsive';
import { PaneButton } from '@taucad/workbench-panes/components/pane-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';

/** Subscribe to tab identity, not pixel-only Dockview layout notifications. */
export const useDockviewPanels = (api: DockviewApi | undefined): readonly IDockviewPanel[] => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!api) {
        return () => undefined;
      }
      const disposables = [
        api.onDidAddPanel(onChange),
        api.onDidRemovePanel(onChange),
        api.onDidActivePanelChange(onChange),
        api.onDidLayoutFromJSON(onChange),
        api.onDidLayoutChange(onChange),
      ];
      return () => {
        for (const disposable of disposables) {
          disposable.dispose();
        }
      };
    },
    [api],
  );
  const snapshot = useCallback(
    () =>
      JSON.stringify([
        api?.activePanel?.id,
        api?.panels.map((panel) => {
          const filePath: unknown = panel.params?.['filePath'];
          const entryPath: unknown = panel.params?.['entryPath'];
          return [panel.id, panel.api.title, filePath, entryPath];
        }),
      ]),
    [api],
  );
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return api?.panels ?? [];
};

export type DockviewTabOverflowPickerProperties = IDockviewHeaderActionsProps & {
  readonly getIcon?: DockviewTabIconRenderer;
  readonly leadingIcon?: DockviewTabProps['leadingIcon'];
};

const getPanelPath = (panel: IDockviewPanel): string | undefined => {
  const parameters = panel.params;
  if (typeof parameters?.['filePath'] === 'string') {
    return parameters['filePath'];
  }
  if (typeof parameters?.['entryPath'] === 'string') {
    return parameters['entryPath'];
  }
  return undefined;
};

const getPanelTitle = (panel: IDockviewPanel): string => panel.api.title ?? panel.id;

const getPanelSearchValue = (panel: IDockviewPanel): string =>
  [getPanelTitle(panel), getPanelPath(panel), panel.id].filter(Boolean).join(' ');

const renderPanelLabel = (
  panel: IDockviewPanel,
  activePanel: IDockviewPanel | undefined,
  iconOptions: Pick<DockviewTabOverflowPickerProperties, 'getIcon' | 'leadingIcon'>,
): React.JSX.Element => {
  const title = getPanelTitle(panel);

  // Title only: the path stays in the search value, not on the row.
  return (
    <span className='flex min-w-0 flex-1 items-center gap-2'>
      <DockviewTabIcon title={title} leadingIcon={iconOptions.leadingIcon} icon={iconOptions.getIcon?.(panel)} />
      <span className='min-w-0 flex-1 truncate'>{title}</span>
      {activePanel?.id === panel.id ? <Check aria-label='Active tab' className='size-3.5 shrink-0' /> : null}
    </span>
  );
};

const useTabsOverflow = ({
  group,
  panelCount,
}: {
  readonly group: IDockviewHeaderActionsProps['group'];
  readonly panelCount: number;
}): boolean => {
  const [isOverflowing, setIsOverflowing] = useState(false);

  useLayoutEffect(() => {
    const tabs = group.element.querySelector<HTMLElement>('.dv-tabs-container');
    if (!tabs) {
      return;
    }

    const measure = (): void => {
      setIsOverflowing(panelCount > 0 && tabs.scrollWidth > tabs.clientWidth + 1);
    };
    // The fixed slot keeps this update from changing the width we measured.
    // Deliver resize-driven visibility before paint, not in the next frame.
    const observer = new ResizeObserver(() => {
      flushSync(measure);
    });
    observer.observe(tabs);
    measure();

    return () => {
      observer.disconnect();
    };
  }, [group, panelCount]);

  return isOverflowing;
};

/**
 * Dockview's group model splices tabs into the one array it hands header actions, so the array's identity never changes
 * as tabs open and close, and a list memoized on it (as the React Compiler memoizes it) goes stale (#2291). Dockview
 * re-renders the header actions on every tab change, and React reads a store snapshot on every render, so the tab ids
 * snapshot below follows the array's current contents with nothing to subscribe to.
 */
const subscribeToNothing = (): (() => void) => () => undefined;

type DockviewTabsComboBoxProperties = Pick<IDockviewHeaderActionsProps, 'activePanel'> &
  Pick<DockviewTabOverflowPickerProperties, 'getIcon' | 'leadingIcon'> &
  Pick<
    React.ComponentProps<typeof ComboBoxResponsive<IDockviewPanel>>,
    'children' | 'isOpen' | 'onOpenChange' | 'popoverProperties'
  > & {
    readonly panels: readonly IDockviewPanel[];
    readonly description?: string;
    /** Runs before the picked panel is activated. */
    readonly onPick?: (panel: IDockviewPanel) => void;
    /**
     * Why a file is read-only, for a file the person cannot change: its row leads with the lock glyph in the icon's
     * place and describes it with this text in place of its folder.
     */
    readonly getReadOnlyLabel?: (panel: IDockviewPanel) => string | undefined;
  };

/** The searchable "Open tabs" list shared by every surface that jumps to a Dockview tab. */
export function DockviewTabsComboBox({
  activePanel,
  panels,
  getIcon,
  leadingIcon,
  onPick,
  popoverProperties,
  description = 'Search and activate an open tab in this pane.',
  ...properties
}: DockviewTabsComboBoxProperties): React.JSX.Element {
  const tabIds = useSyncExternalStore(subscribeToNothing, () => panels.map(({ id }) => id).join('\0'));
  const groupedItems = useMemo(() => {
    const byId = new Map(panels.map((panel) => [panel.id, panel]));
    return [{ name: 'Open tabs', items: tabIds.split('\0').flatMap((id) => byId.get(id) ?? []) }];
  }, [panels, tabIds]);

  return (
    <ComboBoxResponsive<IDockviewPanel>
      {...properties}
      groupedItems={groupedItems}
      value={activePanel}
      getValue={getPanelSearchValue}
      renderLabel={(panel, selectedPanel) => renderPanelLabel(panel, selectedPanel, { getIcon, leadingIcon })}
      className="data-[slot='popover-content']:w-72"
      popoverProperties={{ align: 'end', ...popoverProperties }}
      searchPlaceHolder='Search open tabs…'
      emptyListMessage='No open tabs found.'
      title='Open tabs'
      description={description}
      onSelect={(value) => {
        const panel = panels.find((candidate) => getPanelSearchValue(candidate) === value);
        if (panel) {
          onPick?.(panel);
          panel.api.setActive();
        }
      }}
    />
  );
}

export function DockviewTabOverflowPicker(
  properties: DockviewTabOverflowPickerProperties,
): React.JSX.Element | undefined {
  const { activePanel, getIcon, leadingIcon, panels } = properties;
  const isOverflowing = useTabsOverflow({ group: properties.group, panelCount: panels.length });

  if (!isOverflowing) {
    return <span aria-hidden className='size-7 shrink-0' data-slot='tab-overflow' />;
  }

  return (
    <span className='flex size-7 shrink-0 items-center' data-slot='tab-overflow'>
      <Tooltip>
        <DockviewTabsComboBox activePanel={activePanel} panels={panels} getIcon={getIcon} leadingIcon={leadingIcon}>
          <TooltipTrigger asChild>
            {/* Not a hover-revealed pane action: while tabs overflow, this is their visible route. */}
            <PaneButton aria-label='Open tabs'>
              <ChevronDown aria-hidden className='size-3.5' />
            </PaneButton>
          </TooltipTrigger>
        </DockviewTabsComboBox>
        <TooltipContent>Open tabs</TooltipContent>
      </Tooltip>
    </span>
  );
}

/** An Open files row's value: a panel's, apart from the action rows' own values. */
const openFileRowValue = (panel: IDockviewPanel): string => `panel:${panel.id}`;

/** Where a file sits, as its row's description: its folder, or the project root. */
const panelFolder = (panel: IDockviewPanel): string => {
  const path = getPanelPath(panel);
  const slash = path?.lastIndexOf('/') ?? -1;
  return path === undefined || slash <= 0 ? 'Project root' : path.slice(0, slash);
};

type DockviewOpenFilesComboBoxProperties = Pick<DockviewTabOverflowPickerProperties, 'getIcon' | 'leadingIcon'> &
  Pick<React.ComponentProps<typeof ComboBoxResponsive>, 'children' | 'isOpen' | 'onOpenChange'> & {
    /** The open files, in the dock's order; panels that show no file are left out by the caller. */
    readonly panels: readonly IDockviewPanel[];
    /** The file shown: its row draws the check. */
    readonly shownPanel: IDockviewPanel | undefined;
    /** Cards of action rows after the files' card ("Open file", "New file", "Close all files"). */
    readonly actions?: readonly ComboBoxGroup[];
    /** Runs an action row by its value. */
    readonly onAction?: (value: string) => void;
    /** Whether choosing the action row leaves the list open: an action that pushes its own page over it. */
    readonly isActionKeptOpen?: (value: string) => boolean;
    /** Runs before the picked panel is activated. */
    readonly onPick?: (panel: IDockviewPanel) => void;
    /**
     * Why a file is read-only, for a file the person cannot change: its row leads with the lock glyph in the icon's
     * place and describes it with this text in place of its folder.
     */
    readonly getReadOnlyLabel?: (panel: IDockviewPanel) => string | undefined;
  };

/**
 * The "Open files" list of a dock with no tab strip (a phone's Editor, Mobile UI Policy Rule 6a): one card of the open
 * files, each with its icon, name and folder and a check on the shown one, then the caller's action cards. It is the
 * same responsive list as {@link DockviewTabsComboBox}, in rich rows, so in a docked drawer it pushes a page.
 */
export function DockviewOpenFilesComboBox({
  panels,
  shownPanel,
  getIcon,
  leadingIcon,
  actions = [],
  onAction,
  isActionKeptOpen,
  onPick,
  getReadOnlyLabel,
  ...properties
}: DockviewOpenFilesComboBoxProperties): React.JSX.Element {
  const tabIds = useSyncExternalStore(subscribeToNothing, () => panels.map(({ id }) => id).join('\0'));
  const groups = useMemo((): ComboBoxGroup[] => {
    const byId = new Map(panels.map((panel) => [panel.id, panel]));
    const files = tabIds.split('\0').flatMap((id) => byId.get(id) ?? []);
    return [
      {
        key: 'open-files',
        rows: files.map((panel) => {
          const title = getPanelTitle(panel);
          const readOnlyLabel = getReadOnlyLabel?.(panel);
          return {
            value: openFileRowValue(panel),
            title,
            description: readOnlyLabel ?? panelFolder(panel),
            leading: {
              icon:
                readOnlyLabel === undefined ? (
                  <DockviewTabIcon title={title} leadingIcon={leadingIcon} icon={getIcon?.(panel)} />
                ) : (
                  <ReadOnlyGlyph />
                ),
            },
            keywords: [getPanelPath(panel) ?? panel.id],
          };
        }),
      },
      ...actions,
    ];
  }, [actions, getIcon, getReadOnlyLabel, leadingIcon, panels, tabIds]);

  return (
    <ComboBoxResponsive
      {...properties}
      groups={groups}
      value={shownPanel ? openFileRowValue(shownPanel) : undefined}
      searchPlaceHolder='Search open files…'
      emptyListMessage='No open files found.'
      title='Open files'
      description='Switch to an open file, open another or start a new one.'
      shouldCloseOnSelect={(value) => !(isActionKeptOpen?.(value) ?? false)}
      onSelect={(value) => {
        const panel = panels.find((candidate) => openFileRowValue(candidate) === value);
        if (panel) {
          onPick?.(panel);
          panel.api.setActive();
          return;
        }
        onAction?.(value);
      }}
    />
  );
}
