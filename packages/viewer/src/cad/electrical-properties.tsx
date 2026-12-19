import type { ElectricalNetId, TauElectricalPayload } from '@taucad/electrical';
import { Button } from '@taucad/ui/components/button';
import {
  electricalBoardOf,
  electricalFeatureKind,
  electricalLayerName,
  electricalLookup,
  electricalNetName,
  electricalPadBoard,
  formatBoardLength,
  millimeterLengthUnit,
  polylineLength,
} from '#graphics/metadata/electrical-inspect.js';
import type { BoardFeatureId, ElectricalLengthUnit, ElectricalLookup } from '#graphics/metadata/electrical-inspect.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@taucad/ui/components/table';

/**
 * What the Properties panel shows of a board: the selected part's Electrical and Pins sections, and a short card for a
 * selected pad, trace, via or pour, or for a net highlighted alone. Every value comes from the admitted document.
 *
 * @public
 */
export type PartElectricalProperties = Readonly<{
  /** The admitted document of the unit. */
  document: TauElectricalPayload;
  /** The selected pad, trace, via or pour. */
  featureId?: BoardFeatureId;
  /** The highlighted nets; a net button says whether its net is among them. */
  highlightedNetIds?: readonly ElectricalNetId[];
  /** Toggles a net's highlight; without it nets are text. */
  onToggleNetHighlight?: (netId: ElectricalNetId) => void;
  /** The display unit for lengths and positions; millimetres by default. */
  unit?: ElectricalLengthUnit;
}>;

function Fact({ label, children }: Readonly<{ label: string; children: React.ReactNode }>): React.JSX.Element {
  return (
    <>
      <dt className='text-muted-foreground'>{label}</dt>
      <dd className='min-w-0 text-right wrap-break-word @max-[14rem]/properties:mb-2 @max-[14rem]/properties:text-left'>
        {children}
      </dd>
    </>
  );
}

const factsClassName =
  'grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs @max-[14rem]/properties:grid-cols-1';

/** A net, as a toggle of its highlight when the panel can highlight, else as text. */
function NetValue({
  lookup,
  netId,
  electrical,
}: Readonly<{
  lookup: ElectricalLookup;
  netId: ElectricalNetId | undefined;
  electrical: PartElectricalProperties;
}>): React.JSX.Element {
  const name = electricalNetName(lookup, netId);
  const toggle = electrical.onToggleNetHighlight;
  if (netId === undefined || toggle === undefined) {
    return <span>{name}</span>;
  }
  const isHighlighted = electrical.highlightedNetIds?.includes(netId) ?? false;
  return (
    <Button
      type='button'
      variant='link'
      size='inline'
      aria-pressed={isHighlighted}
      aria-label={`Highlight net ${name}`}
      onClick={() => {
        toggle(netId);
      }}
    >
      {name}
    </Button>
  );
}

/**
 * The Electrical and Pins sections of a part.
 *
 * @param props - The part's id and the board.
 * @returns The sections, or nothing when the document has no such part.
 * @public
 */
