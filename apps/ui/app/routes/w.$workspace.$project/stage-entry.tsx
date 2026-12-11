/**
 * The model on screen: the entry of the view the phone stage shows. A pane that shows one model at a time follows it
 * (Mobile UI Policy, Rule 14), through the shared panes' host (`useStageEntryPath`).
 */
import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { DockviewApi } from 'dockview-react';
import { useProject } from '#hooks/use-project.js';

const StageEntryContext = createContext<string | undefined>(undefined);

const subscribeToNothing = (): (() => void) => () => undefined;
const noView = (): string | undefined => undefined;

/**
 * Provides the entry of the stage's shown view to the panes below it.
 *
 * @param props - The stage's viewer dock, once it is ready, and the subtree.
 * @returns The provider.
 */
export function StageEntryProvider({
  viewerApi,
  children,
}: {
  readonly viewerApi: DockviewApi | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (viewerApi === undefined) {
        return subscribeToNothing();
      }
      const active = viewerApi.onDidActivePanelChange(onChange);
      const layout = viewerApi.onDidLayoutChange(onChange);
      return () => {
        active.dispose();
        layout.dispose();
      };
    },
    [viewerApi],
  );
  const activeViewId = useSyncExternalStore(
    subscribe,
    viewerApi === undefined ? noView : () => viewerApi.activePanel?.id,
    noView,
  );
  const { viewEntryPaths } = useProject();
  const entryPath = activeViewId === undefined ? undefined : (viewEntryPaths.get(activeViewId) ?? undefined);
  return <StageEntryContext value={entryPath}>{children}</StageEntryContext>;
}

/**
 * The entry of the view the stage shows, or `undefined` outside a phone stage or while it shows no model.
 *
 * @returns The entry path.
 */
export function useStageEntryPath(): string | undefined {
  return useContext(StageEntryContext);
}
