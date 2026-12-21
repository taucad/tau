import { ChevronLeft, ChevronRight, FlipHorizontal2 } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@taucad/ui/components/tooltip';
import { activeSvgLayer, steppableSvgLayers } from '#graphics/svg/svg-layer-style.js';
import { useGraphics, useGraphicsSelector } from '#hooks/use-graphics.jsx';

/** A step button's look: the bar's 28 px round tool. */
const StepButton = ({
  label,
  isDisabled,
  onClick,
  children,
}: Readonly<{
  label: string;
  isDisabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}>): React.JSX.Element => (
  <Tooltip>
    <TooltipTrigger asChild>
      <Button
        variant='ghost'
        size='icon-dense'
        surface='toolbar'
        shape='round'
        aria-label={label}
        disabled={isDisabled}
        onClick={onClick}
      >
        {children}
      </Button>
    </TooltipTrigger>
    <TooltipContent>{label}</TooltipContent>
  </Tooltip>
);

/**
 * The active-layer chip in the viewer bar, for a board drawing whose document lists copper layers (electronics viewer
 * charter W9, D13): the active copper layer's swatch and name, with steps to the shown copper layer above and below it
 * as seen. "Dim others" in the Model pane's Layers section dims every copper layer but this one.
 *
 * @returns The chip, or nothing while the drawing shows no copper layer.
 * @public
 */
export function BoardLayerChip(): React.JSX.Element | undefined {
  const graphicsRef = useGraphics();
  const drawn = useGraphicsSelector((state) => state.context.svgLayers);
  const view = useGraphicsSelector((state) => state.context.svgLayerView);
  if (drawn === undefined) {
    return undefined;
  }
  const steppable = steppableSvgLayers(drawn.layers, view, drawn.side);
  const active = activeSvgLayer(drawn.layers, view, drawn.side);
  const layer = drawn.layers.find(({ id }) => id === active);
  if (layer === undefined) {
    return undefined;
  }
  const index = steppable.indexOf(layer.id);
  const step = (offset: number): void => {
    const next = steppable[index + offset];
    if (next !== undefined) {
      graphicsRef.send({ type: 'setSvgLayerView', view: { ...view, active: next } });
    }
  };
  return (
    <div role='group' aria-label='Active layer' data-slot='board-layer-chip' className='flex h-7 items-center gap-0.5'>
      <StepButton
        label='Previous copper layer'
        isDisabled={index <= 0}
        onClick={() => {
          step(-1);
        }}
      >
        <ChevronLeft className='size-4' />
      </StepButton>
      <span className='flex items-center gap-1.5 px-1 text-xs whitespace-nowrap' aria-live='polite'>
        {/* The swatch is the colour the drawing paints the layer in; the name carries the meaning. */}
        <span
          aria-hidden
          data-slot='board-layer-swatch'
          className='size-2.5 shrink-0 rounded-full border border-border'
          style={layer.color === undefined ? undefined : { backgroundColor: layer.color }}
        />
        <span>{layer.name}</span>
      </span>
      <StepButton
        label='Next copper layer'
        isDisabled={index === -1 || index >= steppable.length - 1}
        onClick={() => {
          step(1);
        }}
      >
        <ChevronRight className='size-4' />
      </StepButton>
    </div>
  );
}

/**
 * Flip in the viewer bar: sets the view's board-side option to the other side, which the kernel renders (charter D15).
 *
 * @param props - The host's flip, which sets the option the view's schema annotates `x-tau-role: 'board-side'`.
 * @returns The Flip button, pressed while the bottom is shown; nothing before a drawing is read.
 * @public
 */
export function BoardFlipControl({ onFlip }: Readonly<{ onFlip: () => void }>): React.JSX.Element | undefined {
  const side = useGraphicsSelector((state) => state.context.svgLayers?.side);
  if (side === undefined) {
    return undefined;
  }
  const tooltip = side === 'bottom' ? 'Show the top side' : 'Show the bottom side, seen from below';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant='ghost'
          size='icon-dense'
          surface='toolbar'
          shape='round'
          aria-label='Flip board'
          aria-pressed={side === 'bottom'}
          data-active={side === 'bottom'}
          data-slot='board-flip'
          className='data-[active=true]:bg-accent data-[active=true]:[&_svg]:text-viewer-tool-active'
          onClick={onFlip}
        >
          <FlipHorizontal2 />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
