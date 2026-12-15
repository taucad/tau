import { Pause, Play, RotateCcw } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { ViewerToolButton } from '#cad/section-view-control.jsx';
import { useFieldClockRef } from '#hooks/use-graphics.jsx';
import { selectFieldClockStatus } from '#machines/field-clock.machine.js';

/**
 * Whether the field on screen has a clock, so the viewer bar offers its transport.
 *
 * @returns Whether the clock is declared.
 * @public
 */
export function useHasFieldClock(): boolean {
  const clockRef = useFieldClockRef();
  return useSelector(clockRef, (snapshot) => snapshot.context.declared !== undefined);
}

/**
 * The viewer bar's compact clock transport (field clock study, placement C): Play or Pause for a clocked field. The
 * full player, with time, loop, scrub and speed, is the Motion pane's. Nothing plays until it is pressed (Q16).
 *
 * @returns The button, or nothing when the field on screen has no clock.
 * @public
 */
export function FieldClockPlayControl(): React.JSX.Element | undefined {
  const clockRef = useFieldClockRef();
  const status = useSelector(clockRef, selectFieldClockStatus);
  const hasClock = useHasFieldClock();
  if (!hasClock) {
    return undefined;
  }
  const isPlaying = status === 'playing';
  return (
    <ViewerToolButton
      name={isPlaying ? 'Pause clock' : 'Play clock'}
      tool='clock'
      icon={isPlaying ? <Pause className='size-4' /> : <Play className='size-4' />}
      tooltip={isPlaying ? 'Pause the model’s clock' : 'Play the model’s clock'}
      onSelect={() => {
        clockRef.send({ type: isPlaying ? 'pause' : 'play' });
      }}
    />
  );
}

/**
 * The viewer bar's clock reset: back to rest at the field's `time.default`, stopped.
 *
 * @returns The button, or nothing when the field on screen has no clock.
 * @public
 */
export function FieldClockResetControl(): React.JSX.Element | undefined {
  const clockRef = useFieldClockRef();
  const status = useSelector(clockRef, selectFieldClockStatus);
  const hasClock = useHasFieldClock();
  if (!hasClock) {
    return undefined;
  }
  const isAtRest = status === 'stopped';
  return (
    <ViewerToolButton
      name='Reset clock'
      tool='clock-reset'
      icon={<RotateCcw className='size-4' />}
      tooltip={isAtRest ? 'The clock is at rest' : 'Reset the clock to rest'}
      isDisabled={isAtRest}
      onSelect={() => {
        clockRef.send({ type: 'reset' });
      }}
    />
  );
}
