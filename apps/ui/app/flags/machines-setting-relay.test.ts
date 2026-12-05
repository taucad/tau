import { describe, expect, it, vi } from 'vitest';
import { relayMachinesSetting } from '#flags/machines-setting-relay.js';

const harness = (initial: boolean) => {
  const state = { on: initial };
  const setting = vi.fn(async (_enabled: boolean) => undefined);
  let listener: (() => void) | undefined;
  const stop = relayMachinesSetting({
    bridge: () => ({ machines: { setting } }),
    isOn: () => state.on,
    subscribe: (next) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  return {
    setting,
    stop,
    change: (on: boolean) => {
      state.on = on;
      listener?.();
    },
  };
};

describe('relayMachinesSetting', () => {
  it('sends the setting at start and each time it changes, once per change', () => {
    const relay = harness(true);
    expect(relay.setting).toHaveBeenCalledExactlyOnceWith(true);
    relay.change(true);
    expect(relay.setting).toHaveBeenCalledOnce();
    relay.change(false);
    expect(relay.setting).toHaveBeenLastCalledWith(false);
    expect(relay.setting).toHaveBeenCalledTimes(2);
    relay.stop();
  });

  it('does nothing without a desktop bridge', () => {
    const subscribe = vi.fn(() => () => undefined);
    relayMachinesSetting({ bridge: () => undefined, isOn: () => true, subscribe });
    expect(subscribe).toHaveBeenCalledOnce();
  });
});
