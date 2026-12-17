// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAllFlags,
  readFeatureAnswer,
  readFeatureState,
  resetFlagCache,
  resolveFlags,
  whenFeatureKnown,
} from '#flags/feature-flags.js';
import { featureFlagDefaults, featureFlagNames, flagRegistry } from '#flags/flag.constants.js';
import type { FlagDefinition } from '#flags/flag.constants.js';
import type { RemoteFlagClient } from '#flags/remote-flags.js';
import {
  connectRemoteFlags,
  disconnectRemoteFlags,
  failRemoteFlags,
  readRemoteFlagStatus,
  readRemoteFlagValues,
  releaseRemoteFlags,
  subscribeRemoteFlags,
} from '#flags/remote-flags.js';
import { useFeatureGate, useFeatureState } from '#flags/use-feature.js';

/** A PostHog client stand-in: `evaluate` plays a `/flags` response or a console override. */
function createClient(initial?: Record<string, string | boolean>): RemoteFlagClient & {
  readonly listenerCount: () => number;
  evaluate(variants: Record<string, string | boolean>): void;
} {
  let variants = initial;
  const listeners = new Set<() => void>();
  return {
    onFeatureFlags(callback) {
      listeners.add(callback);
      if (variants !== undefined) {
        callback();
      }
      return () => {
        listeners.delete(callback);
      };
    },
    featureFlags: { getFlagVariants: () => variants ?? {} },
    evaluate(next) {
      variants = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listenerCount: () => listeners.size,
  };
}

const emptyStorage: Pick<Storage, 'getItem'> = { getItem: () => null };

afterEach(() => {
  disconnectRemoteFlags();
  resetFlagCache();
});

describe('PostHog-backed flag registry', () => {
  it.each([
    ['onboarding', 'onboarding'],
    ['onboardingAutoOpen', 'onboarding-auto-open'],
  ] as const)('declares %s as a hidden flag following PostHog key %s, off by default', (name, key) => {
    const definition: FlagDefinition = flagRegistry[name];
    expect(definition.posthogKey).toBe(key);
    expect(definition.showInExperimental).toBe(false);
    expect(featureFlagDefaults[name]).toBe(false);
  });

  it('names only registered flags in requires', () => {
    for (const name of featureFlagNames) {
      const { requires }: FlagDefinition = flagRegistry[name];
      if (requires !== undefined) {
        expect(featureFlagNames).toContain(requires);
      }
    }
  });
});

describe('remote flag resolution', () => {
  it('resolves to defaults when PostHog is not configured or has not evaluated flags', () => {
    expect(readRemoteFlagValues()).toBeUndefined();
    expect(getAllFlags()).toStrictEqual(featureFlagDefaults);
    // A client that is connected but has not loaded flags yet changes nothing.
    connectRemoteFlags(createClient());
    expect(readRemoteFlagValues()).toBeUndefined();
    expect(resolveFlags().onboarding).toBe(false);
    // ...but the flag is not known yet, so no reader can take that default for "off".
    expect(readFeatureState('onboarding')).toBe('unknown');
  });

  it("prefers PostHog's evaluated value over the default once flags load", () => {
    connectRemoteFlags(createClient({ onboarding: true, 'onboarding-auto-open': 'test-variant', unrelated: true }));
    expect(resolveFlags().onboarding).toBe(true);
    expect(resolveFlags().onboardingAutoOpen).toBe(true);
    expect(readRemoteFlagValues()).toStrictEqual({ onboarding: true, onboardingAutoOpen: true });
  });

  it('keeps the default for a key PostHog did not return and honours an explicit false', () => {
    expect(resolveFlags(emptyStorage, { onboarding: false })).toMatchObject({
      onboarding: false,
      onboardingAutoOpen: false,
    });
  });

  it('ignores a stored local override for a hidden PostHog-backed flag', () => {
    const storage = { getItem: () => JSON.stringify({ onboarding: true, onboardingAutoOpen: true }) };
    expect(resolveFlags(storage, undefined)).toMatchObject({ onboarding: false, onboardingAutoOpen: false });
  });

  it('turns onboardingAutoOpen on only while onboarding is on', () => {
    const resolve = (remote: Parameters<typeof resolveFlags>[1]): boolean =>
      resolveFlags(emptyStorage, remote).onboardingAutoOpen;
    expect(resolve({ onboardingAutoOpen: true })).toBe(false);
    expect(resolve({ onboarding: false, onboardingAutoOpen: true })).toBe(false);
    expect(resolve({ onboarding: true, onboardingAutoOpen: true })).toBe(true);
    expect(resolve({ onboarding: true })).toBe(false);
  });

  it('follows re-evaluations and console overrides live, without a cache reset', () => {
    const client = createClient({ onboarding: false });
    connectRemoteFlags(client);
    expect(resolveFlags().onboarding).toBe(false);
    client.evaluate({ onboarding: true, 'onboarding-auto-open': true });
    expect(resolveFlags().onboarding).toBe(true);
    expect(resolveFlags().onboardingAutoOpen).toBe(true);
    client.evaluate({ onboarding: false, 'onboarding-auto-open': true });
    expect(resolveFlags().onboardingAutoOpen).toBe(false);
  });

  it('returns every PostHog-backed flag to its default when analytics are withdrawn or declined', () => {
    const client = createClient({ onboarding: true, 'onboarding-auto-open': true });
    connectRemoteFlags(client);
    expect(resolveFlags().onboarding).toBe(true);
    disconnectRemoteFlags();
    expect(client.listenerCount()).toBe(0);
    expect(getAllFlags()).toStrictEqual(featureFlagDefaults);
    // Evaluations after the withdrawal are not followed.
    client.evaluate({ onboarding: true });
    expect(resolveFlags().onboarding).toBe(false);
  });

  it('keeps defaults when the client throws while subscribing', () => {
    connectRemoteFlags({
      onFeatureFlags: () => {
        throw new Error('not ready');
      },
    });
    expect(getAllFlags()).toStrictEqual(featureFlagDefaults);
  });
});

describe('remote flag status', () => {
  /** A client that answers when told to, as a `/flags` response or a failed flag load would. */
  const createAnsweringClient = (): RemoteFlagClient & {
    answer(variants: Record<string, string | boolean>, errorsLoading?: boolean): void;
  } => {
    let variants: Record<string, string | boolean> | undefined;
    const listeners = new Set<Parameters<RemoteFlagClient['onFeatureFlags']>[0]>();
    return {
      onFeatureFlags(callback) {
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
      featureFlags: { getFlagVariants: () => variants ?? {} },
      answer(next, errorsLoading = false) {
        variants = next;
        for (const listener of listeners) {
          listener([], next, { errorsLoading });
        }
      },
    };
  };

  it('is pending while a connected client has not answered, then evaluated', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    expect(readRemoteFlagStatus()).toBe('pending');
    client.answer({ onboarding: true });
    expect(readRemoteFlagStatus()).toBe('evaluated');
  });

  it('is absent once analytics are withdrawn', () => {
    connectRemoteFlags(createAnsweringClient());
    disconnectRemoteFlags();
    expect(readRemoteFlagStatus()).toBe('absent');
  });

  /*
   * F2d: a failed flag load decides nothing about the visitor. PostHog keeps refreshing in the background, so the
   * source reports `failed`, which every consumer reads as `unknown`, and a later answer still counts.
   */
  it('is failed, not absent, when PostHog reports that loading the flags failed', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({}, true);
    expect(readRemoteFlagStatus()).toBe('failed');
  });

  it('reads a flag as unknown after a failed load, with the registry defaults for display reads', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true }, true);
    expect(readFeatureState('onboarding')).toBe('unknown');
    expect(readFeatureState('onboardingAutoOpen')).toBe('unknown');
    expect(readRemoteFlagValues()).toBeUndefined();
    expect(resolveFlags(emptyStorage)).toStrictEqual(featureFlagDefaults);
  });

  it('moves from failed to evaluated when a later PostHog refresh answers', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({}, true);
    const listener = vi.fn();
    const unsubscribe = subscribeRemoteFlags(listener);

    client.answer({ onboarding: true });

    expect(readRemoteFlagStatus()).toBe('evaluated');
    expect(readFeatureState('onboarding')).toBe('on');
    expect(listener).toHaveBeenCalled();
    client.answer({ onboarding: false });
    expect(readFeatureState('onboarding')).toBe('off');
    unsubscribe();
  });

  it('keeps an evaluated answer when a later PostHog refresh fails', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true });

    client.answer({ onboarding: true }, true);

    expect(readRemoteFlagStatus()).toBe('evaluated');
    expect(readFeatureState('onboarding')).toBe('on');
  });

  it('keeps whenFeatureKnown waiting through a failed load until a later refresh answers', async () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    const known = whenFeatureKnown('onboarding');

    client.answer({}, true);
    const stillWaiting = new Promise((resolve) => {
      setTimeout(resolve, 0, 'waiting');
    });
    await expect(Promise.race([known, stillWaiting])).resolves.toBe('waiting');

    client.answer({ onboarding: true });
    await expect(known).resolves.toBe(true);
  });

  /*
   * F2c: the analytics boundary releases the client when its admission effect re-runs or the boundary remounts, then
   * follows it again. Only a decision (withdrawal, no SDK, a failed load) may publish a final off.
   */
  it('never reads a flag PostHog answered on as off when the boundary releases and follows the client again', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true });
    const seen: string[] = [];
    const unsubscribe = subscribeRemoteFlags(() => {
      seen.push(readFeatureState('onboarding'));
    });

    releaseRemoteFlags();
    connectRemoteFlags(client);

    unsubscribe();
    expect(seen).not.toContain('off');
    expect(readFeatureState('onboarding')).toBe('on');
    expect(readRemoteFlagStatus()).toBe('evaluated');
  });

  it('follows the client again after a release', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true });
    releaseRemoteFlags();
    connectRemoteFlags(client);

    client.answer({ onboarding: false });

    expect(readFeatureState('onboarding')).toBe('off');
  });

  it('stops following a released client without publishing anything', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true });
    const listener = vi.fn();
    const unsubscribe = subscribeRemoteFlags(listener);

    releaseRemoteFlags();
    client.answer({ onboarding: false });

    unsubscribe();
    expect(listener).not.toHaveBeenCalled();
    expect(readFeatureState('onboarding')).toBe('on');
  });

  it('is pending again, not off, when a client is followed after a withdrawal', () => {
    const client = createAnsweringClient();
    connectRemoteFlags(client);
    client.answer({ onboarding: true });
    disconnectRemoteFlags();
    expect(readFeatureState('onboarding')).toBe('off');

    connectRemoteFlags(client);

    expect(readFeatureState('onboarding')).toBe('unknown');
  });

  it('starts unknown when another client is followed', () => {
    const first = createAnsweringClient();
    connectRemoteFlags(first);
    first.answer({ onboarding: true });

    connectRemoteFlags(createAnsweringClient());

    expect(readFeatureState('onboarding')).toBe('unknown');
  });

  it('is failed when the client throws while subscribing', () => {
    connectRemoteFlags({
      onFeatureFlags: () => {
        throw new Error('not ready');
      },
    });
    expect(readRemoteFlagStatus()).toBe('failed');
    expect(readFeatureState('onboarding')).toBe('unknown');
  });

  it('is failed when the SDK could not load, and absent on a decision', () => {
    failRemoteFlags();
    expect(readRemoteFlagStatus()).toBe('failed');
    disconnectRemoteFlags();
    expect(readRemoteFlagStatus()).toBe('absent');
  });
});

