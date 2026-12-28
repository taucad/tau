import {
  AtSign,
  Eye,
  EyeOff,
  FileBox,
  Focus,
  Info,
  Maximize2,
  PanelsTopLeft,
  Rotate3d,
  RotateCcw,
  Target,
  Waypoints,
} from 'lucide-react';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { createContext, useContext } from 'react';
import type { ComponentType, ReactNode } from 'react';
import type { GeometryComponentAppearance, GeometryComponentManifest, GeometryComponentNode } from '@taucad/types';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '@taucad/ui/components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import {
  ContextMenuSliderItem,
  DropdownMenuSliderItem,
  MenuSliderItem,
  preventMenuSliderEscapeDismissal,
} from '@taucad/ui/components/menu-slider-item';
import {
  ContextMenuDisclosureItem,
  DropdownMenuDisclosureItem,
  MenuDisclosureItem,
} from '@taucad/ui/components/menu-disclosure-item';
import type { MenuDisclosureItemProperties } from '@taucad/ui/components/menu-disclosure-item';
import { MenuItemButton } from '@taucad/ui/components/menu-item-button';
import { menuSeparatorVariants } from '@taucad/ui/components/menu.variants';
import { MaterialSwatch, gltfDefaultBaseColorLabel } from '@taucad/viewer/cad/material-swatch';
import { appearanceLabel, statusOf, summaryLabel, volumeLabel, weightLabel } from '@taucad/viewer/cad/part-quantities';
import type { PartQuantity } from '@taucad/viewer/cad/part-quantities';
import type { PartThumbnailState } from '@taucad/viewer/cad/part-thumbnail-state';
import type { BoardNetId as ElectricalNetId } from '@taucad/viewer/graphics/metadata/electrical-inspect';
import { buildGeometryComponentReference } from '@taucad/viewer/graphics/metadata/geometry-component-reference';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import type { ModelComponentActionMenuProps, ModelComponentActions } from '#model/model-source.js';
import { isPreviewablePart } from '#model/visible-components.js';
import {
  createModelComponentGraphicsActions,
  findModelComponentMotionTarget,
} from '#component-menu/component-actions.js';
import type {
  ModelComponentHostActions,
  ModelComponentMenuSource,
  ModelComponentShowInView,
} from '#component-menu/component-actions.js';

/**
 * Where a part menu opens.
 *
 * @public
 */
export type ModelComponentActionMenuSource = ModelComponentMenuSource;

/**
 * What a part menu shows and acts on: one part, its unit's state, and the host verbs it may offer.
 *
 * @public
 */
export type ModelComponentActionMenuData = {
  readonly manifest: GeometryComponentManifest;
  readonly node: GeometryComponentNode;
  readonly graphicsRef: GraphicsRef;
  readonly unitId: string;
  readonly source: ModelComponentActionMenuSource;
  readonly isFocused: boolean;
  readonly isIsolated: boolean;
  readonly hasHiddenComponents: boolean;
  readonly hasOpacityOverrides: boolean;
  readonly opacity: number;
  readonly quantity?: PartQuantity;
  readonly preview?: PartThumbnailState;
  readonly onRetryPreview?: () => void;
  readonly onPreviewDecodeError?: () => void;
  readonly onPreviewDecoded?: () => void;
  /** The host's verbs. The menu leaves out "Add to chat", "Reveal in model tree", "Show motion" and "Open preview" when the matching verb is absent. */
  readonly actions?: ModelComponentHostActions;
  /** On a board, the net of the part's selected pad: the menu offers to highlight it, or to clear its highlight. */
  readonly boardNet?: Readonly<{ id: ElectricalNetId; name: string; isHighlighted: boolean }>;
};

/**
 * Props for {@link ModelComponentActionDropdown}.
 *
 * @public
 */
export type ModelComponentActionDropdownProperties = ModelComponentActionMenuData & {
  readonly actionButtonClassName: string;
  /** What the trigger shows, such as the part's name in a header; an ellipsis icon when absent. */
  readonly children?: React.ReactNode;
};

