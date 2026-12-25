/** Device-local candidate consent coordination, never portable project state. */
import type { WorkingCopyId } from '@taucad/project-core/project-id';

export const candidateConsentChannelName = 'tau-geospec-candidate-consent';

/**
 * Serialize opt-out with the final remote publication lease. Keyed by the working copy whose repository it guards
 * (project identity W5, audit row 23): the copy's route key, which a migrated copy shares with its project id.
 */
export const withCandidateConsentLock = async <T>(routeKey: string, work: () => Promise<T>): Promise<T> => {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    throw new Error('GeoSpec candidate sharing requires browser Web Locks.');
  }
  return navigator.locks.request(`tau-geospec-candidate-consent:${routeKey}`, work);
};

/** Wake an in-flight bounded fetch when this device turns sharing off. */
export const announceCandidateConsent = (projectId: WorkingCopyId, enabled: boolean): void => {
  if (typeof BroadcastChannel === 'undefined') {
    return;
  }
  const channel = new BroadcastChannel(candidateConsentChannelName);
  channel.postMessage({ projectId, enabled });
  channel.close();
};