describe('useFeatureState with PostHog-backed flags', () => {
  it('should re-render when PostHog flags load, change and are withdrawn', () => {
    // Start from a decision (no client), as a page without analytics does, whatever ran before.
    disconnectRemoteFlags();
    const client = createClient();
    const render = vi.fn();
    const { result } = renderHook(() => {
      render();
      return useFeatureState('onboarding');
    });
    expect(result.current).toBe('off');

    act(() => {
      connectRemoteFlags(client);
    });
    expect(result.current).toBe('unknown');

    act(() => {
      client.evaluate({ onboarding: true });
    });
    expect(result.current).toBe('on');

    const renders = render.mock.calls.length;
    act(() => {
      // An unchanged evaluation (such as a reload after identify) does not re-render.
      client.evaluate({ onboarding: true, unrelated: false });
    });
    expect(render).toHaveBeenCalledTimes(renders);

    act(() => {
      client.evaluate({ onboarding: false });
    });
    expect(result.current).toBe('off');

    act(() => {
      client.evaluate({ onboarding: true });
    });
    act(() => {
      disconnectRemoteFlags();
    });
    expect(result.current).toBe('off');
  });
});

/*
 * F2d: a gate (a redirect away from a flagged page) acts only on an answer, before it has opened. A failed load opens
 * it, since nothing was decided, and once open it stays open whatever a later answer says.
 */
