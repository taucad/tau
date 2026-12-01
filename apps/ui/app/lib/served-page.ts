/**
 * A page a `tau serve` daemon served is a window on one project: the folder the daemon was started on (operator
 * ruling Q1 of the served-folder work, option A). There is no Home library on it and no creation-location picker;
 * `/`, `/projects` and `/projects/new` open the served project.
 *
 * The page's one node root is the served folder's parent, confined by the daemon to the folder's own name
 * (`nodeHost()`), so on such a page "a project on the node backend" and "the served project" are the same project.
 * Projects in this origin's browser storage are not listed there: a run for one would be placed on the daemon, which
 * works only in its folder.
 */
import type { ProjectLocator } from '@taucad/filesystem';
import { isServedPage } from '@taucad/files-ui/filesystem/node-host';

/**
 * Whether a project is listed on this page.
 *
 * @param locator - Where discovery found the project.
 * @param served - Whether a daemon served this page; read from its marker cookie when omitted.
 * @returns Every project on any other page; on a served page, only the served folder's.
 * @public
 */
export const isListedOnThisPage = (locator: ProjectLocator, served: boolean = isServedPage()): boolean =>
  !served || locator.backend === 'node';

/**
 * Whether a project's directory is the folder a daemon serves, which the page may not rename, move, duplicate beside
 * itself or delete: the person pointed `tau serve` at that folder, and the daemon confines the page to it.
 *
 * @param locator - Where discovery found the project, when known.
 * @param served - Whether a daemon served this page; read from its marker cookie when omitted.
 * @returns `true` for the served project on a served page.
 * @public
 */
export const isServedProjectLocator = (
  locator: ProjectLocator | undefined,
  served: boolean = isServedPage(),
): boolean => served && locator?.backend === 'node';