/**
 * Props for {@link ModelComponentActionContextContent}.
 *
 * @public
 */
export type ModelComponentActionContextContentProperties = ModelComponentActionMenuData & {
  readonly className?: string;
};

type ModelComponentActionDescriptor =
  | {
      readonly type: 'item';
      readonly id:
        | 'openPreview'
        | 'focus'
        | 'addToChat'
        | 'revealInExplorer'
        | 'showMotion'
        | 'highlightNet'
        | 'hide'
        | 'isolate'
        | 'showAll'
        | 'resetOpacity'
        | 'retryPreview'
        | `showInView:${string}`;
      readonly label: string;
      readonly icon: React.ReactNode;
      readonly isDisabled?: boolean;
      readonly onSelect: () => void;
    }
  | { readonly type: 'separator'; readonly id: 'primary' | 'visibility' }
  | {
      readonly type: 'slider';
      readonly id: 'opacity';
      readonly label: string;
      readonly icon: React.ReactNode;
      readonly value: number;
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly trailingAdornment: string;
      readonly onValueChange: (value: number) => void;
    };

type ModelComponentActionItemDescriptor = Extract<ModelComponentActionDescriptor, { readonly type: 'item' }>;

type ViewerModelComponentActionItemProperties = {
  readonly descriptor: ModelComponentActionItemDescriptor;
  readonly onRequestClose: () => void;
};

/**
 * The body of a part's Properties page, for a pane that shows a part's properties as a page of its ⋯ menu (the Model
 * tree in a phone drawer, which has no Properties section). Without it the menu has no Properties row.
 *
 * @public
 * @example <caption>Give the part menus below a Properties page.</caption>
 * ```tsx
 * <ModelComponentPropertiesPageContext value={(node) => <PartPropertiesPanel node={node} />}>
 *   {tree}
 * </ModelComponentPropertiesPageContext>
 * ```
 */
export const ModelComponentPropertiesPageContext = createContext<
  ((node: GeometryComponentNode) => ReactNode) | undefined
>(undefined);

/**
 * A part's menu behind its "Actions for <name>" button: a row's ellipsis, or whatever `children` the host draws.
 *
 * @param props - The part, its unit's state, the host verbs, the trigger button's class and its content.
 * @returns The trigger and its dropdown menu.
 * @public
 */
