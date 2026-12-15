/**
 * A viewer's opt-in before someone else's model code runs on this origin (§4.10). The grant lasts for this tab's
 * session and is keyed by where the code came from: a share slug, or a repository for an import preview.
 * Interim control until model code runs on a separate sandbox origin.
 */
const runConsentStorageKey = (consentKey: string): string => `tau:shared-run-consent:${consentKey}`;

/** Whether this session already chose to run the code behind `consentKey`. */
export const hasSessionRunConsent = (consentKey: string): boolean => {
  try {
    return globalThis.sessionStorage.getItem(runConsentStorageKey(consentKey)) === 'granted';
  } catch {
    return false;
  }
};

/** Remember for this session that the viewer chose to run the code behind `consentKey`. */
export const rememberSessionRunConsent = (consentKey: string): void => {
  try {
    globalThis.sessionStorage.setItem(runConsentStorageKey(consentKey), 'granted');
  } catch {
    // Storage can be unavailable (private mode, quota); the gesture still counts for this page.
  }
};
