/**
 * The trust switch (E1b): whether a realm answers from rows at all. Enabled only when the option is `on`, the engine
 * is one the table allows, registration was trusted and Web Locks are present; otherwise the view's trust methods are
 * `undefined` and revisions runs today's path (ruling 1).
 *
 * The contract stubs answer "off": E1b-2 builds the switch.
 *
 * @module
 */

/** The `trust` option: off by default; on asks for trust where the switch allows it. @internal */
export type TrustMode = 'off' | 'on';

/** A browser engine, as the worker's user agent names it. @internal */
export type TrustEngine = 'blink' | 'gecko' | 'webkit' | 'unknown';

/** What the switch decides from. @internal */
export type TrustSwitchInput = Readonly<{
  mode: TrustMode;
  engine: TrustEngine;
  /** Whether registration chose a trusted key (`KeyChoice.trusted`). */
  registered: boolean;
  /** Whether the realm has Web Locks. */
  webLocks: boolean;
}>;

/**
 * The engines trust may be on in. Blink only, covering the Chromium family (Chrome, Edge, Brave, Opera), whose OPFS
 * implementation is the same (ruling 13): the canary was measured against deployed builds in Chromium (E0-c), and trust
 * stays off on an engine until its canary run is recorded. Firefox and Safari proper are owed.
 *
 * @internal
 */
export const trustEngines: Readonly<Record<TrustEngine, boolean>> = {
  blink: true,
  gecko: false,
  webkit: false,
  unknown: false,
};

/**
 * Whether trust is on for this realm. Contract stub: always off until E1b-2 builds it.
 *
 * @internal
 * @returns Always `false`.
 */
export const trustEnabled: (input: TrustSwitchInput) => boolean = () => false;

/**
 * The engine a user agent names. Contract stub: always `unknown` until E1b-2 builds it.
 *
 * @internal
 * @returns Always `'unknown'`.
 */
export const engineOf: (userAgent: string | undefined) => TrustEngine = () => 'unknown';
