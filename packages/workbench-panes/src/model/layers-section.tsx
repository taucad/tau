import { useCallback, useId, useMemo, useSyncExternalStore } from 'react';
import { useSelector } from '@xstate/react';
import type { PaneviewPanelApi } from 'dockview-react';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Label } from '@taucad/ui/components/label';
import { Switch } from '@taucad/ui/components/switch';
import { ToggleGroup, ToggleGroupItem } from '@taucad/ui/components/toggle-group';
import { cn } from '@taucad/ui/utils/cn';
import {
  activeSvgLayer,
  isPresetAvailable,
  matchingSvgLayerPreset,
  presetHiddenLayers,
  svgLayerPresets,
  visibleSvgLayers,
  withSvgLayerShown,
} from '@taucad/viewer/graphics/svg/svg-layer-style';
import type { SvgDrawnLayer, SvgLayerPreset, SvgLayerView } from '@taucad/viewer/graphics/svg/svg-layer-style';
import type { GraphicsRef } from '#host/workbench-host.jsx';
import type { ModelLayerView } from '#model/model-source.js';
import { PaneviewHeader, paneviewAttachedBodyClassName } from '#paneview/paneview-header.jsx';

/**
 * What the Layers section receives through Paneview: the panes whose drawings list layers.
 *
 * @internal
 */
export type ModelLayersPanelParams = {
  views: readonly ModelLayerView[];
};

const presetLabels: Readonly<Record<SvgLayerPreset, string>> = {
  all: 'All',
  front: 'Front',
  back: 'Back',
  copper: 'Copper',
};

/** The radio value that stands for a choice no preset makes. */
const customPreset = 'custom';

type GraphicsSnapshot = ReturnType<GraphicsRef['getSnapshot']>;

const selectDrawnLayers = (snapshot: GraphicsSnapshot) => snapshot.context.svgLayers;
const selectLayerView = (snapshot: GraphicsSnapshot): SvgLayerView => snapshot.context.svgLayerView;
const selectMarkerCount = (snapshot: GraphicsSnapshot): number => snapshot.context.svgMarkers.length;
const selectIsMarkersShown = (snapshot: GraphicsSnapshot): boolean => snapshot.context.isSvgMarkersShown;

const paneKeys = new WeakMap<GraphicsRef, number>();
let nextPaneKey = 0;

/**
 * A React key per graphics actor: a pane is its actor, whose public type carries no id of its own.
 *
 * @param graphicsRef - The pane's graphics actor.
 * @returns The same key for as long as the actor lives.
 */
const paneKey = (graphicsRef: GraphicsRef): number => {
  const known = paneKeys.get(graphicsRef);
  if (known !== undefined) {
    return known;
  }
  const key = nextPaneKey;
  nextPaneKey += 1;
  paneKeys.set(graphicsRef, key);
  return key;
};

/** Whether a pane's drawing lists layers. */
const selectHasLayers = (graphicsRef: GraphicsRef): boolean =>
  (graphicsRef.getSnapshot().context.svgLayers?.layers.length ?? 0) > 0;

/**
 * The panes among `candidates` whose drawing lists layers, followed as their drawings change.
 *
 * @param candidates - The panes that may show a board drawing.
 * @returns Those that do, in the candidates' order.
 * @internal
 */
export function useLayerViews(candidates: readonly ModelLayerView[]): readonly ModelLayerView[] {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const subscriptions = candidates.map(({ graphicsRef }) => graphicsRef.subscribe(onChange));
      return () => {
        for (const subscription of subscriptions) {
          subscription.unsubscribe();
        }
      };
    },
    [candidates],
  );
  // One character per candidate, `1` where its drawing lists layers: a snapshot that is equal while nothing changes.
  const read = useCallback(
    () => candidates.map(({ graphicsRef }) => (selectHasLayers(graphicsRef) ? '1' : '0')).join(''),
    [candidates],
  );
  const mask = useSyncExternalStore(subscribe, read, () => '');
  return useMemo(() => candidates.filter((_, index) => mask[index] === '1'), [candidates, mask]);
}

/**
 * The Layers section header.
 *
 * @internal
 * @returns The Paneview header element.
 */
export function ModelLayersPaneviewHeader({ api }: { readonly api: PaneviewPanelApi }): React.JSX.Element {
  return <PaneviewHeader api={api} title='Layers' />;
}

/**
 * The Layers section body (electronics viewer charter W9, D13): for each pane showing a board drawing, its layer
 * presets, "Dim others" and a row per layer the drawing's document lists.
 *
 * @internal
 * @returns The section body.
 */
export function ModelLayersPaneviewPanel({ params }: { readonly params: ModelLayersPanelParams }): React.JSX.Element {
  return (
    <div
      role='group'
      aria-label='Layers'
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable column must be keyboard reachable (WCAG 2.1.1)
      tabIndex={0}
      className={cn(
        'h-full overflow-y-auto! scroll-shadows-y outline-none focus-visible:focus-outline',
        paneviewAttachedBodyClassName,
      )}
    >
      {params.views.map((view) => (
        <PaneLayers key={paneKey(view.graphicsRef)} view={view} hasTitle={params.views.length > 1} />
      ))}
    </div>
  );
}

