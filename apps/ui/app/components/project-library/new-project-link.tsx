import { NavLink } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import { Loader } from '@taucad/ui/components/loader';
import { cn } from '@taucad/ui/utils/cn';
import { usePhoneTopBar } from '#components/layout/page-header.js';

/**
 * A page's "New project" action, which starts at Home's composer. From `md` up it sits in the page's title row; at
 * phone width the shell draws the route's copy as the primary capsule at the bottom trailing edge (Mobile UI Policy,
 * Rule 7), so a title-row copy passes `isDeferredToPhoneBar` and hides below `md` while the shell carries it (I4).
 *
 * @param props - The size from `md` up, and whether the shell carries this action below `md`.
 * @returns The link.
 */
export function NewProjectLink({
  size,
  isDeferredToPhoneBar = false,
}: Pick<React.ComponentProps<typeof Button>, 'size'> & {
  /** Hide below `md` while the shell's phone action bar carries this action, so phones get one copy (I4). */
  readonly isDeferredToPhoneBar?: boolean;
}): React.JSX.Element {
  const isInPhoneBar = usePhoneTopBar().hasAction && isDeferredToPhoneBar;
  return (
    <Button asChild size={size} className={cn(isInPhoneBar && 'max-md:hidden')} data-slot='new-project-link'>
      <NavLink to='/'>
        {/* While the navigation to Home is pending the link's content says so, as Build from code's does; the
            accessible name stays "New project". `contents` leaves the button's own layout untouched. */}
        {({ isPending }) => (
          <span aria-busy={isPending || undefined} className='contents'>
            New project
            {isPending ? <Loader /> : null}
          </span>
        )}
      </NavLink>
    </Button>
  );
}
