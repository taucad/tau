import { Crosshair } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { cn } from '@taucad/ui/utils/cn';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';

/** A displayed length resolves one micrometre, whatever the unit: 3 decimals in mm, 1 in mil, 4 in inches. */
const resolutionMeters = 1e-6;

/**
 * Decimals that resolve one micrometre in a unit.
 *
 * @param metersPerUnit - Metres per display unit.
 * @returns The number of decimals, at least 0.
 */
export const readoutDecimals = (metersPerUnit: number): number =>
  Math.max(0, Math.round(Math.log10(metersPerUnit / resolutionMeters)));

/**
 * Formats a length in the display unit with a typographic minus, as the bar shows it.
 *
 * @param meters - The length in metres.
 * @param unit - Metres per display unit and the decimals to show.
 * @returns The formatted number, without the unit symbol.
 */
export const formatReadoutLength = (
  meters: number,
  unit: Readonly<{ metersPerUnit: number; decimals: number }>,
): string => {
  const text = (meters / unit.metersPerUnit).toFixed(unit.decimals);
  // Negative zero prints as `-0.000`; it reads as zero.
  return Number(text) === 0 ? text.replace('-', '') : text.replace('-', '\u2212');
};

/**
 * The board readout in the viewer bar, for a drawing that declares a board frame: the pointer's board X and Y relative
 * to the pane's origin, the board's size and the zoom, all in the display unit. Its menu sets the pane's origin at the
 * position the readout shows ("Set origin here") and restores the board's origin.
 *
 * @returns The readout, or nothing while the view has no board frame.
 * @public
 */
export function BoardReadout(): React.JSX.Element | undefined {
  const graphicsRef = useGraphics();
  const board = useGraphicsSelector((state) => state.context.svgBoard);
  const pointer = useGraphicsSelector((state) => state.context.svgPointer);
  const origin = useGraphicsSelector((state) => state.context.svgOrigin);
  const metersPerUnit = useGraphicsSelector((state) => state.context.displayUnits.length.metersPerUnit);
  const symbol = useGraphicsSelector((state) => state.context.displayUnits.length.symbol);
  if (board === undefined) {
    return undefined;
  }
  const decimals = readoutDecimals(metersPerUnit);
  const unit = { metersPerUnit, decimals };
  const sizeUnit = { metersPerUnit, decimals: Math.max(0, decimals - 1) };
  const [originX, originY] = origin ?? [0, 0];
  const [x, y] = pointer ? [pointer.point[0] - originX, pointer.point[1] - originY] : [undefined, undefined];
  const [xText, yText] = [x, y].map((value) => (value === undefined ? '\u2014' : formatReadoutLength(value, unit)));
  const width = formatReadoutLength(board.size[0], sizeUnit);
  const height = formatReadoutLength(board.size[1], sizeUnit);
  const sizeName = board.isBoardExtent ? 'Board' : 'Drawing';
  const zoom = `${Math.round(board.zoom * 100)}%`;
  const relativeTo = origin === undefined ? 'the board origin' : 'your origin';
  const coordinates = pointer ? `X ${xText}, Y ${yText} ${symbol} from ${relativeTo}` : 'No pointer position yet';

  return (
    <div
      role='group'
      aria-label='Board coordinates'
      data-slot='board-readout'
      className='flex h-7 items-center gap-1 text-xs whitespace-nowrap tabular-nums'
    >
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant='ghost'
                size='dense'
                surface='toolbar'
                shape='round'
                aria-label={`Pointer: ${coordinates}`}
                data-slot='board-readout-pointer'
                data-pointer={pointer === undefined ? 'none' : pointer.isOver ? 'over' : 'last'}
                className='gap-1.5 font-normal'
              >
                <Crosshair className={cn(origin !== undefined && 'text-viewer-tool-active')} />
                <span className={cn('flex gap-2', pointer?.isOver === false && 'text-muted-foreground')}>
                  <span>
                    X <span className='inline-block min-w-[7ch] text-right'>{xText}</span>
                  </span>
                  <span>
                    Y <span className='inline-block min-w-[7ch] text-right'>{yText}</span>
                  </span>
                  <span className='min-w-[3ch]'>{symbol}</span>
                </span>
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>Pointer position from {relativeTo}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent side='top' align='start'>
          <DropdownMenuLabel className='font-normal text-muted-foreground tabular-nums'>
            {pointer ? `X ${xText}  Y ${yText} ${symbol}` : 'Point at the board to read a position'}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={pointer === undefined}
            onSelect={() => {
              if (pointer) {
                graphicsRef.send({ type: 'setSvgOrigin', point: pointer.point });
              }
            }}
          >
            Set origin here
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={origin === undefined}
            onSelect={() => {
              graphicsRef.send({ type: 'setSvgOrigin', point: undefined });
            }}
          >
            Reset origin
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span data-slot='board-readout-size' className='px-1 text-muted-foreground'>
        <span className='sr-only'>{sizeName} size </span>
        {width} × {height} {symbol}
      </span>
      <span data-slot='board-readout-zoom' className='min-w-[5ch] px-1 text-muted-foreground'>
        <span className='sr-only'>Zoom </span>
        {zoom}
      </span>
    </div>
  );
}
