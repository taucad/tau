import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Loader } from '@taucad/ui/components/loader';
import { useSelector } from '@xstate/react';
import {
  AtSign,
  Box,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  EyeOff,
  FileBox,
  Focus,
  PanelRightClose,
  PanelRightOpen,
  Target,
} from 'lucide-react';
import { CloseIcon } from '@taucad/ui/components/close-icon';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import type { GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from '@taucad/ui/components/breadcrumb';
import { Button } from '@taucad/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@taucad/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { FormatBadge } from '@taucad/ui/components/format-badge';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { Skeleton } from '@taucad/ui/components/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { MaterialSwatch } from '@taucad/viewer/cad/material-swatch';
import { PartPreviewImage } from '@taucad/viewer/cad/part-preview-image';
import { PartPropertiesPanel } from '@taucad/viewer/cad/part-properties-panel';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import { getModelInteractionUnitState } from '@taucad/viewer/machines/model-interaction.machine';
import type { modelInteractionMachine } from '@taucad/viewer/machines/model-interaction.machine';
import type { ActorRefFrom } from 'xstate';
import { buildGeometryComponentReference } from '@taucad/viewer/graphics/metadata/geometry-component-reference';
import { createModelComponentGraphicsActions } from '#component-menu/component-actions.js';
import type {
  ModelComponentActionTarget,
  ModelComponentHostActions,
  ModelComponentPreviewRequest,
} from '#component-menu/component-actions.js';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import { isPreviewablePart } from '#model/visible-components.js';

type ModelInteractionRef = ActorRefFrom<typeof modelInteractionMachine>;

/**
 * What a part gallery asks its host's preview hook for: the shown part and its neighbours in the model's parts.
 *
 * @public
 */
export type PartGalleryPreviewRequest = Readonly<{
  graphicsRef: GraphicsRef;
  unitId: string;
  /** The model's previewable parts, in the Model pane's order. */
  parts: readonly GeometryComponentNode[];
  /** The shown part's position in `parts`. */
  index: number;
}>;

/**
 * The previews a host's hook renders for a part gallery, and how to render one again.
 *
 * @public
 */
export type PartGalleryPreviews = Readonly<{
  previews: ReadonlyMap<string, PartThumbnailState>;
  retry: (componentId: string) => void;
}>;

/**
 * The side panel id of a host's chat: "Add to chat" opens it and keeps the gallery open.
 *
 * @public
 */
export const chatPanelId = 'chat';

/**
 * A side panel's id: a host's chat, or the part's Properties, which the gallery adds itself.
 *
 * @public
 */
export type PartGallerySidePanelId = typeof chatPanelId | 'properties';

/** The side panel id of the part's Properties, which every gallery shows first and opens on. */
const propertiesPanelId: PartGallerySidePanelId = 'properties';

/**
 * A host panel in the gallery's side panel, such as its chat. The part's Properties come first and are the default; the host's panels follow.
 *
 * @public
 */
export type PartGallerySidePanel = Readonly<{
  /** Stable id; a host's chat uses {@link chatPanelId}. */
  id: PartGallerySidePanelId;
  /** The panel's name in the side panel's picker and toggle. */
  label: string;
  /** The panel's body, which fills the side panel below its header and owns its own scrolling. */
  render: () => React.ReactNode;
}>;

/**
 * Props for {@link PartGallery}.
 *
 * @public
 */
export type PartGalleryProps = Readonly<{
  /** Which part the gallery opens on, and where focus returns when it closes. */
  request: ModelComponentPreviewRequest;
  /** The host's part verbs: "Reveal in model tree" and "Add to chat" show only when the host has them. */
  actions: ModelComponentHostActions;
  /**
   * A hook that renders the shown part and its neighbours. The gallery calls it on every render, so it must stay the
   * same hook while the gallery is open.
   */
  usePreviews: (request: PartGalleryPreviewRequest) => PartGalleryPreviews;
  /** The host's side panels, shown after Properties, which is the default. A chat uses {@link chatPanelId}. */
  sidePanels?: readonly PartGallerySidePanel[];
  onClose: () => void;
}>;

const noSidePanels: readonly PartGallerySidePanel[] = [];

/** Previewable parts in the Model pane's preorder, hidden parts included. */
function previewableParts(manifest: GeometryComponentManifest): GeometryComponentNode[] {
  const parts: GeometryComponentNode[] = [];
  const pending = [...(manifest.nodesById[manifest.rootId]?.childIds ?? [])].reverse();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const node = manifest.nodesById[id];
    if (!node) {
      continue;
    }
    if (isPreviewablePart(node)) {
      parts.push(node);
    }
    pending.push(...[...node.childIds].reverse());
  }
  return parts;
}