export function ElectricalPartSections({
  componentId,
  electrical,
}: Readonly<{ componentId: string; electrical: PartElectricalProperties }>): React.JSX.Element | undefined {
  const lookup = electricalLookup(electrical.document);
  const component = lookup.components.get(componentId);
  if (component === undefined) {
    return undefined;
  }
  const unit = electrical.unit ?? millimeterLengthUnit;
  const pads = lookup.padsByComponent.get(componentId) ?? [];
  const side = { top: 'Top', bottom: 'Bottom', unknown: 'Unknown' }[component.side];
  return (
    <>
      <section aria-label='Electrical'>
        <h3 className='mb-1 text-xs font-medium text-muted-foreground'>Electrical</h3>
        <dl className={factsClassName}>
          <Fact label='Designator'>{component.refdes}</Fact>
          {component.value === undefined ? null : <Fact label='Value'>{component.value}</Fact>}
          {component.mpn === undefined ? null : <Fact label='Part number'>{component.mpn}</Fact>}
          {component.manufacturer === undefined ? null : <Fact label='Maker'>{component.manufacturer}</Fact>}
          {component.footprint === undefined ? null : <Fact label='Footprint'>{component.footprint}</Fact>}
          <Fact label='Side'>{side}</Fact>
          <Fact label='X'>{formatBoardLength(component.at[0], unit)}</Fact>
          <Fact label='Y'>{formatBoardLength(component.at[1], unit)}</Fact>
          <Fact label='Rotation'>{`${Number(component.rotation.toFixed(2))}°`}</Fact>
        </dl>
      </section>
      {pads.length === 0 ? null : (
        <section aria-label='Pins'>
          <h3 className='mb-1 text-xs font-medium text-muted-foreground'>Pins</h3>
          <Table density='compact'>
            <TableHeader>
              <TableRow>
                <TableHead scope='col'>Pin</TableHead>
                <TableHead scope='col'>Name</TableHead>
                <TableHead scope='col' className='text-right'>
                  Net
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pads.map((pad) => (
                <TableRow
                  key={pad.id}
                  aria-current={pad.id === electrical.featureId || undefined}
                  data-state={pad.id === electrical.featureId ? 'selected' : undefined}
                >
                  <TableCell>{pad.pin}</TableCell>
                  <TableCell className='max-w-24 truncate'>{pad.name ?? '—'}</TableCell>
                  <TableCell className='text-right'>
                    <NetValue lookup={lookup} netId={pad.net} electrical={electrical} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </>
  );
}

type FeatureCardRows = Readonly<{
  title: string;
  netId: ElectricalNetId | undefined;
  rows: ReadonlyArray<readonly [label: string, value: string]>;
}>;

/**
 * A drilled hole's size: one length for a round hole, `width × height` for a slot.
 *
 * @param size - Width and height in millimetres.
 * @param unit - The display unit.
 * @returns The size to show.
 */
const formatHoleSize = (size: readonly [number, number], unit: ElectricalLengthUnit): string =>
  size[0] === size[1]
    ? formatBoardLength(size[0], unit)
    : `${formatBoardLength(size[0], unit)} × ${formatBoardLength(size[1], unit)}`;

/**
 * The title, net and facts of a feature's card.
 *
 * @param input - The document's lookup, the feature and the display unit.
 * @returns The card's content, or `undefined` when the document has no such feature.
 */
const featureCardRows = ({
  lookup,
  featureId,
  unit,
}: Readonly<{ lookup: ElectricalLookup; featureId: BoardFeatureId; unit: ElectricalLengthUnit }>):
  | FeatureCardRows
  | undefined => {
  switch (electricalFeatureKind(featureId)) {
    case 'pad': {
      const pad = lookup.pads.get(featureId);
      if (pad === undefined) {
        return undefined;
      }
      const hole =
        pad.hole === undefined
          ? []
          : [['Hole', `${formatHoleSize(pad.hole.size, unit)}${pad.hole.plated ? ', plated' : ''}`] as const];
      return {
        title: 'Pad',
        netId: pad.net,
        rows: [
          ['Part', lookup.components.get(pad.component)?.refdes ?? pad.component],
          ['Pin', pad.pin],
          ['Name', pad.name ?? '—'],
          [
            'Layer',
            pad.layers.map((id) => electricalLayerName(lookup, electricalPadBoard(lookup, pad), id)).join(', '),
          ],
          ...hole,
        ],
      };
    }
    case 'trace': {
      const trace = lookup.traces.get(featureId);
      return trace === undefined
        ? undefined
        : {
            title: 'Trace',
            netId: trace.net,
            rows: [
              ['Layer', electricalLayerName(lookup, electricalBoardOf(lookup, trace), trace.layer)],
              ['Width', formatBoardLength(trace.width, unit)],
              ['Length', formatBoardLength(polylineLength(trace.points), unit)],
            ],
          };
    }
    case 'via': {
      const via = lookup.vias.get(featureId);
      return via === undefined
        ? undefined
        : {
            title: 'Via',
            netId: via.net,
            rows: [
              [
                'Layers',
                via.layers.map((id) => electricalLayerName(lookup, electricalBoardOf(lookup, via), id)).join(', '),
              ],
              ['Diameter', formatBoardLength(via.diameter, unit)],
              ['Drill', formatBoardLength(via.drill, unit)],
            ],
          };
    }
    case 'pour': {
      const pour = lookup.pours.get(featureId);
      return pour === undefined
        ? undefined
        : {
            title: 'Pour',
            netId: pour.net,
            rows: [['Layer', electricalLayerName(lookup, electricalBoardOf(lookup, pour), pour.layer)]],
          };
    }
  }
};

/**
 * The short card of a selected pad, trace, via or pour.
 *
 * @param props - The board, with its selected feature.
 * @returns The card, or nothing when the document has no such feature.
 * @public
 */
export function ElectricalFeatureCard({
  electrical,
}: Readonly<{ electrical: PartElectricalProperties }>): React.JSX.Element | undefined {
  const { featureId } = electrical;
  if (featureId === undefined) {
    return undefined;
  }
  const lookup = electricalLookup(electrical.document);
  const unit = electrical.unit ?? millimeterLengthUnit;
  const card = featureCardRows({ lookup, featureId, unit });
  if (card === undefined) {
    return undefined;
  }
  const { title, netId, rows } = card;
  return (
    <section aria-label={title}>
      <h3 className='mb-1 text-xs font-medium text-muted-foreground'>{title}</h3>
      <dl className={factsClassName}>
        <Fact label='Net'>
          <NetValue lookup={lookup} netId={netId} electrical={electrical} />
        </Fact>
        {rows.map(([label, value]) => (
          <Fact key={label} label={label}>
            {value}
          </Fact>
        ))}
      </dl>
    </section>
  );
}

/**
 * The short card of a net: how much copper it has.
 *
 * @param props - The net and the board.
 * @returns The card, or nothing when the document has no such net.
 * @public
 */
export function ElectricalNetCard({
  netId,
  electrical,
}: Readonly<{ netId: ElectricalNetId; electrical: PartElectricalProperties }>): React.JSX.Element | undefined {
  const lookup = electricalLookup(electrical.document);
  const members = lookup.membersByNet.get(netId);
  if (members === undefined) {
    return undefined;
  }
  const unit = electrical.unit ?? millimeterLengthUnit;
  const length = members.traces.reduce((sum, trace) => sum + polylineLength(trace.points), 0);
  return (
    <section aria-label='Net'>
      <h3 className='mb-1 text-xs font-medium text-muted-foreground'>Net</h3>
      <dl className={factsClassName}>
        <Fact label='Name'>
          <NetValue lookup={lookup} netId={netId} electrical={electrical} />
        </Fact>
        <Fact label='Pads'>{members.pads.length}</Fact>
        <Fact label='Traces'>{members.traces.length}</Fact>
        <Fact label='Trace length'>{formatBoardLength(length, unit)}</Fact>
        <Fact label='Vias'>{members.vias.length}</Fact>
        <Fact label='Pours'>{members.pours.length}</Fact>
      </dl>
    </section>
  );
}
