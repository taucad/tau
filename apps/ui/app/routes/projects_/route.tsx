/**
 * `/projects` — the project library (blueprint L3). It used to redirect to `/`
 * and host the library one level down under a `library` child; the page grammar
 * collapsed onto this route and `/projects/new` is the only child left.
 */
import { Outlet, useLocation } from 'react-router';
import type { MetaFunction } from 'react-router';
import { ProjectLibrary } from '#components/project-library/project-library.js';
import { NewProjectLink } from '#components/project-library/new-project-link.js';
import type { Handle } from '#types/matches.types.js';
import { isServedPage } from '@taucad/files-ui/filesystem/node-host';
import { ServedProjectLanding } from '#components/served-page/served-project-landing.js';

export const meta: MetaFunction = () => [{ title: 'Projects · Tau' }];

export const handle: Handle = {
  title: 'Projects',
  // Rule 7 (PG-PROJ-1): New project is the phone's bottom primary capsule; from `md` up it stays in the title row.
  actions: () => <NewProjectLink />,
  actionsScope: 'phone',
};

export default function Projects(): React.JSX.Element {
  const location = useLocation();
  /* A page a `tau serve` daemon served is a window on its one project: no library, and no new project beside it,
   * since the daemon serves only its folder (served-folder ruling Q1). `/projects/new` is a child, so it lands here. */
  if (isServedPage()) {
    return <ServedProjectLanding />;
  }
  if (location.pathname !== '/projects') {
    return <Outlet />;
  }
  /* One list (D20): the library lists this account's Tau Cloud projects beside
     this device's own, so there is no second *From Tau Cloud* section. */
  return <ProjectLibrary />;
}