/**
 * The part gallery, shared by the Tau app and the agent plugin viewer, built to the Preview Surface Policy: one part's
 * render in a large inset sheet, a header with its format, a part picker, its place in the model, its position and
 * every control, and a side panel with the part's Properties and the host's panels (its chat). The arrow keys move
 * between parts, `I` toggles the side panel, and Escape or a click in the margin closes it.
 * The host owns when it is open (one per workspace), its part verbs and its preview renderer.
 *
 * @param props - The part to open on, the host's verbs and preview hook, and what closing does.
 * @returns The gallery dialog, or nothing until the unit's model interaction is ready.
 * @public
 */
export function PartGallery({
  request,
  actions,
  usePreviews,
  sidePanels,
  onClose,
}: PartGalleryProps): React.JSX.Element | undefined {
  const modelRef = useSelector(
    request.graphicsRef,
    (state) => state.context.modelInteractionRef as ModelInteractionRef | undefined,
  );
  return modelRef ? (
    <PartGalleryDialog
      request={request}
      modelRef={modelRef}
      actions={actions}
      usePreviews={usePreviews}
      sidePanels={sidePanels}
      onClose={onClose}
    />
  ) : undefined;
}

function PartGalleryDialog({
  request,
  modelRef,
  actions,
  usePreviews,
  sidePanels = noSidePanels,
  onClose,
}: PartGalleryProps & { readonly modelRef: ModelInteractionRef }): React.JSX.Element | undefined {
  const { graphicsRef, unitId, source } = request;
  const unit = useSelector(modelRef, (state) => getModelInteractionUnitState(state.context, unitId));
  const { manifest } = unit;
  const parts = useMemo(() => (manifest ? previewableParts(manifest) : []), [manifest]);
  const [componentId, setComponentId] = useState(request.componentId);
  const index = parts.findIndex((part) => part.id === componentId);
  const part = parts[index];

  const close = useCallback(() => {
    onClose();
    const { origin } = request;
    requestAnimationFrame(() => {
      if (origin?.isConnected) {
        origin.focus();
      }
    });
  }, [onClose, request]);
  const show = useCallback(
    (id: string) => {
      setComponentId(id);
      graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: id, source });
    },
    [graphicsRef, source, unitId],
  );
  const move = useCallback(
    (offset: number) => {
      if (index !== -1 && parts.length > 1) {
        show(parts[(index + offset + parts.length) % parts.length]!.id);
      }
    },
    [index, parts, show],
  );

  useEffect(() => {
    graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: request.componentId, source });
  }, [graphicsRef, request.componentId, source, unitId]);
  useEffect(() => {
    // The part left the model: nothing to show.
    if (manifest && !part) {
      close();
    }
  }, [close, manifest, part]);

  const keybindingOptions = { scope: 'global', ignoreInputs: true, repeat: true } as const;
  useKeybinding(
    { key: 'ArrowLeft' },
    () => {
      move(-1);
    },
    keybindingOptions,
  );
  useKeybinding(
    { key: 'ArrowRight' },
    () => {
      move(1);
    },
    keybindingOptions,
  );

  const { previews, retry } = usePreviews({ graphicsRef, unitId, parts, index });

  if (!part || !manifest) {
    return undefined;
  }
  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          close();
        }
      }}
    >
      <PartSheet
        manifest={manifest}
        part={part}
        parts={parts}
        index={index}
        previews={previews}
        host={actions}
        target={{
          manifest,
          node: part,
          graphicsRef,
          unitId,
          source,
          isIsolated: unit.isolatedComponentIds.includes(part.id),
        }}
        isHidden={unit.hiddenComponentIds.includes(part.id)}
        sidePanels={sidePanels}
        onShow={show}
        onMove={move}
        onRetry={retry}
        onClose={close}
      />
    </Dialog>
  );
}

