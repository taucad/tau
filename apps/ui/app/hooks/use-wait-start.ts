import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { useWaitClockSource } from '@taucad/ui/hooks/use-wait-clock';
import type { WaitClock } from '@taucad/ui/hooks/use-wait-clock';
import type { WaitProgressStep } from '@taucad/ui/utils/wait-timing';

/**
 * When a region's current wait started, for `WaitIndicator`'s `startedAt` and `live`.
 *
 * @public
 */
export type WaitStart = Readonly<{
  /** The wait's start on the wait clock's timeline. Milliseconds. */
  startedAt: number;
  /**
   * Whether a person's gesture started the wait, so it is its own announcement group and its indicator may be live.
   * A wait that is part of the route open, or that nobody asked for, is seen but not announced.
   */
  isGesture: boolean;
  /**
   * Starts the wait again now, as a Retry does, and marks it a gesture's: a Retry is pressed, so the new wait is its own
   * announcement group even when the first one (a restored pane) was not. Call it from the Retry's handler.
   */
  restart: () => void;
}>;

type TrackedStart = Readonly<{ active: boolean; startedAt: number; isGesture: boolean }>;

const subscribeToNothing = (): (() => void) => () => undefined;
const isClient = (): boolean => true;
const isServer = (): boolean => false;

/**
 * Where a wait that starts now begins, and whether a person started it.
 *
 * - On the server and in the hydration pass the region is in the document the route opened with, whose clock starts
 *   at navigation (0).
 * - Every other wait starts now, however the page got there, so its indicator never reveals early.
 * - `navigator.userActivation.isActive` holds for a few seconds after a click or key press, so a wait that starts
 *   with it was started by that gesture and is its own announcement group. A wait nobody asked for (a restored or
 *   agent-opened pane, a reconnect, a browser without user activation) is seen but not announced.
 *
 * @param input - The wait clock, and whether the page runs script yet.
 * @returns The wait's start and whether a gesture started it.
 */
function startNow(input: { clock: WaitClock; isOnClient: boolean }): { startedAt: number; isGesture: boolean } {
  if (!input.isOnClient) {
    return { startedAt: 0, isGesture: false };
  }
  const { navigator } = globalThis;
  const activation = 'userActivation' in navigator ? navigator.userActivation : undefined;
  return { startedAt: input.clock.now(), isGesture: activation?.isActive ?? false };
}

/**
 * Track when a region's wait starts: a new start each time `active` turns on, read from the injected wait clock in
 * render with React's "information from previous renders" pattern (no effect, no timer), so a later wait in the same
 * mount (a branch switch, a reconnect) is timed from its own start and does not reveal its indicator at once.
 *
 * @param active - Whether the region is waiting now.
 * @returns The current wait's start, whether a gesture started it, and a restart for Retry.
 * @public
 */
export function useWaitStart(active: boolean): WaitStart {
  const clock = useWaitClockSource();
  const isOnClient = useSyncExternalStore(subscribeToNothing, isClient, isServer);
  const [tracked, setTracked] = useState<TrackedStart>(() => ({
    active,
    ...startNow({ clock, isOnClient }),
  }));
  let current = tracked;
  if (tracked.active !== active) {
    current = active ? { active, ...startNow({ clock, isOnClient }) } : { ...tracked, active };
    setTracked(current);
  }
  return {
    startedAt: current.startedAt,
    isGesture: current.isGesture,
    restart: () => {
      const startedAt = clock.now();
      setTracked((previous) => ({ ...previous, startedAt, isGesture: true }));
    },
  };
}

/**
 * What the regions of one project open share as it runs, for a region that mounts part way through it: whether the open
 * is over, and how far its status has counted. Read as a region mounts and written once it has committed, so it is no
 * state of any region and renders nothing.
 *
 * @public
 */
export type OpenWaitRecord = Readonly<{
  /** Whether the open is over: its model is drawn, or it is known that none will be. */
  isSettled: () => boolean;
  /** Ends the open: a wait that starts from now on is its own. */
  settle: () => void;
  /** The step the open's percentage was last in, if its status has drawn one. */
  progress: () => WaitProgressStep | undefined;
  /** Records the step the open's percentage is in, so another surface that shows the status carries on from it. */
  advance: (step: WaitProgressStep) => void;
}>;

/**
 * A record for an open that starts now. One per open, created where the open's clock is provided.
 *
 * @returns The record.
 * @public
 */
export function createOpenWaitRecord(): OpenWaitRecord {
  let isSettled = false;
  let progress: WaitProgressStep | undefined;
  return {
    isSettled: () => isSettled,
    settle() {
      isSettled = true;
    },
    progress: () => progress,
    advance(step) {
      progress = step;
    },
  };
}

/**
 * The project open the regions below its provider wait in (Progressive Loading Policy rules 16 and 17): when it
 * started on the wait clock, whether the workspace has been revealed yet, and what its regions share.
 *
 * @public
 */
export type OpenWait = Readonly<{
  /** The open's start on the wait clock: navigation start for the document's own open, the click for a later one. */
  startedAt: number;
  /** Whether the live workspace has replaced the frame's lanes. */
  isRevealed: boolean;
  /** What the open's regions share as it runs. */
  record: OpenWaitRecord;
}>;

/**
 * The open the regions below wait in. The workspace frame provides it, and the shared project's page once its model may
 * run; the live layouts mark it revealed. Absent anywhere else.
 *
 * @public
 */
export const openWaitContext = createContext<OpenWait | undefined>(undefined);

/**
 * Whether a wait that starts now belongs to the project open: before the workspace is revealed always, and after it
 * until the open is over, however long that takes. A person's click that opened the project still counts as active for a
 * few seconds (`navigator.userActivation`), so a gesture cannot tell a pane the open restored from one a person opened;
 * the model being drawn, which is what the open is for, bounds the group instead.
 *
 * @param open - The open, if any.
 * @returns `true` when the wait counts on the open's clock.
 */
export const isInOpen = (open: OpenWait | undefined): open is OpenWait =>
  open !== undefined && (!open.isRevealed || !open.record.isSettled());

/**
 * Ends the project open around this region once its outcome is known: the viewer calls it when its model is drawn, or
 * when it shows why there is none.
 *
 * @param isSettled - Whether the outcome is on screen.
 * @public
 */
export function useSettleOpenWait(isSettled: boolean): void {
  const record = useContext(openWaitContext)?.record;
  useEffect(() => {
    if (isSettled) {
      record?.settle();
    }
  }, [isSettled, record]);
}

/**
 * When a region's wait started, counted on the project open's clock when the wait is the open's own: the region's
 * first wait, running as it mounts, while the open runs ({@link isInOpen}). A region that takes over another's bars (a
 * lane of the frame, a pane's chunk) then draws them at once rather than 300 ms later, so one wait has one clock
 * however many mounts draw it. Every later wait, and a first wait that starts after the open (a pane opened later),
 * counts from its own start, as {@link useWaitStart} does.
 *
 * @param active - Whether the region is waiting now.
 * @returns The current wait's start, whether a gesture started it, and a restart for Retry.
 * @public
 */
export function useOpenWaitStart(active: boolean): WaitStart {
  const open = useContext(openWaitContext);
  const own = useWaitStart(active);
  const [isOpenWait, setIsOpenWait] = useState(() => active && isInOpen(open));
  if (isOpenWait && !active) {
    setIsOpenWait(false);
  }
  if (!isOpenWait || open === undefined) {
    return own;
  }
  return {
    startedAt: Math.min(open.startedAt, own.startedAt),
    isGesture: false,
    restart: () => {
      setIsOpenWait(false);
      own.restart();
    },
  };
}
