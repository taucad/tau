import { useState } from 'react';
import type { GithubConnectionId } from '@taucad/types/github-connection-id';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Button } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { Card, CardContent } from '@taucad/ui/components/card';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@taucad/ui/components/alert-dialog';
import { githubConnections, githubErrorMessage } from '#lib/github-connections.js';

/** Per-repository approval and a separate explicit push. Grant changes never push. */
export function GithubRepositoryWriteSettings({
  connectionId,
  repositoryId,
  onPush,
  pushUnavailable,
}: {
  readonly connectionId: GithubConnectionId;
  readonly repositoryId: number;
  readonly onPush?: () => Promise<void>;
  readonly pushUnavailable?: string;
}): React.JSX.Element {
  const [confirm, setConfirm] = useState(false);
  const access = useQuery({
    queryKey: ['github', 'repository-access', connectionId, repositoryId],
    queryFn: async () => githubConnections.access(connectionId, repositoryId),
    retry: false,
    staleTime: 0,
  });
  const change = useMutation({
    mutationFn: async (enabled: boolean) => githubConnections.setWrite(connectionId, { repositoryId, enabled }),
    onSuccess: async () => {
      push.reset();
      setConfirm(false);
      await access.refetch();
    },
  });
  const push = useMutation({
    mutationFn: async () => {
      await onPush?.();
    },
    onSettled: async () => {
      await access.refetch();
    },
  });
  const enabled = access.data?.writeEnabled === true;
  const busy = change.isPending || push.isPending;
  return (
    <div className='flex flex-col gap-3'>
      {access.isPending ? (
        <p role='status' aria-busy='true' className='text-xs text-muted-foreground'>
          Checking repository access…
        </p>
      ) : access.error ? (
        <p role='alert' className='text-xs'>
          {githubErrorMessage(access.error)}{' '}
          <Button
            size='inline'
            variant='link'
            onClick={() => {
              void access.refetch();
            }}
          >
            Check again
          </Button>
        </p>
      ) : (
        <>
          {/* Settings rows (Mobile UI Policy, Rule 4): their controls are 36px at phone width and filled under a coarse
              pointer. */}
          <ControlSurface surface='card'>
            <Card className='gap-0 p-0'>
              <CardContent className='p-0'>
                <div className='flex flex-wrap items-center gap-3 p-4'>
                  <div className='min-w-0 flex-1 basis-52'>
                    <p className='text-sm font-medium'>Read access</p>
                    <p className='text-xs text-muted-foreground'>
                      {access.data.canRead
                        ? 'Read files and history; import branch designs.'
                        : 'This repository is no longer available to Tau.'}
                    </p>
                  </div>
                </div>
                <div className='flex flex-wrap items-center gap-3 border-t p-4'>
                  <div className='min-w-0 flex-1 basis-52'>
                    <p className='text-sm font-medium'>Backing up to this repository</p>
                    <p className='text-xs text-muted-foreground'>
                      {enabled
                        ? 'On. Tau backs up to GitHub only when you choose to.'
                        : 'Off. Tau can still read and import from this repository.'}
                    </p>
                  </div>
                  <Button
                    variant='outline'
                    disabled={busy || (!enabled && !access.data.canWrite)}
                    onClick={() => {
                      if (enabled) {
                        change.mutate(false);
                      } else {
                        setConfirm(true);
                      }
                    }}
                  >
                    {enabled ? 'Stop allowing backups' : 'Allow backups to this repository'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          </ControlSurface>
          <p className='text-xs text-muted-foreground'>
            {access.data.canWrite
              ? 'GitHub lets Tau read and change this repository. Turning this off stops Tau backing up to it. It doesn’t change what GitHub allows.'
              : 'GitHub has not granted write access to this repository. Review the installation and your repository role on GitHub.'}
          </p>
          {onPush ? (
            <div className='flex flex-col items-start gap-2'>
              <p className='text-xs text-muted-foreground'>
                Review your history before backing up. Turning this on doesn’t back anything up.
              </p>
              <Button
                disabled={!enabled || busy || pushUnavailable !== undefined}
                onClick={() => {
                  push.mutate();
                }}
              >
                {push.isPending ? 'Backing up…' : 'Back up to GitHub'}
              </Button>
              {pushUnavailable ? <p className='text-xs text-muted-foreground'>{pushUnavailable}</p> : null}
              {push.isSuccess ? (
                <p role='status' className='text-xs'>
                  Backed up to GitHub.
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      {((confirm ? null : change.error) ?? push.error) ? (
        <p role='alert' className='text-xs'>
          {githubErrorMessage(change.error ?? push.error)}
        </p>
      ) : null}
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Allow backups to {access.data?.fullName}?</AlertDialogTitle>
            <AlertDialogDescription>
              GitHub already lets Tau change this repository. This lets Tau back up to it until you turn it off. Nothing
              is backed up now. You choose each time, and protected branches still apply.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {change.error ? (
            <p role='alert' className='text-xs'>
              {githubErrorMessage(change.error)}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={change.isPending}>Cancel</AlertDialogCancel>
            <Button
              disabled={change.isPending}
              onClick={() => {
                change.mutate(true);
              }}
            >
              Allow backups
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
