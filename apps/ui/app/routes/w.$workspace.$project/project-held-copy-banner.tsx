import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useSelector } from '@xstate/react';
import { CloudOff } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Checkbox } from '@taucad/ui/components/checkbox';
import { Label } from '@taucad/ui/components/label';
import { toast } from '@taucad/ui/components/sonner';
import { projectUrl } from '@taucad/files-ui/utils/project-url.utils';
import type { HeldChoice } from '@taucad/files-ui/filesystem/working-copy-row';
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
 *
 * A copy in a copied folder that holds other held copies offers the choice once for all of them: **Apply to all N
 * copies in <folder>** records the choice on each held copy of the folder, applies it to this copy now, and each other
 * copy applies it at its next open, under its own revision lock, only while that open finds it held. The copies may be
 * of different originals: the label then counts the projects, and **Keep in sync** says each joins its own original. A copy that opens
 * with a recorded choice applies it at once; one whose apply fails stays held, keeps this line and shows why.
 */
export function ProjectHeldCopyBanner(): React.JSX.Element | undefined {
  const isHeld = useRevisionStatusFacet((status) => status?.held === true);
  const client = useRevisionClient();
  const { projectId: routeKey, projectRef } = useProject();
  const name = useSelector(projectRef, (state) => state.context.project?.name) ?? 'the original';
  const { makeSeparateProject, heldCopyChoice, recordHeldChoice, keepInSync: keepCopyInSync } = useProjectManager();
  const { focus } = useFocus();
  const slugs = useProjectSlugs(routeKey);
  const navigate = useNavigate();
  const [choosing, setChoosing] = useState(false);
  const [offer, setOffer] = useState<Awaited<ReturnType<typeof heldCopyChoice>>>({});
  const [isForFolder, setIsForFolder] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const folderToggleId = useId();
  /* The choice this open has tried, recorded or the person's: a failed one is not retried until the copy's next open,
   * and a recorded one read after the person chose is not applied (W10 review). */
  const tried = useRef<HeldChoice | undefined>(undefined);

  useEffect(() => {
    if (!isHeld || client === undefined) {
      return undefined;
    }
    let isLive = true;
    const read = async (): Promise<void> => {
      try {
        const offered = await heldCopyChoice(routeKey);
        if (isLive) {
          setOffer(offered);
        }
      } catch {
        /* The line still offers this copy's own two choices. */
      }
    };
    void read();
    return () => {
      isLive = false;
    };
  }, [isHeld, client, routeKey, heldCopyChoice]);

  const failureOf = (choice: HeldChoice, error: unknown): string => {
    if (choice === 'separate') {
      return 'Could not make a separate project of this copy';
    }
    /* The host cannot name the cloud address here (safe mode, no API address): its own words say what to do (W9). */
    const refusal = error as { code?: unknown; message?: unknown } | undefined;
    return refusal?.code === 'CLOUD_UNNAMED' && typeof refusal.message === 'string'
      ? refusal.message
      : `Could not keep this copy in sync with ${name}`;
  };

  /* One choice applied to this copy through its own revision client, which takes the copy's revision lock. */
  const apply = async (choice: HeldChoice): Promise<void> => {
    if (client === undefined) {
      return;
    }
    if (choice === 'keep') {
      /* The row drops any separation mark before the hold is released and any recorded choice after it; a failure of
       * that last row step is logged there, never shown as a failed choice (W9 review N1, N6). */
      await keepCopyInSync(routeKey, async () => client.keepInSync());
      return;
    }
    /* A separation drops the row's recorded choice in the step that gives the copy its new project. */
    const keys = await makeSeparateProject(routeKey, async (becomes) => client.separateCopy(becomes));
    if (slugs.status === 'resolved') {
      void navigate(projectUrl(slugs.value), { replace: true });
    }
    focus.send({ type: 'openRequested', projectId: keys.workingCopyId });
  };

  const recorded = offer.choice;
  useEffect(() => {
    if (!isHeld || recorded === undefined || tried.current !== undefined) {
      return;
    }
    tried.current = recorded;
    const applyRecorded = async (): Promise<void> => {
      setChoosing(true);
      try {
        await apply(recorded);
      } catch (error) {
        setFailure(failureOf(recorded, error));
      } finally {
        setChoosing(false);
      }
    };
    void applyRecorded();
  }, [isHeld, recorded]);

  if (!isHeld || client === undefined) {
    return undefined;
  }

  const { folder } = offer;
  const choose = async (choice: HeldChoice): Promise<void> => {
    setChoosing(true);
    setFailure(undefined);
    const isFolderChoice = isForFolder && folder !== undefined;
    /* A recorded choice read after this click is never applied over it. */
    tried.current = choice;
    try {
      if (isFolderChoice) {
        await recordHeldChoice(folder.copies, choice, folder.observed);
      }
      await apply(choice);
    } catch (error) {
      const message = failureOf(choice, error);
      if (isFolderChoice) {
        setFailure(message);
      } else {
        toast.error(message);
      }
    } finally {
      setChoosing(false);
    }
  };

  const keepInSync = async (): Promise<void> => choose('keep');
  const separate = async (): Promise<void> => choose('separate');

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
        {failure === undefined ? undefined : (
          <div role='alert' className='mt-1 text-destructive'>
            {failure}
          </div>
        )}
        {folder === undefined ? undefined : (
          <div className='mt-2 flex items-center gap-2'>
            <Checkbox
              id={folderToggleId}
              checked={isForFolder}
              disabled={choosing}
              onCheckedChange={(checked) => {
                setIsForFolder(checked === true);
              }}
            />
            <Label htmlFor={folderToggleId}>
              Apply to all {folder.copies.length} copies
              {folder.projects > 1 ? ` (${folder.projects} projects)` : ''} in {folder.name}
            </Label>
          </div>
        )}
      </div>
      <div className='flex shrink-0 flex-col gap-2'>
        <Button size='sm' disabled={choosing} onClick={keepInSync}>
          {isForFolder && folder !== undefined ? 'Keep each in sync with its original' : `Keep in sync with ${name}`}
        </Button>
        <Button size='sm' variant='outline' disabled={choosing} onClick={separate}>
          Make a separate project
        </Button>
      </div>
    </div>
  );
}