/** The gallery's verbs for one part: the host's, where it has them, and the graphics actor's. */
function galleryActions(
  host: ModelComponentHostActions,
  target: ModelComponentActionTarget,
): ReturnType<typeof createModelComponentGraphicsActions> &
  Readonly<{
    addToChat: (() => void) | undefined;
    revealInExplorer: (() => void) | undefined;
    revealComponent: ((componentId: string) => void) | undefined;
  }> {
  const { addToChat, revealInExplorer } = host;
  const { manifest, node } = target;
  const reveal =
    revealInExplorer === undefined
      ? undefined
      : (componentId: string): void => {
          const revealed = manifest.nodesById[componentId];
          if (revealed) {
            revealInExplorer({ ...target, node: revealed });
          }
        };
  return {
    ...createModelComponentGraphicsActions(target),
    addToChat:
      addToChat === undefined
        ? undefined
        : () => {
            const reference = buildGeometryComponentReference(manifest, node);
            if (reference) {
              addToChat(reference, target);
            }
          },
    revealInExplorer:
      reveal === undefined
        ? undefined
        : () => {
            reveal(node.id);
          },
    revealComponent: reveal,
  };
}

function ancestorsOf(manifest: GeometryComponentManifest, node: GeometryComponentNode): GeometryComponentNode[] {
  const ancestors: GeometryComponentNode[] = [];
  for (let id = node.parentId; id !== undefined && id !== manifest.rootId; id = manifest.nodesById[id]?.parentId) {
    const ancestor = manifest.nodesById[id];
    if (!ancestor) {
      break;
    }
    ancestors.unshift(ancestor);
  }
  return ancestors;
}

/** A header icon button whose tooltip names it and, when it has one, its key. */
function SheetIconButton({
  label,
  shortcut,
  children,
  ...properties
}: React.ComponentProps<typeof Button> & {
  readonly label: string;
  readonly shortcut?: string;
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size='icon-dense' variant='ghost' aria-label={label} {...properties}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent className='flex items-center gap-2'>
        {label}
        {shortcut ? <KeyShortcut>{shortcut}</KeyShortcut> : undefined}
      </TooltipContent>
    </Tooltip>
  );
}

/** The bar every pane of the viewer opens with: one height, one rule, so the main and side headers read as one row. */
const barClassName = 'flex h-12 shrink-0 items-center gap-2 border-b px-3';

// A faint dot grid, so a transparent render sits on a surface rather than floating over the page.
const stageClassName =
  'relative min-h-0 min-w-0 flex-1 bg-muted bg-[radial-gradient(var(--color-border)_0.5px,transparent_0.5px)] bg-size-[1rem_1rem]';

/** The side panel's key: it toggles the panel, as the header's panel button does (Preview Surface Policy Rule 6). */
const sidePanelKey = 'i';

/** The side panel a viewer last showed, so the next open lands where the person left it. */
let lastSidePanel: { isOpen: boolean; id: PartGallerySidePanelId | undefined } = { isOpen: true, id: undefined };

/** The source file's extension, the part's format badge; `part` when the source names none. */
function sourceExtension(sourceFile: string | undefined): string {
  const name = sourceFile?.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : 'part';
}

/**
 * The preview viewer (Preview Surface Policy): a large sheet inset from the window, whose margin closes it. One header
 * row carries the part's identity at the start (format badge, part picker, place in the model) and its controls at the
 * end (position, previous and next, download, more, side panel, close); the render fills the stage below; a side panel
 * on the end edge shows the part's Properties first, then the host's panels (its chat).
 */
