import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { MachineJob } from '@taucad/runtime/machine';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { machineJobProjectUrl } from '#utils/machine-url.utils.js';
import { textLinkVariants } from '@taucad/ui/components/text-link.variants';
import { cn } from '@taucad/ui/utils/cn';
import type { HostInstanceId } from '@taucad/runtime/job';

/** Resolve the durable project id through current placement, never an obsolete id-addressed route. */
export function MachineProjectLink({
  job,
  hostId,
}: {
  readonly job: MachineJob;
  readonly hostId: HostInstanceId;
}): React.JSX.Element {
  const { projectListingQuery, isLoading } = useProjectManager();
  /* The library's own listing query: it is the only writer of `['projects']` (D9). */
  const listing = useQuery({
    ...projectListingQuery,
    enabled: !isLoading,
    staleTime: 3000,
  });
  const project = listing.data?.projects.find((candidate) => candidate.projectId === job.artifact.projectId);
  if (listing.isPending) {
    return (
      <span role='status' className='text-xs text-muted-foreground'>
        Finding source project for {job.program.name}…
      </span>
    );
  }
  if (listing.isError || project?.slugs === undefined || project.library.deletedAt !== undefined) {
    return (
      <span className='text-xs'>
        Source project{' '}
        {listing.isError
          ? 'could not be loaded'
          : project?.library.deletedAt === undefined
            ? 'is unavailable on this computer'
            : 'is in the trash'}
        .{' '}
        <Link className={textLinkVariants({ underline: 'always' })} to='/projects'>
          Open projects
        </Link>
      </span>
    );
  }
  return (
    <Link
      className={cn('text-xs', textLinkVariants())}
      to={machineJobProjectUrl(project.slugs, { hostId, machineId: job.machineId }, job.jobId)}
    >
      Open {project.manifest.name} · {job.program.name}
    </Link>
  );
}
