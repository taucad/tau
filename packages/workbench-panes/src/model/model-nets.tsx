/**
 * The Nets section of a unit whose manifest carries an electrical document (charter D13): one row per net, the
 * keyboard path to every net on the board. A row toggles its net's highlight, which the PCB view draws with the rest
 * of the board dimmed and announces; the Properties section then shows the net's card.
 */
import { useCallback, useMemo } from 'react';
import { ChevronDown, Waypoints } from 'lucide-react';
import { ButtonBase } from '@taucad/ui/components/button-base';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@taucad/ui/components/collapsible';
import { HighlightText } from '@taucad/ui/components/highlight-text';
import { PaneVirtualList } from '@taucad/ui/components/pane-virtual-list';
import { cn } from '@taucad/ui/utils/cn';
import { electricalLookup } from '@taucad/viewer/graphics/metadata/electrical-inspect';
import type {
  BoardNet as ElectricalNet,
  BoardNetId as ElectricalNetId,
  BoardDocument as TauElectricalPayload,
} from '@taucad/viewer/graphics/metadata/electrical-inspect';
import type { GraphicsRef } from '#host/workbench-host.jsx';

const netKey = (net: ElectricalNet): string => net.id;

/**
 * Props for {@link ModelNetsSection}.
 *
 * @internal
 */
export type ModelNetsSectionProps = Readonly<{
  document: TauElectricalPayload;
  graphicsRef: GraphicsRef;
  unitId: string;
  highlightedNetIds: readonly ElectricalNetId[];
  /** The pane's filter, which narrows the nets by name as it narrows the parts. */
  query: string;
}>;

/**
 * The unit's Nets: a disclosure naming the count, over a list of net rows. A row says how much copper its net has and
 * whether it is highlighted (pressed), so nothing is told by colour alone.
 *
 * @param props - The document, the graphics actor and unit, the highlighted nets and the filter.
 * @returns The section.
 * @internal
 */
export function ModelNetsSection({
  document,
  graphicsRef,
  unitId,
  highlightedNetIds,
  query,
}: ModelNetsSectionProps): React.JSX.Element {
  const lookup = electricalLookup(document);
  const normalizedQuery = query.trim().toLowerCase();
  const nets = useMemo(
    () =>
      document.nets
        .filter(({ name }) => normalizedQuery === '' || name.toLowerCase().includes(normalizedQuery))
        .toSorted((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true })),
    [document.nets, normalizedQuery],
  );
  const highlighted = useMemo(() => new Set<string>(highlightedNetIds), [highlightedNetIds]);
  const renderNet = useCallback(
    (_index: number, net: ElectricalNet) => {
      const members = lookup.membersByNet.get(net.id);
      const copper = (members?.pads.length ?? 0) + (members?.traces.length ?? 0) + (members?.vias.length ?? 0);
      const isHighlighted = highlighted.has(net.id);
      return (
        <ButtonBase
          data-model-net-row=''
          aria-pressed={isHighlighted}
          aria-label={net.name}
          aria-description={`${members?.pads.length ?? 0} pads, ${members?.traces.length ?? 0} traces, ${members?.vias.length ?? 0} vias`}
          className={cn(
            'flex min-h-7 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-left hover:bg-sidebar-accent focus-visible:focus-outline pointer-coarse:min-h-touch-row',
            isHighlighted && 'bg-sidebar-accent font-medium',
          )}
          onClick={() => {
            graphicsRef.send({
              type: 'setHighlightedModelNets',
              unitId,
              netIds: isHighlighted ? [] : [net.id],
              source: 'explorer',
            });
          }}
        >
          <Waypoints aria-hidden className='size-3.5 shrink-0 text-muted-foreground' />
          <span className='min-w-0 flex-1 truncate'>
            <HighlightText text={net.name} searchTerm={query} />
          </span>
          <span aria-hidden className='shrink-0 text-xs text-muted-foreground'>
            {copper}
          </span>
        </ButtonBase>
      );
    },
    [graphicsRef, highlighted, lookup, query, unitId],
  );

  return (
    <Collapsible className='border-t' data-slot='model-nets'>
      <CollapsibleTrigger className='group/nets flex w-full min-w-0 items-center gap-2 px-2 py-1 text-xs text-muted-foreground focus-visible:focus-outline pointer-coarse:py-2.5'>
        <ChevronDown
          aria-hidden
          className='size-3.5 shrink-0 transition-transform group-data-[state=closed]/nets:-rotate-90 motion-reduce:transition-none'
        />
        <span className='truncate'>Nets</span>
        <span className='shrink-0'>({document.nets.length})</span>
      </CollapsibleTrigger>
      <CollapsibleContent className='px-1 pb-1'>
        {nets.length === 0 ? (
          <p className='px-2 py-1 text-xs text-muted-foreground'>No nets match the filter.</p>
        ) : (
          <PaneVirtualList
            data={nets}
            getItemKey={netKey}
            itemContent={renderNet}
            ariaLabel={`Nets of ${unitId}`}
            className='h-40'
          />
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