function PartSheet({
  manifest,
  part,
  parts,
  index,
  previews,
  host,
  target,
  isHidden,
  sidePanels,
  onShow,
  onMove,
  onRetry,
  onClose,
}: {
  readonly manifest: GeometryComponentManifest;
  readonly part: GeometryComponentNode;
  readonly parts: readonly GeometryComponentNode[];
  readonly index: number;
  readonly previews: ReadonlyMap<string, PartThumbnailState>;
  readonly host: ModelComponentHostActions;
  readonly target: ModelComponentActionTarget;
  readonly isHidden: boolean;
  readonly sidePanels: readonly PartGallerySidePanel[];
  readonly onShow: (id: string) => void;
  readonly onMove: (offset: number) => void;
  readonly onRetry: (id: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const actions = galleryActions(host, target);
  const preview = previews.get(part.id);
  const imageUrl = usePreviewUrl(preview?.bytes);
  const isRendering = !preview?.bytes && preview?.status !== 'failed';
  const isFailed = preview?.status === 'failed' && !preview.bytes;
  const hasSiblings = parts.length > 1;
  const ancestors = ancestorsOf(manifest, part);
  const extension = sourceExtension(manifest.sourceFile);

  const panels = useMemo<readonly PartGallerySidePanel[]>(
    () => [
      {
        id: propertiesPanelId,
        label: 'Properties',
        render: () => <PartPropertiesPanel node={part} entryPath={manifest.sourceFile} isIdentityHidden />,
      },
      ...sidePanels,
    ],
    [manifest.sourceFile, part, sidePanels],
  );
  const [isPanelOpen, setIsPanelOpen] = useState(lastSidePanel.isOpen);
  const [panelId, setPanelId] = useState(lastSidePanel.id);
  const panel = panels.find((candidate) => candidate.id === panelId) ?? panels[0]!;
  useEffect(() => {
    // Only a panel the person chose is remembered; until then the host's first panel leads.
    lastSidePanel = { isOpen: isPanelOpen, id: panelId };
  }, [isPanelOpen, panelId]);
  const togglePanel = useCallback(() => {
    setIsPanelOpen((isOpen) => !isOpen);
  }, []);
  useKeybinding({ key: sidePanelKey }, togglePanel, { scope: 'global', ignoreInputs: true });

  // A verb that acts on the viewer or the Explorer behind the sheet makes way for it.
  const andClose = (action: () => void) => () => {
    action();
    onClose();
  };
  // A host that shows its chat beside the render takes the part there and keeps the sheet open.
  const chatPanel = sidePanels.find((candidate) => candidate.id === chatPanelId);
  const { addToChat } = actions;
  const addPartToChat =
    addToChat === undefined
      ? undefined
      : chatPanel
        ? () => {
            setPanelId(chatPanel.id);
            setIsPanelOpen(true);
            // The chat's composer mounts with the panel; it takes the reference once it is there.
            requestAnimationFrame(() => {
              addToChat();
            });
          }
        : andClose(addToChat);

  const closeButton = (
    <SheetIconButton label='Close preview' shortcut='Esc' onClick={onClose}>
      <CloseIcon />
    </SheetIconButton>
  );

  return (
    <DialogContent
      scroll='contained'
      aria-describedby={undefined}
      // The margin around the sheet is the overlay: a click there closes it, and it reads darker than a plain dialog's.
      overlayClassName='bg-black/60'
      // Focus the sheet, not its first control: a focused header button would open its tooltip unasked,
      // and that tooltip would take the first Escape.
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        (event.currentTarget as HTMLElement | undefined)?.focus();
      }}
      // The gallery returns focus to its opener itself.
      onCloseAutoFocus={(event) => {
        event.preventDefault();
      }}
      className={cn(
        // Large and inset: a fixed margin on every side, wider on a wide window, never a fixed width.
        '@container/sheet inset-3 flex w-auto max-w-none translate-x-0 translate-y-0 flex-row gap-0 overflow-hidden rounded-xl p-0 outline-none sm:inset-6 sm:max-w-none lg:inset-x-10 lg:inset-y-8',
        // The shared close control is replaced by the header's, in the sheet's top inline-end corner.
        '*:data-[slot=dialog-close]:hidden',
      )}
    >
      {/* A container query cannot read its own container: the row that stacks in a narrow sheet is this one. */}
      <div className='flex min-h-0 min-w-0 flex-1 flex-row @max-[48rem]/sheet:flex-col'>
        <section aria-label='Preview' className='flex min-h-0 min-w-0 flex-1 flex-col'>
          <header className={barClassName}>
            <DialogTitle className='sr-only'>{part.name}</DialogTitle>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className='flex shrink-0'>
                  <FormatBadge extension={extension} className='size-5' />
                </span>
              </TooltipTrigger>
              <TooltipContent>{manifest.sourceFile ? `Defined in ${manifest.sourceFile}` : 'Part'}</TooltipContent>
            </Tooltip>
            <PartPicker parts={parts} index={index} previews={previews} onShow={onShow} />
            <PlaceInModel
              ancestors={ancestors}
              onReveal={(id) => {
                andClose(() => {
                  actions.revealComponent?.(id);
                })();
              }}
            />
            <div className='ml-auto flex shrink-0 items-center gap-0.5'>
              {hasSiblings ? (
                <PartPosition part={part} index={index} count={parts.length} onMove={onMove} />
              ) : undefined}
              {imageUrl ? (
                <SheetIconButton asChild label={`Download ${part.name}`}>
                  <a download={`${part.name}.webp`} href={imageUrl}>
                    <Download />
                  </a>
                </SheetIconButton>
              ) : undefined}
              <PartActionsMenu
                part={part}
                actions={actions}
                isIsolated={target.isIsolated}
                addToChatLabel={host.addToChatLabel}
                onAddToChat={addPartToChat}
                andClose={andClose}
              />
              <SheetIconButton
                label={isPanelOpen ? `Hide ${panel.label}` : `Show ${panel.label}`}
                shortcut={sidePanelKey.toUpperCase()}
                aria-pressed={isPanelOpen}
                onClick={togglePanel}
              >
                {isPanelOpen ? <PanelRightClose /> : <PanelRightOpen />}
              </SheetIconButton>
              {isPanelOpen ? undefined : closeButton}
            </div>
          </header>
          <div className={stageClassName}>
            <div className='absolute inset-6 flex items-center justify-center'>
              {imageUrl ? (
                <img
                  src={imageUrl}
                  alt={`Rendered ${part.name}`}
                  className={cn('max-h-full max-w-full object-contain', isHidden && 'opacity-45')}
                />
              ) : isFailed ? (
                <Box aria-hidden='true' className='size-12 text-muted-foreground' />
              ) : (
                <Skeleton aria-hidden='true' className='aspect-4/3 h-3/5 max-w-full rounded-md bg-border/50' />
              )}
            </div>
            <StageStatus
              isRendering={isRendering}
              isFailed={isFailed}
              isHidden={isHidden}
              onRetry={() => {
                onRetry(part.id);
              }}
              onShow={actions.showComponent}
            />
          </div>
        </section>
        {isPanelOpen ? (
          <SidePanel panels={panels} panel={panel} onChoose={setPanelId}>
            {closeButton}
          </SidePanel>
        ) : undefined}
      </div>
    </DialogContent>
  );
}

