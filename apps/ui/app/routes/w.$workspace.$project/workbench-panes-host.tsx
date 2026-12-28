import { useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import { randomUuid } from '@taucad/utils/id';
import { WorkbenchPanesHostProvider } from '@taucad/workbench-panes/host/workbench-host';
import type { WorkbenchPanesHost, WorkbenchUnit } from '@taucad/workbench-panes/host/workbench-host';
import type { UsePaneSetting } from '@taucad/workbench-panes/host/pane-settings';
import type { ModelLayerView } from '@taucad/workbench-panes/model/model-source';
import { findEntryGraphics, listGeometryEntryPaths } from '@taucad/workbench-panes/units/geometry-units';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { useProject } from '#hooks/use-project.js';
import { useStageEntryPath } from '#routes/w.$workspace.$project/stage-entry.js';

/** An entry's file icon, as the Editor's tabs and Open files rows draw it. */
const renderUnitIcon = (entryPath: string): ReactNode => (
  <FileExtensionIcon filename={entryPath} className='size-4 shrink-0' />
);

/**
 * The project's geometry entries as shared panes list them: every admitted unit, the main entry and every entry a
 * view shows, main first, each with the graphics of the view showing it.
 *
 * @returns The units.
 */
export function useProjectWorkbenchUnits(): readonly WorkbenchUnit[] {
  const { geometryUnits, mainEntryPath, viewGraphics, viewRecords, viewEntryPaths } = useProject();
  return useMemo(
    () =>
      listGeometryEntryPaths(geometryUnits, viewRecords, mainEntryPath).map(
        (entryPath): WorkbenchUnit => ({
          entryPath,
          graphicsRef: findEntryGraphics(viewGraphics, viewEntryPaths, entryPath),
        }),
      ),
    [geometryUnits, mainEntryPath, viewGraphics, viewEntryPaths, viewRecords],
  );
}

/**
 * Every open view as the Model pane's Layers section may offer it: each view's own graphics, so each pane keeps its
 * own layers (electronics viewer charter W9, D12). The section lists those whose drawing names layers.
 *
 * @returns The views, titled by their name, else their file's name.
 */
export function useProjectLayerViews(): readonly ModelLayerView[] {
  const { viewGraphics, viewRecords, viewEntryPaths } = useProject();
  return useMemo(
    () =>
      [...viewGraphics].map(([viewId, graphicsRef]): ModelLayerView => {
        const entryPath = viewEntryPaths.get(viewId) ?? undefined;
        const fileName = entryPath?.split('/').at(-1);
        const name = viewRecords.get(viewId)?.name;
        return {
          title: [name, fileName].filter((part) => part !== undefined).join(' · ') || 'View',
          graphicsRef,
        };
      }),
    [viewEntryPaths, viewGraphics, viewRecords],
  );
}

/**
 * Claims the entries' geometry units for as long as a pane shows them, so the project keeps them rendered, each under
 * its entry's render timeout.
 *
 * @returns The claim function the shared panes call.
 */
export function useProjectUnitClaims(): NonNullable<WorkbenchPanesHost['claimUnits']> {
  const { projectRef, entriesRecord } = useProject();
  return useCallback(
    (entryPaths: readonly string[]) => {
      const claims = entryPaths.map((entryPath) => {
        const claimId = randomUuid();
        projectRef.send({
          type: 'claimGeometryUnit',
          claimId,
          entryPath,
          operationTimeout: entriesRecord?.entries[entryPath]?.renderTimeout,
        });
        return claimId;
      });
      return () => {
        for (const claimId of claims) {
          projectRef.send({ type: 'releaseGeometryUnit', claimId });
        }
      };
    },
    [entriesRecord, projectRef],
  );
}

/**
 * The pane sources one mount offers. `usePaneSetting` is required, so each mount states whether its panes keep the
 * person's settings (`usePaneSetting` from `#preferences/use-pane-setting.js`) or keep them only while mounted
 * (`undefined`). The person record stays off the project route's critical path, so only a lazily loaded pane's mount
 * passes the hook.
 */
export type ProjectWorkbenchPaneSources = Omit<
  WorkbenchPanesHost,
  'useUnits' | 'claimUnits' | 'useStageEntryPath' | 'renderUnitIcon' | 'usePaneSetting'
> &
  Readonly<{ usePaneSetting: UsePaneSetting | undefined }>;

/**
 * Provides the shared panes with the project's units, claims and the given pane sources.
 *
 * @param props - The pane sources this subtree offers, and the panes.
 * @returns The provider.
 */
export function ProjectWorkbenchPanesHost({
  sources,
  children,
}: {
  readonly sources: ProjectWorkbenchPaneSources;
  readonly children: ReactNode;
}): React.JSX.Element {
  const claimUnits = useProjectUnitClaims();
  const host = useMemo(
    (): WorkbenchPanesHost => ({
      ...sources,
      useUnits: useProjectWorkbenchUnits,
      claimUnits,
      useStageEntryPath,
      renderUnitIcon,
    }),
    [claimUnits, sources],
  );
  return <WorkbenchPanesHostProvider value={host}>{children}</WorkbenchPanesHostProvider>;
}