export function ModelComponentActionDropdown({
  actionButtonClassName,
  children,
  ...data
}: ModelComponentActionDropdownProperties): React.JSX.Element {
  const renderPropertiesPage = useContext(ModelComponentPropertiesPageContext);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <ButtonBase
          tabIndex={data.source === 'explorer' ? -1 : undefined}
          className={actionButtonClassName}
          aria-label={`Actions for ${data.node.name}`}
        >
          {children ?? <MoreIcon className='size-3.5' />}
        </ButtonBase>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side='right'
        align='start'
        className='min-w-56'
        onEscapeKeyDown={preventMenuSliderEscapeDismissal}
      >
        {modelComponentDropdownItems(data, renderPropertiesPage?.(data.node))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * A part's right-click menu content, drawn inside a `@taucad/ui` `ContextMenu`.
 *
 * @param props - The part, its unit's state and the host verbs.
 * @returns The context menu content.
 * @public
 */
export function ModelComponentActionContextContent({
  className,
  ...data
}: ModelComponentActionContextContentProperties): React.JSX.Element {
  return (
    <ContextMenuContent className={className ?? 'min-w-56'} onEscapeKeyDown={preventMenuSliderEscapeDismissal}>
      <ModelComponentContextMenuItems {...data} />
    </ContextMenuContent>
  );
}

/**
 * A part's dropdown rows and separators as the menu's own parts, called as a function: a phone's drawer then sees each
 * separator and parts its cards there, where a component's would sit inside one card.
 *
 * @param data - The part, its unit's state and the host verbs.
 * @param propertiesPage - The part's Properties page body, if the pane gives its menus one.
 * @returns The menu's parts.
 */
function modelComponentDropdownItems(data: ModelComponentActionMenuData, propertiesPage: ReactNode): React.JSX.Element {
  const descriptors = buildModelComponentActionDescriptors(data);

  return (
    <>
      <ModelComponentMenuHeader node={data.node} quantity={data.quantity} Row={DropdownMenuDisclosureItem} />
      {propertiesPage === undefined ? null : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Info className='size-3.5' />
            Properties
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent title='Properties'>{propertiesPage}</DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {propertiesPage === undefined ? null : <DropdownMenuSeparator />}
      {descriptors.map((descriptor) => renderDropdownActionDescriptor(descriptor))}
    </>
  );
}

function ModelComponentContextMenuItems(data: ModelComponentActionMenuData): React.JSX.Element {
  const descriptors = buildModelComponentActionDescriptors(data);

  return (
    <>
      <ModelComponentMenuHeader node={data.node} quantity={data.quantity} Row={ContextMenuDisclosureItem} />
      {descriptors.map((descriptor) => renderContextActionDescriptor(descriptor))}
    </>
  );
}

/**
 * A part's menu rows for a menu the host anchors itself, such as the viewer's coordinate-anchored menu.
 *
 * @param props - The part, its unit's state, the host verbs and how to close the menu after an item runs.
 * @returns The menu rows.
 * @public
 */
export function ModelComponentViewerMenuItems({
  onRequestClose,
  ...data
}: ModelComponentActionMenuData & {
  readonly onRequestClose: () => void;
}): React.JSX.Element {
  const descriptors = buildModelComponentActionDescriptors(data);

  return (
    <>
      <ModelComponentMenuHeader node={data.node} quantity={data.quantity} Row={MenuDisclosureItem} />
      {descriptors.map((descriptor) => renderViewerActionDescriptor(descriptor, onRequestClose))}
    </>
  );
}

type SurfaceMaterials = NonNullable<GeometryComponentAppearance['materials']>;
// oxlint-disable-next-line tau-lint/no-hardcoded-color -- This text reports the glTF format's material default; it is not a UI palette or style.

function formatMaterialValues(materials: SurfaceMaterials, factor: 'color' | 'metalness' | 'roughness'): string {
  const values = new Map<string, { explicit: number; defaulted: number }>();
  for (const material of materials) {
    const value = material[factor];
    const isUnused = factor !== 'color' && material.isUnlit;
    const label = isUnused
      ? 'Not used (unlit)'
      : value === 'unavailable'
        ? 'Unavailable'
        : String(value ?? (factor === 'color' ? gltfDefaultBaseColorLabel : 1));
    const counts = values.get(label) ?? { explicit: 0, defaulted: 0 };
    if (!isUnused && value === undefined) {
      counts.defaulted++;
    } else {
      counts.explicit++;
    }
    values.set(label, counts);
  }
  const labels = [...values].map(([value, counts]) => {
    if (counts.defaulted === 0) {
      return value;
    }
    return `${value} (${counts.explicit > 0 ? 'includes glTF default' : 'glTF default'})`;
  });
  return labels.length === 1 ? labels[0]! : `Mixed: ${labels.join(', ')}`;
}

/**
 * The menu opens on the part it acts on: a row with its name and a material swatch that discloses
 * the material factors, collapsed to keep the menu lean. The part's image lives in the gallery.
 *
 * @returns The part row and the separator under it.
 */
function ModelComponentMenuHeader({
  node,
  quantity,
  Row,
}: {
  readonly node: GeometryComponentNode;
  readonly quantity?: PartQuantity;
  readonly Row: React.ComponentType<MenuDisclosureItemProperties>;
}): React.JSX.Element {
  const materials = node.appearance?.materials;
  const facts = quantity ?? {};
  return (
    <>
      <Row
        label={<span className='font-medium'>{node.name}</span>}
        description={summaryLabel(node, facts)}
        trailing={materials?.length ? <MaterialSwatch materials={materials} /> : undefined}
      >
        <ModelComponentMaterialSummary node={node} quantity={facts} Row={Row} />
      </Row>
      <div role='separator' className={menuSeparatorVariants()} />
    </>
  );
}

/**
 * A part's appearance, material and quantities as read-only text, with its rendering factors one disclosure away.
 *
 * @param props - The part, its measured quantities and the disclosure row component.
 * @returns The inspection group.
 * @public
 */
export function ModelComponentMaterialSummary({
  node,
  quantity = {},
  Row = MenuDisclosureItem,
}: {
  readonly node: GeometryComponentNode;
  readonly quantity?: PartQuantity;
  readonly Row?: React.ComponentType<MenuDisclosureItemProperties>;
}): React.JSX.Element {
  const materials = node.appearance?.materials;
  const status = statusOf(quantity);

  return (
    <div role='group' aria-label={`Inspection for ${node.name}`}>
      <dl className='space-y-1 px-3 pt-1 pb-2 text-xs text-foreground'>
        <div className='flex justify-between gap-4'>
          <dt className='text-muted-foreground'>Appearance</dt>
          <dd className='max-w-48 text-right'>{appearanceLabel(node)}</dd>
        </div>
        <div className='flex justify-between gap-4'>
          <dt className='text-muted-foreground'>Material</dt>
          <dd>Not specified</dd>
        </div>
        <div className='flex justify-between gap-4'>
          <dt className='text-muted-foreground'>Volume</dt>
          <dd className='font-mono tabular-nums'>{volumeLabel(quantity)}</dd>
        </div>
        <div className='flex justify-between gap-4'>
          <dt className='text-muted-foreground'>Weight</dt>
          <dd className='font-mono tabular-nums'>{weightLabel(quantity)}</dd>
        </div>
      </dl>
      <p
        role={status.kind === 'failed' ? 'alert' : 'status'}
        aria-label='Measurement status'
        className='px-3 pb-2 text-xs text-muted-foreground'
      >
        {status.sentence}
      </p>
      {materials?.length ? (
        <Row label='Rendering'>
          <dl className='space-y-1 px-3 pt-1 pb-2 text-xs text-foreground'>
            <div className='flex justify-between gap-4'>
              <dt className='text-muted-foreground'>Base color</dt>
              <dd className='max-w-48 text-right font-mono wrap-break-word tabular-nums'>
                {formatMaterialValues(materials, 'color')}
              </dd>
            </div>
            <div className='flex justify-between gap-4'>
              <dt className='text-muted-foreground'>Metalness</dt>
              <dd className='max-w-48 text-right font-mono wrap-break-word tabular-nums'>
                {formatMaterialValues(materials, 'metalness')}
              </dd>
            </div>
            <div className='flex justify-between gap-4'>
              <dt className='text-muted-foreground'>Roughness</dt>
              <dd className='max-w-48 text-right font-mono wrap-break-word tabular-nums'>
                {formatMaterialValues(materials, 'roughness')}
              </dd>
            </div>
          </dl>
        </Row>
      ) : undefined}
    </div>
  );
}

/**
 * One item per other declared view of the part's file: the selection shows there, framed (charter W7).
 *
 * @param data - The menu's part.
 * @param showInView - The host's verb, if it offers one.
 * @returns The items, in the order the kernel declares its views.
 */
function buildShowInViewDescriptors(
  data: ModelComponentActionMenuData,
  showInView: ModelComponentShowInView | undefined,
): readonly ModelComponentActionDescriptor[] {
  if (showInView === undefined) {
    return [];
  }
  return showInView.views.map((view) => ({
    type: 'item',
    id: `showInView:${view.kernelView}`,
    label: `Show in ${view.title}`,
    icon: <PanelsTopLeft className='size-3.5' />,
    onSelect: () => {
      showInView.show(data, view);
    },
  }));
}

/**
 * What the menu's own view can do with the part. The views of one file share a manifest, the one loaded last, and a
 * mesh fades a part where the BRep table of the same file cannot: a view that presents the unit answers for itself.
 */
function capabilitiesInView({
  graphicsRef,
  node,
  unitId,
}: Pick<ModelComponentActionMenuData, 'graphicsRef' | 'node' | 'unitId'>): GeometryComponentNode['capabilities'] {
  const { modelInteractionUnitId, presentedManifest } = graphicsRef.getSnapshot().context;
  const own = modelInteractionUnitId === unitId ? presentedManifest?.nodesById[node.id] : undefined;
  return own?.capabilities ?? node.capabilities;
}

function buildModelComponentActionDescriptors(
  data: ModelComponentActionMenuData,
): readonly ModelComponentActionDescriptor[] {
  const actions = createModelComponentGraphicsActions(data);
  const host = data.actions ?? {};
  const { addToChat, addToChatLabel = 'Add to chat', revealInExplorer, showMotion, openPreview, showInView } = host;
  const opacityPercent = Math.round(data.opacity * 100);
  const motionTarget = findModelComponentMotionTarget(data.manifest, data.node);
  const openPreviewDescriptor: readonly ModelComponentActionDescriptor[] =
    openPreview && isPreviewablePart(data.node)
      ? [
          {
            type: 'item',
            id: 'openPreview',
            label: 'Open preview',
            icon: <Maximize2 className='size-3.5' />,
            onSelect: () => {
              openPreview({
                graphicsRef: data.graphicsRef,
                unitId: data.unitId,
                componentId: data.node.id,
                source: data.source,
                // Menu triggers are not focused on pointer open and re-render on selection, so focus
                // returns to the Explorer row's keyboard stop.
                origin:
                  data.source === 'explorer'
                    ? (document.querySelector<HTMLElement>(
                        `[data-model-part-button][data-model-component-id="${CSS.escape(data.node.id)}"]`,
                      ) ?? undefined)
                    : undefined,
              });
            },
          },
        ]
      : [];
  const addToChatDescriptor: readonly ModelComponentActionDescriptor[] = addToChat
    ? [
        {
          type: 'item',
          id: 'addToChat',
          label: addToChatLabel,
          icon: <AtSign className='size-3.5' />,
          onSelect: () => {
            const reference = buildGeometryComponentReference(data.manifest, data.node);
            if (reference) {
              addToChat(reference, data);
            }
          },
        },
      ]
    : [];
  const revealInExplorerDescriptor: readonly ModelComponentActionDescriptor[] =
    revealInExplorer && data.source === 'viewer' && data.manifest.sourceFile
      ? [
          {
            type: 'item',
            id: 'revealInExplorer',
            label: 'Reveal in model tree',
            icon: <FileBox className='size-3.5' />,
            onSelect: () => {
              revealInExplorer(data);
            },
          },
        ]
      : [];
  const retryPreviewDescriptor: readonly ModelComponentActionDescriptor[] =
    data.preview?.status === 'failed' && data.onRetryPreview
      ? [
          {
            type: 'item',
            id: 'retryPreview',
            label: 'Retry preview',
            icon: <RotateCcw className='size-3.5' />,
            onSelect: data.onRetryPreview,
          },
        ]
      : [];
  const showMotionDescriptor: readonly ModelComponentActionDescriptor[] = showMotion
    ? [
        {
          type: 'item',
          id: 'showMotion',
          label: 'Show motion',
          icon: <Rotate3d className='size-3.5' />,
          isDisabled: motionTarget === undefined,
          onSelect: () => {
            if (motionTarget !== undefined) {
              showMotion(data, motionTarget);
            }
          },
        },
      ]
    : [];

  const showInViewDescriptors = buildShowInViewDescriptors(data, showInView);
  const { boardNet } = data;
  const highlightNetDescriptor: readonly ModelComponentActionDescriptor[] =
    boardNet === undefined
      ? []
      : [
          {
            type: 'item',
            id: 'highlightNet',
            label: boardNet.isHighlighted ? `Clear highlight of ${boardNet.name}` : `Highlight net ${boardNet.name}`,
            icon: <Waypoints className='size-3.5' />,
            onSelect: () => {
              data.graphicsRef.send({
                type: 'setHighlightedModelNets',
                unitId: data.unitId,
                // The id came from the unit's own document, so the machine accepts it.
                netIds: boardNet.isHighlighted ? [] : [boardNet.id],
                source: data.source,
              });
            },
          },
        ];
  const capabilities = capabilitiesInView(data);
  // A view offers only the verbs it can carry out: a board drawing cannot focus, hide, isolate or fade a part.
  const focusDescriptor: readonly ModelComponentActionDescriptor[] = capabilities.canFocus
    ? [
        {
          type: 'item',
          id: 'focus',
          label: 'Focus on part',
          icon: <Focus className='size-3.5' />,
          isDisabled: data.isFocused,
          onSelect: actions.focusComponent,
        },
      ]
    : [];
  const hideDescriptors: readonly ModelComponentActionDescriptor[] = capabilities.canHide
    ? [
        {
          type: 'item',
          id: 'hide',
          label: 'Hide',
          icon: <EyeOff className='size-3.5' />,
          onSelect: actions.hideComponent,
        },
      ]
    : [];
  const isolateDescriptors: readonly ModelComponentActionDescriptor[] = capabilities.canIsolate
    ? [
        {
          type: 'item',
          id: 'isolate',
          label: data.isIsolated ? 'Remove isolation' : 'Isolate',
          icon: <Target className='size-3.5' />,
          onSelect: actions.toggleIsolation,
        },
      ]
    : [];
  const showAllDescriptors: readonly ModelComponentActionDescriptor[] =
    capabilities.canHide || capabilities.canIsolate
      ? [
          {
            type: 'item',
            id: 'showAll',
            label: 'Show all',
            icon: <Eye className='size-3.5' />,
            isDisabled: !data.hasHiddenComponents,
            onSelect: actions.showAll,
          },
        ]
      : [];
  const opacityDescriptors: readonly ModelComponentActionDescriptor[] = capabilities.canAdjustOpacity
    ? [
        { type: 'separator', id: 'visibility' },
        {
          type: 'slider',
          id: 'opacity',
          label: 'Opacity',
          icon: <Eye className='size-3.5' />,
          value: opacityPercent,
          min: 0,
          max: 100,
          step: 1,
          trailingAdornment: '%',
          onValueChange: actions.setOpacityPercent,
        },
        {
          type: 'item',
          id: 'resetOpacity',
          label: 'Reset opacity',
          icon: <RotateCcw className='size-3.5' />,
          isDisabled: !data.hasOpacityOverrides,
          onSelect: actions.resetAllOpacities,
        },
      ]
    : [];
  const visibilityDescriptors = [...hideDescriptors, ...isolateDescriptors, ...showAllDescriptors];

  return [
    ...openPreviewDescriptor,
    ...focusDescriptor,
    ...addToChatDescriptor,
    ...revealInExplorerDescriptor,
    ...retryPreviewDescriptor,
    ...showMotionDescriptor,
    ...showInViewDescriptors,
    ...highlightNetDescriptor,
    ...(visibilityDescriptors.length === 0 ? [] : [{ type: 'separator', id: 'primary' } as const]),
    ...visibilityDescriptors,
    ...opacityDescriptors,
  ];
}

function renderDropdownActionDescriptor(descriptor: ModelComponentActionDescriptor): React.JSX.Element {
  if (descriptor.type === 'separator') {
    return <DropdownMenuSeparator key={descriptor.id} />;
  }

  if (descriptor.type === 'slider') {
    return (
      <DropdownMenuSliderItem
        key={descriptor.id}
        value={descriptor.value}
        min={descriptor.min}
        max={descriptor.max}
        step={descriptor.step}
        trailingAdornment={descriptor.trailingAdornment}
        aria-label={descriptor.label}
        onValueChange={descriptor.onValueChange}
      >
        {descriptor.icon}
        {descriptor.label}
      </DropdownMenuSliderItem>
    );
  }

  return (
    <DropdownMenuItem key={descriptor.id} disabled={descriptor.isDisabled} onSelect={descriptor.onSelect}>
      {descriptor.icon}
      {descriptor.label}
    </DropdownMenuItem>
  );
}

function renderContextActionDescriptor(descriptor: ModelComponentActionDescriptor): React.JSX.Element {
  if (descriptor.type === 'separator') {
    return <ContextMenuSeparator key={descriptor.id} />;
  }

  if (descriptor.type === 'slider') {
    return (
      <ContextMenuSliderItem
        key={descriptor.id}
        value={descriptor.value}
        min={descriptor.min}
        max={descriptor.max}
        step={descriptor.step}
        trailingAdornment={descriptor.trailingAdornment}
        aria-label={descriptor.label}
        onValueChange={descriptor.onValueChange}
      >
        {descriptor.icon}
        {descriptor.label}
      </ContextMenuSliderItem>
    );
  }

  return (
    <ContextMenuItem key={descriptor.id} disabled={descriptor.isDisabled} onSelect={descriptor.onSelect}>
      {descriptor.icon}
      {descriptor.label}
    </ContextMenuItem>
  );
}

function renderViewerActionDescriptor(
  descriptor: ModelComponentActionDescriptor,
  onRequestClose: () => void,
): React.JSX.Element {
  if (descriptor.type === 'separator') {
    return <div key={descriptor.id} role='separator' className={menuSeparatorVariants()} />;
  }

  if (descriptor.type === 'slider') {
    return (
      <MenuSliderItem
        key={descriptor.id}
        dataSlot='viewer-model-component-action-slider-item'
        value={descriptor.value}
        min={descriptor.min}
        max={descriptor.max}
        step={descriptor.step}
        trailingAdornment={descriptor.trailingAdornment}
        aria-label={descriptor.label}
        onValueChange={descriptor.onValueChange}
      >
        {descriptor.icon}
        {descriptor.label}
      </MenuSliderItem>
    );
  }

  return <ViewerModelComponentActionItem key={descriptor.id} descriptor={descriptor} onRequestClose={onRequestClose} />;
}

function ViewerModelComponentActionItem({
  descriptor,
  onRequestClose,
}: ViewerModelComponentActionItemProperties): React.JSX.Element {
  const focusMenuItem = (event: React.PointerEvent<HTMLButtonElement>): void => {
    if (descriptor.isDisabled) {
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
  };

  return (
    <MenuItemButton
      role='menuitem'
      highlight='focus'
      disabled={descriptor.isDisabled}
      data-disabled={descriptor.isDisabled ? true : undefined}
      onPointerEnter={focusMenuItem}
      onPointerMove={focusMenuItem}
      onClick={() => {
        descriptor.onSelect();
        onRequestClose();
      }}
    >
      {descriptor.icon}
      {descriptor.label}
    </MenuItemButton>
  );
}

/**
 * The Model pane's per-row part menus bound to a host's verbs, for {@link ModelComponentActions} on a `ModelSource`.
 * Create it once per host: each call returns new components, which would remount every row's menu.
 *
 * @param actions - The host's verbs; an absent verb leaves its item out.
 * @returns The row's dropdown and right-click menu content.
 * @public
 */
export function createModelComponentActionMenus(actions: ModelComponentHostActions): ModelComponentActions {
  const Dropdown: ComponentType<ModelComponentActionMenuProps & Readonly<{ actionButtonClassName: string }>> = (
    props,
  ) => <ModelComponentActionDropdown {...props} actions={actions} />;
  const ContextContent: ComponentType<ModelComponentActionMenuProps> = (props) => (
    <ModelComponentActionContextContent {...props} actions={actions} />
  );
  return { Dropdown, ContextContent };
}