/**
 * The header's More menu: every part verb that leaves the sheet, then the chat's.
 *
 * @param props - The shown part, its verbs, whether it is isolated, and the chat verb with its host label.
 * @returns The menu and its trigger.
 */
function PartActionsMenu({
  part,
  actions,
  isIsolated,
  addToChatLabel,
  onAddToChat,
  andClose,
}: {
  readonly part: GeometryComponentNode;
  readonly actions: ReturnType<typeof galleryActions>;
  readonly isIsolated: boolean;
  readonly addToChatLabel: string | undefined;
  readonly onAddToChat: (() => void) | undefined;
  readonly andClose: (action: () => void) => () => void;
}): React.JSX.Element {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button size='icon-dense' variant='ghost' aria-label={`More actions for ${part.name}`}>
              <MoreIcon />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>More actions</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align='end'>
        {actions.revealInExplorer ? (
          <DropdownMenuItem onSelect={andClose(actions.revealInExplorer)}>
            <FileBox aria-hidden='true' />
            Reveal in model tree
          </DropdownMenuItem>
        ) : undefined}
        <DropdownMenuItem onSelect={andClose(actions.focusComponent)}>
          <Focus aria-hidden='true' />
          Focus on part
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={andClose(actions.toggleIsolation)}>
          <Target aria-hidden='true' />
          {isIsolated ? 'Remove isolation' : 'Isolate'}
        </DropdownMenuItem>
        {onAddToChat ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onAddToChat}>
              <AtSign aria-hidden='true' />
              {addToChatLabel ?? 'Add to chat'}
            </DropdownMenuItem>
          </>
        ) : undefined}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The part's place in the model, beside its name: each assembly above it, muted, and revealed in the model tree on a
 * click. The model root is the Explorer's file row, not a crumb.
 *
 * @param props - The part's ancestors, outermost first, and what revealing one does.
 * @returns The crumbs, or nothing for a part at the model's top level.
 */
