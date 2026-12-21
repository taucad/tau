import { memo, useId } from 'react';
import { Box, Eye, EyeOff, Target } from 'lucide-react';
import type { GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';
import { Button, buttonVariants } from '@taucad/ui/components/button';
import { useControlSurface } from '@taucad/ui/components/control-surface';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { ContextMenu, ContextMenuTrigger } from '@taucad/ui/components/context-menu';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { MaterialSwatch } from '@taucad/viewer/cad/material-swatch';
import { PartPreviewFrame } from '@taucad/viewer/cad/part-preview-image';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import { useWorkbenchPanesHost } from '#host/workbench-host.jsx';
import { isPreviewablePart } from '#model/visible-components.js';

/**
 * The left inset of a component row at a tree depth.
 *
 * @internal
 * @returns The inset in pixels.
 */
export function getComponentRowPaddingLeft({
  depth,
  rootDepth,
}: {
  readonly depth: number;
  readonly rootDepth: number;
}): number {
  return 8 + Math.max(0, depth - rootDepth - 1) * 12;
}

function getVisibilityAction({
  isHidden,
  nodeName,
  unitId,
  componentId,
}: {
  readonly isHidden: boolean;
  readonly nodeName: string;
  readonly unitId: string;
  readonly componentId: string;
}) {
  if (isHidden) {
    return {
      Icon: EyeOff,
      ariaLabel: `Show ${nodeName}`,
      event: { type: 'showModelComponent', unitId, componentId, source: 'explorer' } as const,
      tooltip: 'Show part',
    };
  }

  return {
    Icon: Eye,
    ariaLabel: `Hide ${nodeName}`,
    event: { type: 'hideModelComponent', unitId, componentId, source: 'explorer' } as const,
    tooltip: 'Hide part',
  };
}

function getIsolationAction({
  isIsolated,
  nodeName,
  unitId,
  componentId,
}: {
  readonly isIsolated: boolean;
  readonly nodeName: string;
  readonly unitId: string;
  readonly componentId: string;
}) {
  if (isIsolated) {
    return {
      ariaLabel: `Remove isolation for ${nodeName}`,
      className: 'bg-muted-foreground/15 text-foreground',
      event: { type: 'clearModelComponentIsolation', unitId, source: 'explorer' } as const,
      pressed: true,
      tooltip: 'Remove isolation',
    };
  }

  return {
    ariaLabel: `Isolate ${nodeName}`,
    className: undefined,
    event: { type: 'isolateModelComponent', unitId, componentId, source: 'explorer' } as const,
    pressed: false,
    tooltip: 'Isolate part',
  };
}

/**
 * One component row of the Model tree: preview, name, visibility, isolation and the host's component menu.
 *
 * @internal
 */
// oxlint-disable-next-line complexity -- one row's lit, hover, preview and menu states, moved from the app as is
export const ComponentRow = memo(function ComponentRow({
  manifest,
  node,
  query = '',
  graphicsRef,
  unitId,
  rootDepth,
  hoveredComponentId,
  isSelected,
  isHidden,
  isIsolated,
  isFocused,
  hasHiddenComponents = false,
  hasOpacityOverrides = false,
  opacity,
  activeRowId,
  onRowFocus,
  preview,
  onRetryPreview,
  onPreviewDecodeError,
  onPreviewDecoded,
}: {
  readonly manifest: GeometryComponentManifest;
  readonly node: GeometryComponentNode;
  readonly query?: string;
  readonly graphicsRef: GraphicsRef;
  readonly unitId: string;
  readonly rootDepth: number;
  readonly hoveredComponentId: string | undefined;
  readonly isSelected: boolean;
  readonly isHidden: boolean;
  readonly isIsolated: boolean;
  readonly isFocused: boolean;
  readonly hasHiddenComponents?: boolean;
  readonly hasOpacityOverrides?: boolean;
  readonly opacity: number;
  readonly activeRowId?: string;
  readonly onRowFocus?: (id: string) => void;
  readonly preview?: PartThumbnailState;
  readonly onRetryPreview?: (id: string) => void;
  readonly onPreviewDecodeError?: (id: string, bytes: Uint8Array<ArrayBuffer>) => void;
  readonly onPreviewDecoded?: (id: string, bytes: Uint8Array<ArrayBuffer>) => void;
}): React.JSX.Element {
  const source = useWorkbenchPanesHost().model;
  const isHovered = hoveredComponentId === node.id;
  const previewStatusId = useId();
  const previewStatus =
    preview?.status === 'pending'
      ? 'Preview loading'
      : preview?.status === 'failed'
        ? 'Preview unavailable'
        : undefined;
  const normalizedQuery = query.trim().toLowerCase();
  const materialMatchName =
    normalizedQuery && !node.name.toLowerCase().includes(normalizedQuery)
      ? node.appearance?.materials?.find(
          (material) => typeof material.name === 'string' && material.name.toLowerCase().includes(normalizedQuery),
        )?.name
      : undefined;
  const visibilityAction = getVisibilityAction({ isHidden, nodeName: node.name, unitId, componentId: node.id });
  const isolationAction = getIsolationAction({ isIsolated, nodeName: node.name, unitId, componentId: node.id });
  const VisibilityIcon = visibilityAction.Icon;
  /* The sidebar row's action: 24 px with the nested-action tone (nested-action surfaces R5). */
  /* Hover reveals the actions for a mouse; touch and coarse-pointer tablets always show them (I2, D12). */
  const actionRevealClassName = cn(
    'opacity-0 focus-visible:opacity-100',
    'group-hover/part:opacity-100 group-focus-within/part:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100 pointer-coarse:opacity-100',
    (isHovered || isIsolated) && 'opacity-100',
  );
  /* The menu trigger draws the same nested action through the host's dropdown, which takes a class: 24 px, and on the
     pane's surface at phone width the 36 px circle Hide and Isolate draw beside it (Rules 2, 3). */
  const surface = useControlSurface();
  const actionButtonClassName = buttonVariants({
    variant: 'nested',
    size: 'icon-xs',
    surface,
    className: actionRevealClassName,
  });
  const guideCount = Math.max(0, node.depth - rootDepth - 1);
  const openPartGallery = source?.openPartGallery;
  const actions = source?.componentActions;
  /* Without a thumbnail renderer a part row stays compact. */
  const isPreviewRow = source?.useThumbnails !== undefined && isPreviewablePart(node);
  const swatch = node.appearance?.materials?.length ? (
    <MaterialSwatch materials={node.appearance.materials} />
  ) : (
    <Box
      aria-hidden='true'
      data-testid='component-color-icon'
      className='size-4 shrink-0'
      style={node.appearance?.color ? { fill: node.appearance.color } : undefined}
    />
  );

  const onHover = (componentId: string | undefined): void => {
    graphicsRef.send({ type: 'setHoveredModelComponent', unitId, componentId, source: 'explorer' });
  };
  const toggleSelection = (): void => {
    graphicsRef.send({
      type: 'toggleModelComponentSelection',
      unitId,
      componentId: node.id,
      source: 'explorer',
    });
  };
  const menuProps = {
    manifest,
    node,
    graphicsRef,
    unitId,
    source: 'explorer',
    isFocused,
    isIsolated,
    hasHiddenComponents,
    hasOpacityOverrides,
    opacity,
    preview,
    onRetryPreview: onRetryPreview
      ? () => {
          onRetryPreview(node.id);
        }
      : undefined,
    onPreviewDecodeError: preview?.bytes ? () => onPreviewDecodeError?.(node.id, preview.bytes!) : undefined,
    onPreviewDecoded: preview?.bytes ? () => onPreviewDecoded?.(node.id, preview.bytes!) : undefined,
  } as const;

  const row = (
    <div
      data-model-component-row=''
      data-model-component-unit-id={unitId}
      data-model-component-id={node.id}
      className={cn(
        // The sidebar row's lit states and inset: `pr-0.5` gives a 24 px action the 2 px it has above and below.
        'group/part relative flex w-full items-center justify-between rounded-md py-1 pr-0.5 pl-2 text-sm leading-5',
        // A part row leads with its 80 px preview and is exactly that tall plus its `py-1`; groups stay compact. The
        // preview is a picture, not text, so it stays 80 px under enlarged text while the name grows beside it.
        // Under a coarse pointer a compact row grows 4px so its 20px part button reaches the 24px floor (I3).
        // Its actions sit 8 px apart, so under a coarse pointer each 36 px phone circle reaches 4 px along the row and
        // 4 px above and below: 44 px targets that meet edge to edge (Rule 1); under a coarse pointer the row's `pr-1`
        // leaves the last one its 4 px inside the list, which clips at the row's edge.
        isPreviewRow
          ? 'h-[calc(80px+--spacing(2))] touch-gap-2 touch-reach-y-1 pointer-coarse:pr-1'
          : 'h-7 pointer-coarse:h-8',
        'focus-within:bg-sidebar-accent focus-within:text-sidebar-accent-foreground has-[[aria-haspopup=menu][data-state=open]]:bg-sidebar-accent',
        isSelected ? 'bg-primary/10 text-foreground' : 'text-muted-foreground',
        !isSelected && isFocused ? 'bg-sidebar-accent/70 text-foreground ring-1 ring-inset ring-primary/30' : undefined,
        !isSelected && !isFocused && isIsolated ? 'text-primary' : undefined,
        !isSelected && !isFocused ? 'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground' : undefined,
        isHovered && !isSelected ? 'text-foreground' : undefined,
        isHidden ? 'text-muted-foreground' : undefined,
      )}
      style={{ paddingLeft: `${getComponentRowPaddingLeft({ depth: node.depth, rootDepth })}px` }}
      onMouseEnter={() => {
        onHover(node.id);
      }}
      onMouseLeave={() => {
        onHover(undefined);
      }}
    >
      {Array.from({ length: guideCount }, (_, depth) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- each position represents a stable ancestor depth
          key={depth}
          aria-hidden='true'
          className={cn(
            'pointer-events-none absolute inset-y-0 w-px bg-border/60 group-hover/part:opacity-100 group-focus-within/part:opacity-100',
            isSelected || isFocused ? 'opacity-100' : 'opacity-45',
          )}
          style={{ left: `${8 + depth * 12}px` }}
        />
      ))}
      {isPreviewRow ? (
        <PartPreviewFrame
          name={node.name}
          preview={preview}
          className='size-[80px]'
          fallback={swatch}
          tabIndex={-1}
          onOpen={
            openPartGallery
              ? (origin) => {
                  openPartGallery({ graphicsRef, unitId, componentId: node.id, source: 'explorer', origin });
                }
              : undefined
          }
          onDecodeError={preview?.bytes ? () => onPreviewDecodeError?.(node.id, preview.bytes!) : undefined}
          onDecoded={preview?.bytes ? () => onPreviewDecoded?.(node.id, preview.bytes!) : undefined}
        />
      ) : undefined}
      <ButtonBase
        data-model-part-button=''
        data-model-component-id={node.id}
        tabIndex={activeRowId === undefined || activeRowId === node.id ? 0 : -1}
        /* Beside an 80 px preview the part button is a control, not the row: on a touch phone it draws the 44 px touch
           row, centred on the preview, rather than the preview's height (Rule 2); a fine pointer keeps the full row. */
        className={cn(
          'flex h-full min-w-0 flex-1 items-center gap-2 rounded-sm text-left',
          isPreviewRow && 'max-md:pointer-coarse:h-touch-row',
        )}
        // The name stays the part's (and whether it is hidden) as its preview loads and fails; the preview status is
        // the button's description, so a row is found by its name whatever its preview is doing.
        aria-label={isHidden ? `${node.name}, hidden` : node.name}
        aria-describedby={previewStatus === undefined ? undefined : previewStatusId}
        aria-pressed={isSelected}
        aria-busy={preview?.status === 'pending' || undefined}
        onClick={toggleSelection}
        onFocus={() => {
          onRowFocus?.(node.id);
        }}
        onKeyDown={(event) => {
          if (event.shiftKey && event.key === 'F10') {
            event.preventDefault();
            const rowElement = event.currentTarget.closest('[data-model-component-row]');
            if (rowElement) {
              const bounds = rowElement.getBoundingClientRect();
              rowElement.dispatchEvent(
                new MouseEvent('contextmenu', {
                  bubbles: true,
                  cancelable: true,
                  clientX: bounds.left + bounds.width / 2,
                  clientY: bounds.bottom,
                }),
              );
            }
          }
        }}
      >
        {isPreviewRow ? undefined : swatch}
        <span className='truncate'>
          <HighlightText text={node.name} searchTerm={query} />
        </span>
        {materialMatchName ? (
          <span className='truncate text-xs text-muted-foreground'>· {materialMatchName}</span>
        ) : undefined}
        {/* A hidden part is labelled, not only dimmed (PN-TREE-2). */}
        {isHidden ? <span className='shrink-0 text-xs text-muted-foreground'>Hidden</span> : undefined}
      </ButtonBase>
      {/* Hidden, so the status is read once, as the selection button's description, not again as row text. */}
      {previewStatus === undefined ? undefined : (
        <span hidden id={previewStatusId}>
          {previewStatus}
        </span>
      )}
      {/* A view that cannot hide parts, such as a board drawing, offers no Hide (charter D11). */}
      {node.capabilities.canHide ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type='button'
              variant='nested'
              size='icon-xs'
              tabIndex={-1}
              /* A hidden part keeps its Show action in view, so it can be brought back without hover. */
              className={cn(actionRevealClassName, isHidden && 'opacity-100')}
              aria-label={visibilityAction.ariaLabel}
              onClick={() => {
                graphicsRef.send(visibilityAction.event);
              }}
            >
              <VisibilityIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{visibilityAction.tooltip}</TooltipContent>
        </Tooltip>
      ) : undefined}
      {/* Nor Isolate where the view cannot isolate. */}
      {node.capabilities.canIsolate ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type='button'
              variant='nested'
              size='icon-xs'
              tabIndex={-1}
              className={cn(actionRevealClassName, isolationAction.className)}
              aria-label={isolationAction.ariaLabel}
              aria-pressed={isolationAction.pressed}
              onClick={() => {
                graphicsRef.send(isolationAction.event);
              }}
            >
              <Target />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{isolationAction.tooltip}</TooltipContent>
        </Tooltip>
      ) : undefined}
      {actions ? <actions.Dropdown {...menuProps} actionButtonClassName={actionButtonClassName} /> : undefined}
    </div>
  );

  if (!actions) {
    return row;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <actions.ContextContent {...menuProps} />
    </ContextMenu>
  );
});
