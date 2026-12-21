import { useCallback } from 'react';
import { flushSync } from 'react-dom';
import { Ruler } from 'lucide-react';
import { formatReadoutLength, measurementDecimals } from '#cad/readout-length.js';
import { ToolToggle } from '#cad/section-view-control.jsx';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import type { SvgMeasurement } from '#machines/graphics.machine.js';

type MeasureControlProps = Readonly<{
  /** The formatted shortcut the tooltip shows. */
  shortcut?: string;
  /** Runs once the toggle has started measuring and its row is on screen. */
  onStart?: () => void;
}>;

/**
 * Starts and stops measuring; stopping keeps every measurement.
 *
 * @public
 */
export function MeasureControl({ shortcut, onStart }: MeasureControlProps): React.JSX.Element {
  const graphicsRef = useGraphics();
  const isMeasureActive = useGraphicsSelector((state) => state.context.isMeasureActive);
  const isDrawing = useGraphicsSelector((state) => state.context.artifact?.mimeType === 'image/svg+xml');
  // A drawing measures once it declares its board frame (charter D16), with no 3D model.
  const hasBoardFrame = useGraphicsSelector((state) => state.context.svgBoard !== undefined);
  // A board drawing's clicks are read by its view's own handlers, so measuring there is never waiting on a listener.
  const isMeasureInputReady = useGraphicsSelector((state) => state.context.isMeasureInputReady) || isDrawing;

  const handleToggle = useCallback(() => {
    // Synchronous, so the measuring row exists when `onStart` moves focus into it.
    flushSync(() => {
      graphicsRef.send({ type: 'setMeasureActive', payload: !isMeasureActive });
    });
    if (!isMeasureActive) {
      onStart?.();
    }
  }, [graphicsRef, isMeasureActive, onStart]);

  return (
    <ToolToggle
      tool='measure'
      name='Measure'
      label='Measure'
      icon={<Ruler className='size-4 -rotate-45' />}
      isActive={isMeasureActive}
      isBusy={isMeasureActive && !isMeasureInputReady}
      shortcut={shortcut}
      {...(isDrawing ? { isAvailable: hasBoardFrame } : {})}
      onToggle={handleToggle}
    />
  );
}

type LengthUnit = Readonly<{ metersPerUnit: number; symbol: string }>;

/**
 * A signed length in the display unit, resolved to one micrometre, without the symbol.
 *
 * @param meters - The length in metres.
 * @param unit - Metres per display unit and its symbol.
 * @returns The formatted number.
 */
const formatLength = (meters: number, unit: LengthUnit): string =>
  formatReadoutLength(meters, { metersPerUnit: unit.metersPerUnit, decimals: measurementDecimals(unit.metersPerUnit) });

/**
 * The parts of a board measurement in the display unit: its distance and its board Δx and Δy (second point minus
 * first), each resolved to one micrometre.
 *
 * @param measurement - The measurement with both points, in board metres.
 * @param unit - Metres per display unit and its symbol.
 * @returns The formatted distance, Δx and Δy, without the symbol.
 * @public
 */
export const svgMeasurementParts = (
  measurement: Readonly<{ start: readonly [number, number]; end: readonly [number, number] }>,
  unit: LengthUnit,
): Readonly<{ distance: string; deltaX: string; deltaY: string }> => {
  const [deltaX, deltaY] = [measurement.end[0] - measurement.start[0], measurement.end[1] - measurement.start[1]];
  return {
    distance: formatLength(Math.hypot(deltaX, deltaY), unit),
    deltaX: formatLength(deltaX, unit),
    deltaY: formatLength(deltaY, unit),
  };
};

/**
 * The sentence the measure row says for a board measurement.
 *
 * @param measurement - The measurement, or nothing yet.
 * @param unit - Metres per display unit and its symbol.
 * @returns The sentence.
 * @public
 */
export const describeSvgMeasurement = (measurement: SvgMeasurement | undefined, unit: LengthUnit): string => {
  if (measurement === undefined) {
    return 'Click the first point.';
  }
  const from = measurement.start.snap === undefined ? '' : ` at ${measurement.start.snap}`;
  if (measurement.end === undefined) {
    return `First point placed${from}. Click the second point.`;
  }
  const { distance, deltaX, deltaY } = svgMeasurementParts(
    { start: measurement.start.point, end: measurement.end.point },
    unit,
  );
  const between =
    measurement.start.snap === undefined || measurement.end.snap === undefined
      ? ''
      : ` from ${measurement.start.snap} to ${measurement.end.snap}`;
  return `Distance ${distance} ${unit.symbol}${between}: \u0394x ${deltaX}, \u0394y ${deltaY} ${unit.symbol}.`;
};

/**
 * The measure row's readout on a board drawing: the distance and the board Δx and Δy of the measurement in the display
 * unit, or what to click next. It is a live region, so each placed point and each result is announced.
 *
 * @returns The readout.
 * @public
 */
export function SvgMeasureReadout(): React.JSX.Element {
  const measurement = useGraphicsSelector((state) => state.context.svgMeasurement);
  const metersPerUnit = useGraphicsSelector((state) => state.context.displayUnits.length.metersPerUnit);
  const symbol = useGraphicsSelector((state) => state.context.displayUnits.length.symbol);
  const unit = { metersPerUnit, symbol };
  const sentence = describeSvgMeasurement(measurement, unit);
  const end = measurement?.end;
  const parts =
    measurement === undefined || end === undefined
      ? undefined
      : svgMeasurementParts({ start: measurement.start.point, end: end.point }, unit);
  return (
    <div data-slot='svg-measure-readout' className='flex min-w-0 items-center gap-2 px-1 text-xs tabular-nums'>
      <span role='status' className='sr-only'>
        {sentence}
      </span>
      {parts === undefined ? (
        <span aria-hidden className='text-muted-foreground'>
          {measurement === undefined ? 'Click the first point' : 'Click the second point'}
          <span className='ml-2 text-muted-foreground/80'>Esc cancels</span>
        </span>
      ) : (
        <span aria-hidden data-slot='svg-measure-result' className='flex items-center gap-2 whitespace-nowrap'>
          <span>
            {'\u0394x'} <span className='inline-block min-w-[6ch] text-right'>{parts.deltaX}</span>
          </span>
          <span>
            {'\u0394y'} <span className='inline-block min-w-[6ch] text-right'>{parts.deltaY}</span>
          </span>
          <span className='font-medium text-foreground'>
            Distance <span className='inline-block min-w-[6ch] text-right'>{parts.distance}</span>
          </span>
          <span className='text-muted-foreground'>{symbol}</span>
        </span>
      )}
    </div>
  );
}
