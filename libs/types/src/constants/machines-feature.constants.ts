/**
 * Explain a machine capability withheld because the Machines setting is off. Machines are off by default and turned on
 * from Settings → Experimental.
 * @public
 */
export const machinesDisabledMessage = 'Machines are off. Turn them on in Settings → Experimental.';

/**
 * Explain a machine capability on a surface that cannot host machines (the web build): only the desktop app offers the
 * Machines setting.
 * @public
 */
export const machinesDesktopOnlyMessage = 'Machines are available in the Tau desktop app.';

/**
 * Why machines are unavailable here: on desktop, how to turn the setting on; elsewhere, which has no machine host and
 * no Machines setting, that only the desktop app offers them.
 *
 * @param isDesktop - Whether the caller runs in the desktop app.
 * @returns The message.
 * @public
 */
export const machinesOffMessage = (isDesktop: boolean): string =>
  isDesktop ? machinesDisabledMessage : machinesDesktopOnlyMessage;
