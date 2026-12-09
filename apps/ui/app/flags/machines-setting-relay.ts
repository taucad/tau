import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { isFeatureEnabled } from '#flags/feature-flags.js';
import { subscribeFeatureFlags } from '#flags/use-feature.js';

/** What the relay needs: the bridge and the flag store, injectable for tests. */
export type MachinesSettingRelayOptions = {
  readonly bridge?: () => { readonly machines: { setting(enabled: boolean): Promise<void> } } | undefined;
  readonly isOn?: () => boolean;
  readonly subscribe?: (listener: () => void) => () => void;
};

/**
 * Tell the desktop services utility the person's Machines setting now and on every change, so the agent's machine
 * tools follow it at once, an agent connection that is already open included. Each agent connection also carries the
 * setting; this covers the time between connections. Outside the desktop app there is no bridge and it does nothing.
 *
 * @param options - Overrides, for tests.
 * @returns The unsubscribe.
 */
export const relayMachinesSetting = (options: MachinesSettingRelayOptions = {}): (() => void) => {
  const bridge = options.bridge ?? desktopBridge;
  const isOn = options.isOn ?? (() => isFeatureEnabled('machines'));
  let sent: boolean | undefined;
  const send = async (): Promise<void> => {
    const machines = bridge()?.machines;
    if (machines === undefined) {
      return;
    }
    const enabled = isOn();
    if (enabled === sent) {
      return;
    }
    sent = enabled;
    try {
      await machines.setting(enabled);
    } catch {
      /* Unsent: the next change, or the next agent connection, tells the utility again. */
      if (sent === enabled) {
        sent = undefined;
      }
    }
  };
  /* Nobody awaits a flag change, and a lost send is retried by the next change. */
  const onChange = (): void => {
    void send();
  };
  onChange();
  return (options.subscribe ?? subscribeFeatureFlags)(onChange);
};
