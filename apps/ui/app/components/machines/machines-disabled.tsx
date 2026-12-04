import { Link } from 'react-router';
import { machinesOffMessage } from '@taucad/types/constants';
import { isDesktopTarget } from '#lib/build-target.js';
import { Button } from '@taucad/ui/components/button';

/** Recovery for old machine links and restored Print panels in a disabled deployment. */
export function MachinesDisabled(): React.JSX.Element {
  return (
    <div className='flex flex-col items-start gap-3 p-4'>
      <p role='status'>{machinesOffMessage(isDesktopTarget())}</p>
      <Button asChild variant='outline'>
        <Link to='/projects'>Open projects</Link>
      </Button>
    </div>
  );
}
