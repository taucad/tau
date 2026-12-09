import type { ErrorInfo } from 'react';
import { isRouteErrorResponse } from 'react-router';
import type { ErrorDetails } from '#lib/error-details.js';
import { reportUiError } from '#lib/error-reporting.js';
import { isStaleModuleError, recoverFromCaughtError } from '#lib/stale-build-recovery.js';

/** What React hands each root error hook beside the error. */
type RootErrorInfo = Readonly<Pick<ErrorInfo, 'componentStack'>>;

/**
 * The `react` context of a React error event: the component stack React recorded, as Sentry's
 * `reactErrorHandler` attaches it.
 *
 * @param errorInfo - What React passed with the error.
 * @returns The details to report the error with.
 */
export const reactErrorDetails = (errorInfo: RootErrorInfo): ErrorDetails =>
  errorInfo.componentStack ? { contexts: { react: { componentStack: errorInfo.componentStack } } } : {};

/** A thrown value that is not an object, as reported and logged: its type, never its text, which may be content (TPI-5). */
export class NonObjectThrown extends Error {
  public override readonly name = 'NonObjectThrown';

  /** @param thrown - The value thrown, kept as the cause for the console only. */
  public constructor(thrown: unknown) {
    super(`A ${thrown === null ? 'null' : typeof thrown} was thrown`, { cause: thrown });
  }
}

/**
 * The value to report and log for what React handed over: an object as it is, anything else as a
 * {@link NonObjectThrown}. A primitive carries no details, so it escapes the reporter's dedupe, and its text would be
 * sent and logged verbatim.
 */
const reportable = (error: unknown): unknown =>
  (typeof error === 'object' && error !== null) || typeof error === 'function' ? error : new NonObjectThrown(error);

/**
 * Hand one React error to its owner: a module load failure to the stale-build recovery (which reports it once it
 * is decided genuine), a route error response to the route error page (which knows which statuses are reportable),
 * and anything else to `reportUiError` with React's component stack. `reportUiError` reports a value once, so a
 * boundary or the error page reporting the same error again costs nothing.
 *
 * @param error - The value React caught, did not catch, or recovered from.
 * @param errorInfo - What React passed with it.
 */
export const reportReactError = (error: unknown, errorInfo: RootErrorInfo): void => {
  if (isStaleModuleError(error)) {
    recoverFromCaughtError(error);
    return;
  }
  if (isRouteErrorResponse(error)) {
    return;
  }
  // async-iife: bootstrap -- React's error hooks cannot await; reporting never rejects.
  void reportUiError(reportable(error), reactErrorDetails(errorInfo));
};

/**
 * The `hydrateRoot` error hooks (SB4): every error React sees is reported once, with its component stack, and
 * keeps React's console output. Replacing `onUncaughtError` and `onRecoverableError` means React no longer
 * rethrows these to `window`, so the global handlers never report them a second time.
 */
export const reactRootErrorHooks = {
  onCaughtError(error: unknown, errorInfo: RootErrorInfo): void {
    /*
     * React calls this before the catching boundary's componentDidCatch, in the same commit. Reporting a microtask
     * later lets the boundary record its details first, a chat part's dedupe key among them, so this copy is
     * dropped as a duplicate rather than sent with the original message, even on a hidden page, where
     * `reportUiError` captures at once.
     */
    queueMicrotask(() => {
      reportReactError(error, errorInfo);
    });
    console.error(reportable(error), errorInfo.componentStack);
  },
  onUncaughtError(error: unknown, errorInfo: RootErrorInfo): void {
    reportReactError(error, errorInfo);
    console.error(reportable(error), errorInfo.componentStack);
  },
  onRecoverableError(error: unknown, errorInfo: RootErrorInfo): void {
    reportReactError(error, errorInfo);
    console.error(reportable(error), errorInfo.componentStack);
  },
};