/** One pane's layers. */
function PaneLayers({
  view,
  hasTitle,
}: {
  readonly view: ModelLayerView;
  readonly hasTitle: boolean;
}): React.JSX.Element | undefined {
  const { graphicsRef } = view;
  const drawn = useSelector(graphicsRef, selectDrawnLayers);
  const layerView = useSelector(graphicsRef, selectLayerView);
  const markerCount = useSelector(graphicsRef, selectMarkerCount);
  const isMarkersShown = useSelector(graphicsRef, selectIsMarkersShown);
  const headingId = useId();
  const dimId = useId();
  const markersId = useId();
  if (drawn === undefined || drawn.layers.length === 0) {
    return undefined;
  }
  const { layers, side } = drawn;
  const send = (next: SvgLayerView): void => {
    graphicsRef.send({ type: 'setSvgLayerView', view: next });
  };
  const preset = matchingSvgLayerPreset(layers, layerView) ?? customPreset;
  const visible = visibleSvgLayers(layers, layerView);
  const active = activeSvgLayer(layers, layerView, side);
  const hasCopper = layers.some((layer) => layer.kind === 'copper' && layer.count > 0);
  return (
    <section
      aria-labelledby={hasTitle ? headingId : undefined}
      aria-label={hasTitle ? undefined : 'Pane layers'}
      className='flex flex-col gap-2 p-2'
    >
      {hasTitle ? (
        <h3 id={headingId} className='truncate px-1 text-xs font-medium text-muted-foreground'>
          {view.title}
        </h3>
      ) : null}
      <ToggleGroup
        type='single'
        variant='outline'
        size='sm'
        role='radiogroup'
        aria-label='Layer preset'
        value={preset}
        className='w-full'
        onValueChange={(value) => {
          const chosen = svgLayerPresets.find((entry) => entry === value);
          if (chosen) {
            send({ ...layerView, hidden: presetHiddenLayers(layers, chosen) });
          }
        }}
      >
        {svgLayerPresets.map((entry) => (
          <ToggleGroupItem key={entry} value={entry} className='flex-1' disabled={!isPresetAvailable(layers, entry)}>
            {presetLabels[entry]}
          </ToggleGroupItem>
        ))}
        {/* Shown, not chosen: it names a choice made layer by layer. */}
        <ToggleGroupItem value={customPreset} className='flex-1' disabled>
          Custom
        </ToggleGroupItem>
      </ToggleGroup>
      {hasCopper ? (
        <div className='flex items-center justify-between gap-2 px-1'>
          <Label htmlFor={dimId} className='font-normal'>
            Dim others
          </Label>
          <Switch
            id={dimId}
            checked={layerView.dim}
            aria-describedby={`${dimId}-hint`}
            onCheckedChange={(checked) => {
              send({ ...layerView, dim: checked });
            }}
          />
          <span id={`${dimId}-hint`} className='sr-only'>
            Fades every copper layer but the active one and draws the active one on top.
          </span>
        </div>
      ) : null}
      {markerCount > 0 ? (
        <div className='flex items-center justify-between gap-2 px-1'>
          <Label htmlFor={markersId} className='font-normal'>
            Check markers <span className='text-xs text-muted-foreground tabular-nums'>{markerCount}</span>
          </Label>
          <Switch
            id={markersId}
            checked={isMarkersShown}
            aria-describedby={`${markersId}-hint`}
            onCheckedChange={(checked) => {
              graphicsRef.send({ type: 'setSvgMarkersShown', isShown: checked });
            }}
          />
          <span id={`${markersId}-hint`} className='sr-only'>
            Shows a glyph on the board at each check the kernel reported; the issues list offers Show on board for each.
          </span>
        </div>
      ) : null}
      <ul aria-label='Layers in this picture' className='flex flex-col'>
        {layers.map((layer) => (
          <LayerRow
            key={layer.id}
            layer={layer}
            isShown={visible.includes(layer.id)}
            isLast={visible.length === 1 && visible[0] === layer.id}
            isActive={layer.id === active}
            onShownChange={(isShown) => {
              send(withSvgLayerShown(layers, layerView, { id: layer.id, isShown }));
            }}
          />
        ))}
      </ul>
    </section>
  );
}

type LayerRowProps = Readonly<{
  layer: SvgDrawnLayer;
  isShown: boolean;
  /** The last shown layer, which cannot be hidden. */
  isLast: boolean;
  /** The active copper layer, which "Dim others" keeps bright. */
  isActive: boolean;
  onShownChange: (isShown: boolean) => void;
}>;

/** A layer's row: a labelled checkbox, the colour the drawing paints it in, and why it cannot change when it cannot. */
function LayerRow({ layer, isShown, isLast, isActive, onShownChange }: LayerRowProps): React.JSX.Element {
  const id = useId();
  const isDrawn = layer.count > 0;
  const reason = isDrawn
    ? isLast
      ? 'The last shown layer stays shown.'
      : undefined
    : 'Not drawn in this picture. Change the view or its settings to draw it.';
  return (
    <li
      data-slot='layer-row'
      data-layer={layer.id}
      className='flex min-h-8 items-center gap-2 rounded-md px-1 py-1 pointer-coarse:min-h-11'
    >
      <Checkbox
        id={id}
        checked={isDrawn && isShown}
        disabled={!isDrawn || isLast}
        aria-describedby={reason === undefined ? undefined : `${id}-reason`}
        onCheckedChange={(checked) => {
          onShownChange(checked === true);
        }}
      />
      {/* The swatch is the colour the drawing paints the layer in; the label carries the meaning. */}
      <span
        aria-hidden
        data-slot='layer-swatch'
        className='size-3 shrink-0 rounded-sm border border-border'
        style={layer.color === undefined ? undefined : { backgroundColor: layer.color }}
      />
      <span className='flex min-w-0 flex-1 flex-col'>
        <Label htmlFor={id} className={cn('truncate font-normal', !isDrawn && 'text-muted-foreground')}>
          {layer.name}
          {isActive ? <span className='ml-1 text-xs text-muted-foreground'>(active)</span> : null}
        </Label>
        {reason === undefined ? null : (
          <span id={`${id}-reason`} className='text-xs text-muted-foreground'>
            {reason}
          </span>
        )}
      </span>
    </li>
  );
}
