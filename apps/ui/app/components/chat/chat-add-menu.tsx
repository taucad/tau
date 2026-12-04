import { useMemo, useRef } from 'react';
import {
  AtSign,
  Camera,
  Check,
  FolderOpen,
  House,
  Paperclip,
  Plus,
  Settings,
  Shield,
  ShieldAlert,
  Unplug,
} from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { ComboBoxResponsive } from '@taucad/ui/components/combobox-responsive';
import type { ComboBoxSubView } from '@taucad/ui/components/combobox-responsive';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { useIsMobile } from '@taucad/ui/hooks/use-mobile';
import { cn } from '@taucad/ui/utils/cn';
import { SvgIcon } from '@taucad/ui-kit/icons/svg-icon';
import { chatComposerAddMenuTitle, chatComposerAddTriggerProps } from '@taucad/chat-ui/components/chat-input-styles';
import { projectCreationLocationsEqual } from '@taucad/files-ui/utils/project-creation-location.utils';
import { KernelRow, useKernelChoices } from '#components/chat/chat-kernel-selector.js';
import { kernelPillFace } from '#components/chat/kernel-picker-layout.js';
import type { KernelPickerRow } from '#components/chat/kernel-picker-layout.js';
import { AutoKernelGlyph } from '#components/chat/kernel-pill.js';
import type { ComposerPermission, ComposerPermissionOption } from '#components/chat/chat-permission-mode-control.js';
import {
  isReadyOption,
  optionValue,
  ProjectLocationOptionRow,
  useProjectLocationActions,
} from '#components/filesystem/workspace-selector.js';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import type {
  ProjectCreationLocationOption,
  ProjectCreationLocationState,
} from '#hooks/use-project-creation-location.js';

type LocationAction = 'recover' | 'connect' | 'manage';

/** A row of the + menu: an action at the top level, or a choice in the kernel or location view. */
type AddMenuRow =
  | { readonly kind: 'camera' }
  | { readonly kind: 'attach' }
  | { readonly kind: 'context' }
  | { readonly kind: 'kernel'; readonly row: KernelPickerRow }
  | { readonly kind: 'location'; readonly option: ProjectCreationLocationOption }
  | { readonly kind: 'mode'; readonly option: ComposerPermissionOption }
  | {
      readonly kind: 'location-action';
      readonly action: LocationAction;
      readonly label: string;
      readonly icon: typeof Plus;
    };

const rowValue = (row: AddMenuRow): string => {
  switch (row.kind) {
    case 'kernel': {
      return `kernel:${row.row.id}`;
    }
    case 'location': {
      return `location:${optionValue(row.option)}`;
    }
    case 'location-action': {
      return `location-action:${row.action}`;
    }
    case 'mode': {
      return `mode:${row.option.value}`;
    }
    default: {
      return row.kind;
    }
  }
};

/** The words a search matches a row by: the names its label shows, which its value does not always hold. */
const rowKeywords = (row: AddMenuRow): readonly string[] => {
  switch (row.kind) {
    case 'camera': {
      return ['Camera'];
    }
    case 'attach': {
      return ['Attach image or PDF'];
    }
    case 'context': {
      return ['Add context'];
    }
    case 'kernel': {
      return [row.row.name];
    }
    case 'location': {
      return [row.option.label];
    }
    case 'location-action': {
      return [row.label];
    }
    case 'mode': {
      return [row.option.name];
    }
  }
};

/** A view's row in the + menu: what it sets, and what it is set to now. */
function SettingRowLabel({
  icon,
  name,
  value,
}: {
  readonly icon: React.ReactNode;
  readonly name: string;
  readonly value: string;
}): React.JSX.Element {
  return (
    <span className='flex min-w-0 flex-1 items-center gap-2'>
      {icon}
      <span className='text-foreground'>{name}</span>
      <span className='ml-auto truncate'>{value}</span>
    </span>
  );
}