describe('useFeatureGate', () => {
  /** A client that answers when told to, or reports a failed load. */
  const createGateClient = (): RemoteFlagClient & {
    answer(variants: Record<string, boolean>, failed?: boolean): void;
  } => {
    let variants: Record<string, boolean> = {};
    let listener: Parameters<RemoteFlagClient['onFeatureFlags']>[0] | undefined;
    return {
      featureFlags: { getFlagVariants: () => variants },
      onFeatureFlags(callback) {
        listener = callback;
        return () => {
          listener = undefined;
        };
      },
      answer(next, failed = false) {
        variants = next;
        listener?.([], next, { errorsLoading: failed });
      },
    };
  };

  it('should wait while PostHog has not answered, open on a failed load and stay open on a later off', () => {
    const client = createGateClient();
    connectRemoteFlags(client);
    const { result } = renderHook(() => useFeatureGate('onboarding'));
    expect(result.current).toBe('waiting');

    act(() => {
      client.answer({}, true);
    });
    expect(result.current).toBe('open');

    act(() => {
      client.answer({ onboarding: false });
    });
    expect(result.current).toBe('open');
  });

  it('should close on an answered off before it opened', () => {
    const client = createGateClient();
    connectRemoteFlags(client);
    const { result } = renderHook(() => useFeatureGate('onboarding'));

    act(() => {
      client.answer({ onboarding: false });
    });
    expect(result.current).toBe('closed');
  });

  it('should stay open when PostHog answers off after answering on', () => {
    const client = createGateClient();
    connectRemoteFlags(client);
    const { result } = renderHook(() => useFeatureGate('onboarding'));
    act(() => {
      client.answer({ onboarding: true });
    });
    expect(result.current).toBe('open');

    act(() => {
      client.answer({ onboarding: false });
    });
    expect(result.current).toBe('open');
  });

  it('should close when no answer will come (analytics not admitted)', () => {
    disconnectRemoteFlags();
    const { result } = renderHook(() => useFeatureGate('onboarding'));
    expect(result.current).toBe('closed');
  });

  it('should wait in the server render', () => {
    failRemoteFlags();
    function gateProbe(): React.JSX.Element {
      return createElement('span', undefined, useFeatureGate('onboarding'));
    }
    expect(renderToString(createElement(gateProbe))).toBe('<span>waiting</span>');
  });
});

