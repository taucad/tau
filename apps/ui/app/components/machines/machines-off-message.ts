import { machinesDesktopOnlyMessage, machinesDisabledMessage } from '@taucad/types/constants';
import { isDesktopTarget } from '#lib/build-target.js';

/**
 * Why machines are unavailable here: on desktop, how to turn the setting on; on the web, which has no machine host and
 * no Machines setting, that only the desktop app offers them.
 *
 * @returns The message.
 */
export const machinesOffMessage = (): string =>
  isDesktopTarget() ? machinesDisabledMessage : machinesDesktopOnlyMessage;
