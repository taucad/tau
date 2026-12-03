/**
 * The trust switch (E1b): whether a realm answers from rows at all. Enabled only when the option is `on`, the engine
 * is one the table allows, registration was trusted and Web Locks are present; otherwise the view's trust methods are
 * `undefined` and revisions runs today's path (ruling 1).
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
 * Whether trust is on for this realm: the option is `on`, the engine table allows the engine, registration chose a
 * trusted key, and the realm has Web Locks. Any one false turns it off.
 *
 * @internal
 * @param input - The option, the engine, the registration and the Web Locks.
 * @returns Whether the realm answers from rows.
 */
export const trustEnabled = ({ mode, engine, registered, webLocks }: TrustSwitchInput): boolean =>
  mode === 'on' && trustEngines[engine] && registered && webLocks;

/**
 * The engine a user agent names. Blink by its `Chrome/` or `Chromium/` token, which every Chromium-family browser
 * (Chrome, Edge, Brave, Opera) sends (ruling 13); Gecko by `Firefox/` or `Gecko/` without `like Gecko`; WebKit by
 * `AppleWebKit/` with neither. iOS browsers are WebKit whatever they call themselves (`CriOS/`, `FxiOS/`, `EdgiOS/`).
 *
 * @internal
 * @param userAgent - The worker's `navigator.userAgent`, if it has one.
 * @returns The engine, or `unknown`.
 */
export const engineOf = (userAgent: string | undefined): TrustEngine => {
  if (userAgent === undefined) {
    return 'unknown';
  }
  if (/\b(?:CriOS|FxiOS|EdgiOS|OPiOS)\//u.test(userAgent)) {
    return 'webkit';
  }
  if (/\b(?:Chrome|Chromium|HeadlessChrome)\//u.test(userAgent)) {
    return 'blink';
  }
  if (/\bFirefox\//u.test(userAgent) || (/\bGecko\//u.test(userAgent) && !/like Gecko/u.test(userAgent))) {
    return 'gecko';
  }
  return /\bAppleWebKit\//u.test(userAgent) ? 'webkit' : 'unknown';
};
