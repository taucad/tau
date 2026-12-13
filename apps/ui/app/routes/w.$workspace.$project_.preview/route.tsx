/** `/w/{workspaceSlug}/{projectSlug}/preview` — preview for an owned project. */
import { useParams } from 'react-router';
import { useState } from 'react';
import type { Handle } from '#types/matches.types.js';
import { Loader } from '@taucad/ui/components/loader';
import { ProjectNotFound } from '#routes/w.$workspace.$project/project-not-found.js';
import ProjectPreview, { PreviewSession } from '#routes/w.$workspace.$project_.preview/preview-route.js';
import { useCanonicalProjectUrlCorrection, useRouteKeyBySlugs } from '#hooks/use-project-slug-route.js';

function RouteProvider({ children }: { readonly children?: React.ReactNode }): React.JSX.Element {
  const { workspace = '', project = '' } = useParams();
  const resolution = useRouteKeyBySlugs(workspace, project);
  const [openRouteKey, setOpenRouteKey] = useState(resolution.status === 'resolved' ? resolution.value : undefined);
  if (resolution.status === 'resolved' && resolution.value !== openRouteKey) {
    setOpenRouteKey(resolution.value);
  }
  const routeKey = resolution.status === 'resolved' ? resolution.value : openRouteKey;
  useCanonicalProjectUrlCorrection(routeKey, '/preview');

  if (routeKey === undefined) {
    return resolution.status === 'resolving' ? (
      <div
        role='status'
        aria-label='Loading preview'
        aria-busy='true'
        className='flex h-full items-center justify-center'
      >
        <Loader className='size-16 text-primary' />
      </div>
    ) : (
      <ProjectNotFound />
    );
  }

  return <PreviewSession routeKey={routeKey}>{children}</PreviewSession>;
}

export const handle: Handle = {
  providers: () => RouteProvider,
  // Preview draws its own top bar, with the sidebar and the crumb back to the project on phones (HDR-12, D11).
  enablePageHeader: false,
  // The preview owns its viewport and panels (D4.2, reviewed contained list).
  scroll: 'contained',
};

export default function WorkspaceProjectPreviewRoute(): React.JSX.Element {
  return <ProjectPreview />;
}
