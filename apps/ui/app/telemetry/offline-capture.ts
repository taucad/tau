/**
 * The capture the offline page side reports through (offline PWA blueprint revision 7, OW9 item 4; Observability), and
 * the analytics boundary's decision with it.
 *
 * The one capture is private to the analytics boundary (`posthog-analytics-provider.tsx`), which is shared with the
 * desktop renderer, and the desktop payload must not carry `app/offline/`. So the boundary hands its capture here, as
 * it does to the onboarding baseline and the attachment intake counter, and `app/offline/offline-telemetry.ts`
 * subscribes. It imports only the fan-out primitive (`@taucad/events`, event fan-out policy rule 1).
 *
 * The decision has three states. `undecided` is not a decision: the hydration render, or consent given while the SDK
 * is still loading, and the state before the boundary has called at all. `admitted` carries the capture. `declined`:
 * consent refused or not yet given, or no API key.
 *
 * @module
 */
import { Topic } from '@taucad/events';

/** Captures one event and says whether it was handed to PostHog. */
export type OfflineCapture = (event: string, properties: Readonly<Record<string, unknown>>) => boolean;

/** The analytics boundary's decision, as the offline telemetry follows it. */
export type OfflineCaptureDecision = 'undecided' | 'admitted' | 'declined';

/** The decision now, with the capture while admitted. */
export type OfflineCaptureState =
  | Readonly<{ decision: 'undecided'; capture?: undefined }>
  | Readonly<{ decision: 'declined'; capture?: undefined }>
  | Readonly<{ decision: 'admitted'; capture: OfflineCapture }>;

let state: OfflineCaptureState = { decision: 'undecided' };
const changes = new Topic<OfflineCaptureState>({ name: 'OfflineCapture.changes' });

const publish = (next: OfflineCaptureState): void => {
  state = next;
  changes.emit(next);
};

/**
 * The boundary admitted analytics and its SDK has loaded: hand over the capture.
 *
 * @param capture - The boundary's capture.
 */
export const admitOfflineCapture = (capture: OfflineCapture): void => {
  publish({ decision: 'admitted', capture });
};

/** The boundary is inactive (consent refused or not given, or no API key): a decision. */
export const declineOfflineCapture = (): void => {
  publish({ decision: 'declined' });
};

/** The boundary's effect cleaned up (a re-run or an unmount): not a decision, so the offline telemetry holds. */
export const releaseOfflineCapture = (): void => {
  publish({ decision: 'undecided' });
};

/**
 * The decision now.
 *
 * @returns The state, with the capture while admitted.
 */
export const readOfflineCapture = (): OfflineCaptureState => state;

/**
 * Follow the decision.
 *
 * @param listener - Called with each new state.
 * @returns The unsubscribe.
 */
export const subscribeOfflineCapture = (listener: (next: OfflineCaptureState) => void): (() => void) =>
  changes.subscribe(listener);
