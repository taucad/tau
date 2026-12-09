import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useProjectManager } from '#hooks/use-project-manager.js';
import type { AppUiPreferences } from '@taucad/project-library/types/project-library-io.types';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

export const appUiPreferencesQueryKey = ['app-ui-preferences'] as const;

type AppUiPreferencesResult = {
  readonly preferences: AppUiPreferences;
  readonly isProjectExpanded: (workingCopyId: WorkingCopyId, isActive: boolean) => boolean;
  readonly setProjectDisclosure: (
    workingCopyId: WorkingCopyId,
    expanded: boolean | undefined,
  ) => Promise<AppUiPreferences | undefined>;
  readonly isLoading: boolean;
  readonly error: Error | undefined;
};

/** Browser-local app chrome preferences backed by the existing object-store worker. */
export function useAppUiPreferences(): AppUiPreferencesResult {
  const queryClient = useQueryClient();
  const {
    getAppUiPreferences,
    setProjectDisclosure: setProjectDisclosureInManager,
    isLoading: isWorkerLoading,
  } = useProjectManager();
  const { data, isLoading, error } = useQuery({
    queryKey: appUiPreferencesQueryKey,
    queryFn: getAppUiPreferences,
    enabled: !isWorkerLoading,
  });
  const preferences: AppUiPreferences = data ?? { id: 'singleton', projectDisclosure: {} };

  /* Disclosure is a working copy's (project identity blueprint, audit row 15): two copies expand on their own. */
  const isProjectExpanded = useCallback(
    (workingCopyId: WorkingCopyId, isActive: boolean): boolean =>
      preferences.projectDisclosure[workingCopyId] ?? isActive,
    [preferences.projectDisclosure],
  );

  const setProjectDisclosure = useCallback(
    async (workingCopyId: WorkingCopyId, expanded: boolean | undefined): Promise<AppUiPreferences | undefined> => {
      const updated = await setProjectDisclosureInManager(workingCopyId, expanded);
      if (updated) {
        void queryClient.invalidateQueries({ queryKey: appUiPreferencesQueryKey });
      }
      return updated;
    },
    [queryClient, setProjectDisclosureInManager],
  );

  return {
    preferences,
    isProjectExpanded,
    setProjectDisclosure,
    isLoading: isWorkerLoading || isLoading,
    error: error instanceof Error ? error : undefined,
  };
}
