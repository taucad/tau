/**
 * The app's binding of the project listing hook (`@taucad/project-library/hooks/use-projects`): it passes the project
 * manager, the chat session store and this device's view exceptions, read through their app modules, so a suite that
 * mocks `#hooks/use-project-manager` or `#hooks/chat-session-store-provider` reaches the hook through them.
 *
 * On a page a `tau serve` daemon served, the listing is the served project alone (`isListedOnThisPage`): the library,
 * the sidebar and slug resolution all read it here, so a project in this origin's browser storage neither lists nor
 * resolves there.
 */
import { useMemo } from 'react';
import { useProjects as useProjectListing } from '@taucad/project-library/hooks/use-projects';
import type { ProjectScope } from '@taucad/project-library/types/project-library.types';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { viewExceptions } from '#workbench-records/view-exceptions.js';
import { isListedOnThisPage } from '#lib/served-page.js';
import { isServedPage } from '@taucad/files-ui/filesystem/node-host';

// oxlint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- let types be inferred
export function useProjects(options?: { scope?: ProjectScope }) {
  const chatSessions = useChatSessionStore();
  const projectManager = useProjectManager();
  const listing = useProjectListing({ projectManager, chatSessions, viewExceptions }, options);
  /* The marker cookie is set by the daemon's shell response and never changes for the page's life. */
  const served = isServedPage();
  /* Kept while the listing's arrays are: a new array on every render re-renders each reader (U2). */
  const projects = useMemo(
    () =>
      served ? listing.projects.filter((project) => isListedOnThisPage(project.locator, served)) : listing.projects,
    [listing.projects, served],
  );
  const conflicts = useMemo(
    () =>
      served ? listing.conflicts.filter((conflict) => isListedOnThisPage(conflict.locator, served)) : listing.conflicts,
    [listing.conflicts, served],
  );
  return served ? { ...listing, projects, conflicts } : listing;
}
