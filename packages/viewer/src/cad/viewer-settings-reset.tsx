import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/** One part of viewer settings that "Reset viewer settings" also restores, such as a kernel's settings. */
type ResetPart = Readonly<{ isChanged: boolean; reset: () => void }>;

/**
 * The parts of viewer settings outside the menu's own rows (a kernel's settings) that the one "Reset viewer settings"
 * action restores too (OP17): each part reports whether it differs from its defaults and how to reset it.
 *
 * @internal
 */
export type ViewerSettingsResetParts = Readonly<{
  set: (id: string, part: ResetPart) => void;
  remove: (id: string) => void;
  subscribe: (listener: () => void) => () => void;
  /** Whether any part differs from its defaults. */
  isChanged: () => boolean;
  /** Resets every part. */
  reset: () => void;
}>;

const createResetParts = (): ViewerSettingsResetParts => {
  const parts = new Map<string, ResetPart>();
  const listeners = new Set<() => void>();
  let changed = false;
  const publish = (): void => {
    const next = [...parts.values()].some((part) => part.isChanged);
    if (next !== changed) {
      changed = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };
  return {
    set(id, part) {
      parts.set(id, part);
      publish();
    },
    remove(id) {
      if (parts.delete(id)) {
        publish();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isChanged: () => changed,
    reset() {
      for (const part of parts.values()) {
        if (part.isChanged) {
          part.reset();
        }
      }
    },
  };
};

const resetPartsContext = createContext<ViewerSettingsResetParts | undefined>(undefined);

/**
 * The menu's store of reset parts, and its provider.
 *
 * @returns The store, its changed state and the provider to put around the menu's rows.
 * @internal
 */
export function useViewerSettingsResetParts(): Readonly<{
  parts: ViewerSettingsResetParts;
  isChanged: boolean;
  Provider: typeof resetPartsContext.Provider;
}> {
  const [parts] = useState(createResetParts);
  const isChanged = useSyncExternalStore(parts.subscribe, parts.isChanged, parts.isChanged);
  return { parts, isChanged, Provider: resetPartsContext.Provider };
}

/**
 * Joins a part of viewer settings to the menu's one reset. Outside viewer settings it joins nothing.
 *
 * @param isChanged - Whether the part differs from its defaults.
 * @param reset - Restores the part's defaults.
 * @returns Whether the part joined a menu's reset; a part that did not offers its own.
 * @internal
 */
export function useViewerSettingsResetPart(isChanged: boolean, reset: () => void): boolean {
  const parts = useContext(resetPartsContext);
  const id = useId();
  const resetRef = useRef(reset);
  useLayoutEffect(() => {
    resetRef.current = reset;
  });
  useLayoutEffect(() => {
    parts?.set(id, {
      isChanged,
      reset: () => {
        resetRef.current();
      },
    });
  }, [parts, id, isChanged]);
  useLayoutEffect(() => {
    if (!parts) {
      return;
    }
    return () => {
      parts.remove(id);
    };
  }, [parts, id]);
  return parts !== undefined;
}
