import type {
  CodeLoadWorkerTags,
  readCodeLoadWorkerTags as readWebCodeLoadWorkerTags,
  readCodeLoadWorkerTagsNow as readWebCodeLoadWorkerTagsNow,
} from '#offline/code-load-tags.js';

/**
 * Desktop stand-in for `#offline/code-load-tags.js` (offline-first course review R7). The desktop renderer registers
 * no service worker (progressive loading rule 12) and must not carry `app/offline/` (`check-desktop-payload.mts`), so
 * every code-load failure is reported as from an uncontrolled page: `controlled` = `false`, `version_whole` =
 * `unknown`, the web module's own answer when no worker controls the page. It lives outside `app/offline/` because the
 * desktop payload check forbids that whole directory.
 */
const uncontrolled: CodeLoadWorkerTags = {
  controlled: 'false',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- A Sentry tag name, filtered on by operators.
  version_whole: 'unknown',
};

/**
 * The tags without asking a worker: always those of an uncontrolled page.
 *
 * @returns The tags.
 */
export const readCodeLoadWorkerTagsNow: typeof readWebCodeLoadWorkerTagsNow = () => uncontrolled;

/**
 * The tags for one failure: no worker to ask, so the same as {@link readCodeLoadWorkerTagsNow}. Never rejects.
 *
 * @returns The tags.
 */
export const readCodeLoadWorkerTags: typeof readWebCodeLoadWorkerTags = async () => uncontrolled;