/**
 * One + for everything a turn can carry and where it goes (F10, OP5), titled "Add context" (OP32): on a phone, take a
 * photo (OP64); attach a file, or — outside Home — add context, which types @ and opens the shipped menu; then the
 * kernel, its featured kernels with the rest behind More kernels (OP63), on Home the project's location, and the
 * chat's permission mode behind the shield (OP38), each as a view of its own. Its search is the picker's `'auto'`
 * default (R3-3, OP102): its levels hold more than 8 items, so it searches every level, kernels included.
 * A model that cannot read files keeps the attach row, disabled, saying why (F14).
 */
export function ChatAddMenu({
  enableContextActions,
  enableKernelSelector,
  creationLocation,
  isAttachmentSupported,
  handleAtButtonClick,
  handleFileSelect,
  handleCameraSelect,
  permission,
  focusEditor,
}: {
  readonly enableContextActions: boolean;
  readonly enableKernelSelector: boolean;
  /** Home's creation location; omitted where the composer creates nothing. */
  readonly creationLocation?: ProjectCreationLocationState;
  readonly isAttachmentSupported: boolean;
  readonly handleAtButtonClick: () => void;
  readonly handleFileSelect: () => void;
  /** Opens the camera (OP64); a phone only. */
  readonly handleCameraSelect?: () => void;
  /** The chat's permission mode, when its agent has one (OP5). */
  readonly permission?: ComposerPermission;
  readonly focusEditor: () => void;
}): React.JSX.Element {
  const isMobile = useIsMobile();
  /* A chosen action moves focus itself: to the file picker, or to the editor at a typed @. */
  const isFocusMoved = useRef(false);
  /* A kernel or location pick closes the menu by selection, which skips `onClose`: the surface would hand focus to +. */
  const isEditorRefocused = useRef(false);
  const refocusEditor = (event: Event): void => {
    if (isEditorRefocused.current) {
      isEditorRefocused.current = false;
      event.preventDefault();
      focusEditor();
    }
  };
  const {
    kernel: { preference, owner },
  } = useChatComposer();
  const kernels = useKernelChoices();
  const location = useProjectLocationActions(creationLocation ?? noLocation, focusEditor);
  const ready = creationLocation?.phase === 'ready' && creationLocation.shouldShowPicker ? creationLocation : undefined;
  const face = kernelPillFace({ preference, ...(owner === undefined ? {} : { owner }) });

  const topLevel: AddMenuRow[] = [
    ...(isMobile && handleCameraSelect ? [{ kind: 'camera' } as const] : []),
    { kind: 'attach' },
    ...(enableContextActions ? [{ kind: 'context' } as const] : []),
  ];
  const toKernelGroups = (groups: typeof kernels.top): Array<{ name: string; items: AddMenuRow[] }> =>
    groups.map((group) => ({
      name: group.name,
      items: group.items.map((row) => ({ kind: 'kernel', row }) as const),
    }));
  const subViews = useMemo(() => {
    const views: Array<ComboBoxSubView<AddMenuRow>> = [];
    if (enableKernelSelector) {
      views.push({
        id: 'kernel',
        title: 'Kernel',
        label: (
          <SettingRowLabel
            icon={
              face.glyph === 'auto' ? (
                <AutoKernelGlyph className='size-3.5' />
              ) : (
                <SvgIcon id={face.glyph} aria-hidden className='size-3.5 shrink-0 grayscale' />
              )
            }
            name='Kernel'
            value={face.text}
          />
        ),
        groupedItems: toKernelGroups(kernels.top),
        subViews:
          kernels.more.length === 0
            ? []
            : [
                {
                  id: 'kernel-more',
                  title: 'More kernels',
                  label: <span className='flex-1'>More kernels</span>,
                  groupedItems: toKernelGroups(kernels.more),
                },
              ],
      });
    }
    if (ready) {
      const actions: AddMenuRow[] = [
        ...(location.recovery
          ? [
              {
                kind: 'location-action',
                action: 'recover',
                label: location.recoveryLabel,
                icon: location.recovery.kind === 'grant' ? ShieldAlert : Unplug,
              } as const,
            ]
          : []),
        { kind: 'location-action', action: 'connect', label: 'Connect a folder…', icon: Plus },
        { kind: 'location-action', action: 'manage', label: 'Manage locations…', icon: Settings },
      ];
      views.push({
        id: 'location',
        title: 'Location',
        label: (
          <SettingRowLabel
            icon={ready.value.kind === 'home' ? <House /> : <FolderOpen />}
            name='Location'
            value={ready.selectedOption.label}
          />
        ),
        groupedItems: [
          { name: 'Create in', items: ready.options.map((option) => ({ kind: 'location', option }) as const) },
          { name: 'Folders', items: actions },
        ],
      });
    }
    if (permission) {
      views.push({
        id: 'permission',
        title: 'Permission',
        label: (
          /* The shield names the row at every width, never the current mode's glyph (OP38). */
          <SettingRowLabel icon={<Shield aria-hidden />} name='Permission' value={permission.current.name} />
        ),
        groupedItems: [{ name: '', items: permission.options.map((option) => ({ kind: 'mode', option }) as const) }],
      });
    }
    return views;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `toKernelGroups` is derived from `kernels`
  }, [
    enableKernelSelector,
    face,
    kernels.top,
    kernels.more,
    location.recovery,
    location.recoveryLabel,
    ready,
    permission,
  ]);

  const allViews = (views: ReadonlyArray<ComboBoxSubView<AddMenuRow>>): Array<ComboBoxSubView<AddMenuRow>> =>
    views.flatMap((view) => [view, ...allViews(view.subViews ?? [])]);
  const rows = [
    ...topLevel,
    ...allViews(subViews).flatMap((view) => view.groupedItems.flatMap((group) => group.items)),
  ];
  const rowFor = (value: string): AddMenuRow | undefined => rows.find((row) => rowValue(row) === value);

  const select = (value: string): void => {
    const row = rowFor(value);
    switch (row?.kind) {
      case 'camera': {
        isFocusMoved.current = true;
        handleCameraSelect?.();
        break;
      }
      case 'attach': {
        isFocusMoved.current = true;
        handleFileSelect();
        break;
      }
      case 'context': {
        isFocusMoved.current = true;
        handleAtButtonClick();
        break;
      }
      case 'kernel': {
        isEditorRefocused.current = kernels.choose(row.row.id);
        break;
      }
      case 'location': {
        isEditorRefocused.current = isReadyOption(row.option);
        location.select(optionValue(row.option));
        break;
      }
      case 'location-action': {
        isFocusMoved.current = true;
        void location[row.action]();
        break;
      }
      case 'mode': {
        /* A confirmation takes focus itself; otherwise the editor gets it back. */
        const outcome = permission?.select(row.option.value);
        isFocusMoved.current = outcome === 'confirming';
        isEditorRefocused.current = outcome !== 'confirming';
        break;
      }
      default: {
        break;
      }
    }
  };

  return (
    <Tooltip>
      <ComboBoxResponsive<AddMenuRow>
        data-chat-textarea-focustrap
        className="data-[slot='popover-content']:w-72"
        popoverProperties={{ align: 'start', onCloseAutoFocus: refocusEditor }}
        drawerProperties={{ onCloseAutoFocus: refocusEditor }}
        title={chatComposerAddMenuTitle}
        description='Attach files or context, or choose the kernel, where the project is saved and the permission mode.'
        searchPlaceHolder='Search'
        groupedItems={[{ name: '', items: topLevel }]}
        subViews={subViews}
        getValue={rowValue}
        getKeywords={rowKeywords}
        isDisabled={(row) => row.kind === 'attach' && !isAttachmentSupported}
        shouldCloseOnSelect={(value) => {
          const row = rowFor(value);
          if (row?.kind === 'kernel') {
            return row.row.unavailable === undefined;
          }
          return row?.kind === 'location' ? isReadyOption(row.option) : true;
        }}
        renderLabel={(row) => (
          <AddMenuRowLabel
            row={row}
            isAttachmentSupported={isAttachmentSupported}
            kernelPreference={preference}
            location={ready?.selectedOption}
            permissionMode={permission?.current.value}
          />
        )}
        onSelect={select}
        onOpenChange={(isOpen) => {
          /* A selection closes without `onClose`, so each opening starts with no focus owner left from the last. */
          if (isOpen) {
            isFocusMoved.current = false;
            isEditorRefocused.current = false;
          }
        }}
        onClose={() => {
          if (!isFocusMoved.current) {
            focusEditor();
          }
          isFocusMoved.current = false;
        }}
      >
        <TooltipTrigger asChild>
          <Button {...chatComposerAddTriggerProps} aria-label={chatComposerAddMenuTitle}>
            <Plus className='size-4' aria-hidden='true' />
          </Button>
        </TooltipTrigger>
      </ComboBoxResponsive>
      {/* The same words as its name (I6, OP32). */}
      <TooltipContent>{chatComposerAddMenuTitle}</TooltipContent>
    </Tooltip>
  );
}

