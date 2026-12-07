import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useSelector } from '@xstate/react';
import { CloudOff } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { toast } from '@taucad/ui/components/sonner';
import { projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import { useProject } from '#hooks/use-project.js';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useProjectSlugs } from '#hooks/use-project-slug-route.js';
import { useRevisionClient, useRevisionStatusFacet } from '#hooks/use-revision-status.js';
import { useFocus } from '#hooks/use-sessions.js';

/**
 * The line a copy made outside Tau carries while it is held from the cloud (project identity W9, OQ1 option B).
 *
 * The copy works meanwhile; nothing it does reaches the original's cloud project until the person chooses. **Keep in
 * sync** restores the copy's cloud remote and ends the hold. **Make a separate project** gives the copy a project id of
 * its own, keeping its folder, history, files and chats, and reopens it at its slug: a project-id address would name
 * the original once the copy leaves it.
 */
export function ProjectHeldCopyBanner(): React.JSX.Element | undefined {
  const isHeld = useRevisionStatusFacet((status) => status?.held === true);
  const client = useRevisionClient();
  const { projectId: routeKey, projectRef } = useProject();
  const name = useSelector(projectRef, (state) => state.context.project?.name) ?? 'the original';
  const { makeSeparateProject } = useProjectManager();
  const { focus } = useFocus();
  const slugs = useProjectSlugs(routeKey);
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);
  if (!isHeld || client === undefined) {
    return undefined;
  }

  const keepInSync = async (): Promise<void> => {
    setChoosing(true);
    try {
      await client.keepInSync();
    } catch (error) {
      /* The host cannot name the cloud address here (safe mode, no API address): its own words say what to do (W9). */
      const refusal = error as { code?: unknown; message?: unknown } | undefined;
      toast.error(
        refusal?.code === 'CLOUD_UNNAMED' && typeof refusal.message === 'string'
          ? refusal.message
          : `Could not keep this copy in sync with ${name}`,
      );
    } finally {
      setChoosing(false);
    }
  };

  const separate = async (): Promise<void> => {
    setChoosing(true);
    try {
      const keys = await makeSeparateProject(routeKey, async (becomes) => client.separateCopy(becomes));
      if (slugs.status === 'resolved') {
        void navigate(projectUrl(slugs.value), { replace: true });
      }
      focus.send({ type: 'openRequested', projectId: keys.workingCopyId });
    } catch {
      toast.error('Could not make a separate project of this copy');
    } finally {
      setChoosing(false);
    }
  };

  return (
    <div
      role='status'
      className='absolute inset-x-2 top-2 z-20 mx-auto flex max-w-lg items-start gap-3 rounded-md border bg-background p-3 shadow-lg'
    >
      <CloudOff className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
      <div className='min-w-0 flex-1 text-sm'>
        <div className='font-medium'>This folder is a copy of {name}</div>
        <div className='text-muted-foreground'>
          It is not backed up until you choose. Your changes are saved in History on this device meanwhile.
        </div>
      </div>
      <div className='flex shrink-0 flex-col gap-2'>
        <Button size='sm' disabled={choosing} onClick={keepInSync}>
          Keep in sync with {name}
        </Button>
        <Button size='sm' variant='outline' disabled={choosing} onClick={separate}>
          Make a separate project
        </Button>
      </div>
    </div>
  );
}