describe('three-valued flag state', () => {
  it('should keep a dependent flag unknown while the flag it requires is unknown', () => {
    const client = createClient();
    connectRemoteFlags(client);
    expect(readFeatureState('onboardingAutoOpen')).toBe('unknown');
    client.evaluate({ onboarding: false, 'onboarding-auto-open': true });
    expect(readFeatureState('onboardingAutoOpen')).toBe('off');
  });

  it('should treat a failed flag load as unknown: nothing was decided', () => {
    connectRemoteFlags({
      onFeatureFlags(callback) {
        callback([], {}, { errorsLoading: true });
        return () => undefined;
      },
    });
    expect(readFeatureState('onboarding')).toBe('unknown');
  });

  it('should tell a failed load from a pending one only through readFeatureAnswer', () => {
    const client = createClient();
    connectRemoteFlags(client);
    expect(readFeatureAnswer('onboarding')).toBe('pending');
    failRemoteFlags();
    expect(readFeatureAnswer('onboarding')).toBe('failed');
    expect(readFeatureAnswer('onboardingAutoOpen')).toBe('failed');
    expect(readFeatureAnswer('webGpu')).toBe('on');
  });

  it('should keep local flags known whatever the remote status', () => {
    connectRemoteFlags(createClient());
    expect(readFeatureState('webGpu')).toBe('on');
    expect(readFeatureState('machines')).not.toBe('unknown');
  });

  it('should resolve whenFeatureKnown once PostHog answers, and at once when already known', async () => {
    const client = createClient();
    connectRemoteFlags(client);
    const known = whenFeatureKnown('onboarding');
    client.evaluate({ onboarding: true });
    await expect(known).resolves.toBe(true);
    await expect(whenFeatureKnown('onboardingAutoOpen')).resolves.toBe(false);
  });
});

describe('server rendering', () => {
  it('should render every flag as unknown even when PostHog has evaluated a flag on', () => {
    connectRemoteFlags(createClient({ onboarding: true }));
    function onboardingProbe(): React.JSX.Element {
      return createElement('span', undefined, useFeatureState('onboarding'));
    }
    expect(renderToString(createElement(onboardingProbe))).toBe('<span>unknown</span>');
  });
});