/** Where the composer creates nothing, the location actions have no location to act on. */
const noLocation: ProjectCreationLocationState = {
  phase: 'loading',
  hasWebAccessCapability: true,
  shouldShowPicker: true,
  options: [],
  canCreate: false,
};

function AddMenuRowLabel({
  row,
  isAttachmentSupported,
  kernelPreference,
  location,
  permissionMode,
}: {
  readonly row: AddMenuRow;
  readonly isAttachmentSupported: boolean;
  readonly kernelPreference: string;
  readonly location: ProjectCreationLocationOption | undefined;
  readonly permissionMode: string | undefined;
}): React.JSX.Element {
  switch (row.kind) {
    case 'camera': {
      return (
        <span className='flex items-center gap-2'>
          <Camera aria-hidden='true' />
          Camera
        </span>
      );
    }
    case 'mode': {
      const { icon: Icon, tone, name, description, value } = row.option;
      return (
        <span className='flex w-full min-w-0 items-start gap-2'>
          <Icon aria-hidden='true' className={cn('mt-0.5', tone)} />
          <span className='flex min-w-0 flex-1 flex-col'>
            <span>{name}</span>
            {description ? <span className='text-xs text-muted-foreground'>{description}</span> : null}
          </span>
          {value === permissionMode ? <Check aria-hidden='true' className='mt-0.5' /> : null}
        </span>
      );
    }
    case 'attach': {
      return (
        <span className='flex items-start gap-2'>
          <Paperclip aria-hidden='true' className='mt-0.5' />
          <span className='flex flex-col'>
            Attach image or PDF
            {isAttachmentSupported ? null : (
              <span className='text-xs text-muted-foreground'>This model can&apos;t read images or PDFs</span>
            )}
          </span>
        </span>
      );
    }
    case 'context': {
      return (
        <span className='flex w-full items-center gap-2'>
          <AtSign aria-hidden='true' />
          Add context
          <KeyShortcut className='ml-auto pointer-coarse:hidden'>@</KeyShortcut>
        </span>
      );
    }
    case 'kernel': {
      return <KernelRow row={row.row} isSelected={row.row.id === kernelPreference} />;
    }
    case 'location': {
      return (
        <ProjectLocationOptionRow
          option={row.option}
          isSelected={location !== undefined && projectCreationLocationsEqual(row.option.location, location.location)}
        />
      );
    }
    case 'location-action': {
      const Icon = row.icon;
      return (
        <span className='flex items-center gap-2'>
          <Icon aria-hidden='true' />
          {row.label}
        </span>
      );
    }
  }
}