function PlaceInModel({
  ancestors,
  onReveal,
}: {
  readonly ancestors: readonly GeometryComponentNode[];
  readonly onReveal: (id: string) => void;
}): React.JSX.Element | undefined {
  if (ancestors.length === 0) {
    return undefined;
  }
  return (
    <Breadcrumb aria-label='Place in the model' className='min-w-0 shrink @max-[40rem]/sheet:hidden'>
      <BreadcrumbList className='flex-nowrap gap-1 text-xs sm:gap-1'>
        {ancestors.map((ancestor, position) => (
          <Fragment key={ancestor.id}>
            {position > 0 ? <BreadcrumbSeparator /> : undefined}
            <BreadcrumbItem className='min-w-0'>
              <BreadcrumbLink asChild>
                <Button
                  type='button'
                  variant='ghost'
                  size='inline'
                  className='min-w-0 text-muted-foreground'
                  onClick={() => {
                    onReveal(ancestor.id);
                  }}
                >
                  <span className='truncate'>{ancestor.name}</span>
                </Button>
              </BreadcrumbLink>
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/**
 * Where the shown part sits among the model's parts, "2 of 10", with the previous and next controls.
 *
 * @param props - The shown part, its position, the number of parts, and how to move.
 * @returns The position and its controls.
 */
function PartPosition({
  part,
  index,
  count,
  onMove,
}: {
  readonly part: GeometryComponentNode;
  readonly index: number;
  readonly count: number;
  readonly onMove: (offset: number) => void;
}): React.JSX.Element {
  return (
    <>
      <span
        role='status'
        aria-label='Shown part'
        className='mr-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums'
      >
        <span className='sr-only'>{part.name}, Part </span>
        {index + 1} of {count}
      </span>
      <SheetIconButton
        label='Previous part'
        shortcut='←'
        onClick={() => {
          onMove(-1);
        }}
      >
        <ChevronLeft />
      </SheetIconButton>
      <SheetIconButton
        label='Next part'
        shortcut='→'
        onClick={() => {
          onMove(1);
        }}
      >
        <ChevronRight />
      </SheetIconButton>
    </>
  );
}

/**
 * The sheet's side panel on its inline-end edge, below the main header's row: a picker of its panels (or the one
 * panel's name), the sheet's close control at the end, and the chosen panel's body.
 *
 * @param props - Every panel, the shown one, how to choose another, and the sheet's close control.
 * @returns The side panel.
 */
function SidePanel({
  panels,
  panel,
  onChoose,
  children,
}: {
  readonly panels: readonly PartGallerySidePanel[];
  readonly panel: PartGallerySidePanel;
  readonly onChoose: (id: PartGallerySidePanelId) => void;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <aside
      aria-label={panel.label}
      className='flex w-[clamp(20rem,32%,28rem)] shrink-0 flex-col border-l @max-[48rem]/sheet:h-1/2 @max-[48rem]/sheet:w-full @max-[48rem]/sheet:border-t @max-[48rem]/sheet:border-l-0'
    >
      <div className={barClassName}>
        {panels.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='ghost' size='sm' glyph='sm' className='-ml-1.5 font-medium'>
                {panel.label}
                <ChevronDown aria-hidden='true' className='text-muted-foreground' />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='start'>
              <DropdownMenuRadioGroup
                value={panel.id}
                onValueChange={(value) => {
                  const chosen = panels.find((candidate) => candidate.id === value);
                  if (chosen) {
                    onChoose(chosen.id);
                  }
                }}
              >
                {panels.map((candidate) => (
                  <DropdownMenuRadioItem key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <h2 className='text-sm font-medium'>{panel.label}</h2>
        )}
        <div className='ml-auto flex items-center'>{children}</div>
      </div>
      <div className={cn('min-h-0 flex-1', panel.id === propertiesPanelId ? 'overflow-auto' : 'flex flex-col')}>
        {panel.render()}
      </div>
    </aside>
  );
}

/**
 * The header's part picker, the gallery's counterpart of a file viewer's version picker: the shown part's name, and a
 * menu of every previewable part in the model with its render, the shown one checked.
 * ponytail: renders every part's row; virtualize when models with thousands of parts reach the gallery.
 */
function PartPicker({
  parts,
  index,
  previews,
  onShow,
}: {
  readonly parts: readonly GeometryComponentNode[];
  readonly index: number;
  readonly previews: ReadonlyMap<string, PartThumbnailState>;
  readonly onShow: (id: string) => void;
}): React.JSX.Element {
  const part = parts[index]!;
  if (parts.length < 2) {
    return <span className='min-w-0 truncate text-sm font-medium'>{part.name}</span>;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant='ghost'
          size='sm'
          glyph='sm'
          aria-label={`${part.name}, choose a part`}
          className='-ml-1 min-w-0 shrink font-medium'
        >
          <span className='truncate'>{part.name}</span>
          <ChevronDown aria-hidden='true' className='shrink-0 text-muted-foreground' />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start' aria-label='Parts in this model' className='max-h-80 w-64 overflow-y-auto'>
        <DropdownMenuRadioGroup value={part.id} onValueChange={onShow}>
          {parts.map((node) => {
            const bytes = previews.get(node.id)?.bytes;
            const materials = node.appearance?.materials ?? [];
            return (
              <DropdownMenuRadioItem key={node.id} value={node.id} className='gap-2'>
                <span className='flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-xs bg-muted'>
                  {bytes ? (
                    <PartPreviewImage bytes={bytes} className='size-full object-contain p-0.5' />
                  ) : materials.length > 0 ? (
                    <MaterialSwatch materials={materials} />
                  ) : (
                    <Box aria-hidden='true' className='size-3.5' />
                  )}
                </span>
                <span className='truncate'>{node.name}</span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the stage cannot show yet, or why the part looks faded, with the action that resolves it. */
function StageStatus({
  isRendering,
  isFailed,
  isHidden,
  onRetry,
  onShow,
}: {
  readonly isRendering: boolean;
  readonly isFailed: boolean;
  readonly isHidden: boolean;
  readonly onRetry: () => void;
  readonly onShow: () => void;
}): React.JSX.Element | undefined {
  if (!isRendering && !isFailed && !isHidden) {
    return undefined;
  }
  return (
    <div className='absolute top-3 left-3 flex flex-wrap items-center gap-2 rounded-md bg-background/90 px-2 py-1 text-xs text-muted-foreground shadow-xs'>
      {isRendering ? (
        <span role='status' aria-busy='true' className='flex items-center gap-1.5'>
          <Loader className='size-3.5' />
          Rendering preview
        </span>
      ) : undefined}
      {isFailed ? (
        <>
          <span role='alert' className='flex items-center gap-1.5'>
            <CircleAlert aria-hidden='true' className='size-3.5' />
            Preview unavailable
          </span>
          <Button size='xs' variant='outline' onClick={onRetry}>
            Retry
          </Button>
        </>
      ) : undefined}
      {isHidden ? (
        <>
          <span role='status' className='flex items-center gap-1.5'>
            <EyeOff aria-hidden='true' className='size-3.5' />
            Hidden in the viewer
          </span>
          <Button size='xs' variant='outline' onClick={onShow}>
            Show
          </Button>
        </>
      ) : undefined}
    </div>
  );
}

/** Own one object URL for the shown preview's bytes. */
function usePreviewUrl(bytes: Uint8Array<ArrayBuffer> | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!bytes) {
      // oxlint-disable-next-line react/set-state-in-effect -- Object URL lifecycle is owned by this effect.
      setUrl(undefined);
      return undefined;
    }
    const next = URL.createObjectURL(new Blob([bytes], { type: 'image/webp' }));
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
    };
  }, [bytes]);
  return url;
}
