/**
 * The Motion pane's body for a field model with a clock (field clock study, R1 and R2): the shared transport bound to
 * the view's field clock, and what the clock means for stills. Nothing plays until Play is pressed (Q16).
 */
import { useSelector } from '@xstate/react';
import { selectFieldClockStatus, selectFieldClockValue } from '@taucad/viewer/machines/field-clock.machine';
import type { FieldClockRef } from '@taucad/viewer/machines/field-clock.machine';
import { MotionTransport } from '#motion/motion-player.jsx';

const formatSeconds = (value: number): string => `${Number(value.toFixed(3))} s`;

/**
 * The transport for a field's clock: Play or Pause, speed, the value on screen and, when the module declares `loop`, a
 * scrub strip over one period. Scrubbing pauses at the chosen value.
 * @param props - The view's field clock, whether the pane is on screen and whether the player is a phone card.
 * @returns The player.
 */
export function FieldClockPlayer({
  clockRef,
  isShown = true,
  isCard = false,
}: {
  readonly clockRef: FieldClockRef;
  readonly isShown?: boolean;
  readonly isCard?: boolean;
}): React.JSX.Element | undefined {
  const declared = useSelector(clockRef, (snapshot) => snapshot.context.declared);
  const status = useSelector(clockRef, selectFieldClockStatus);
  const speed = useSelector(clockRef, (snapshot) => snapshot.context.speed);
  const value = useSelector(
    clockRef,
    selectFieldClockValue,
    // A hidden pane keeps its controls, but clock ticks must not repaint them.
    (previous, next) => !isShown || previous === next,
  );
  if (declared === undefined) {
    return undefined;
  }
  const isPlaying = status === 'playing';
  return (
    <MotionTransport
      isCard={isCard}
      isPlaying={isPlaying}
      isPlayDisabled={false}
      phase={declared.loop === undefined ? 0 : (value ?? 0) / declared.loop}
      isRingVisible={status !== 'stopped' && declared.loop !== undefined}
      onToggle={() => {
        clockRef.send({ type: isPlaying ? 'pause' : 'play' });
      }}
      speed={speed}
      onSpeedChange={(next) => {
        clockRef.send({ type: 'setSpeed', speed: next });
      }}
      time={value ?? declared.default}
      duration={declared.loop}
      loop={declared.loop === undefined ? undefined : 'repeat'}
      isScrubDisabled={false}
      onScrub={(next) => {
        clockRef.send({ type: 'seek', value: next });
      }}
    />
  );
}

/**
 * What a field's clock means, in place of the joint list: the value every picture, mesh and export uses, the loop and
 * the value on screen, which a screen reader hears as the clock starts and stops.
 * @param props - The view's field clock.
 * @returns The body.
 */
export function FieldClockBody({ clockRef }: { readonly clockRef: FieldClockRef }): React.JSX.Element | undefined {
  const declared = useSelector(clockRef, (snapshot) => snapshot.context.declared);
  const status = useSelector(clockRef, selectFieldClockStatus);
  // Announced on a change of state, not on every tick.
  const pausedAt = useSelector(clockRef, (snapshot) =>
    selectFieldClockStatus(snapshot) === 'paused' ? selectFieldClockValue(snapshot) : undefined,
  );
  if (declared === undefined) {
    return undefined;
  }
  return (
    <div data-slot='motion-clock' className='flex flex-col gap-1.5 px-2.5 py-2 text-sm'>
      <p className='font-medium'>This model has a clock</p>
      <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground'>
        <dt>At rest</dt>
        <dd className='tabular-nums'>{formatSeconds(declared.default)}, the time pictures, meshes and exports use</dd>
        {declared.loop === undefined ? null : (
          <>
            <dt>Loop</dt>
            <dd className='tabular-nums'>Returns to 0 s every {formatSeconds(declared.loop)}</dd>
          </>
        )}
      </dl>
      <span role='status' className='sr-only'>
        {status === 'playing'
          ? 'Clock playing'
          : status === 'paused'
            ? `Clock paused at ${formatSeconds(pausedAt ?? 0)}`
            : 'Clock at rest'}
      </span>
    </div>
  );
}
