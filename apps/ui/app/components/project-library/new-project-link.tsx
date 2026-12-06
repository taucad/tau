import { NavLink, useNavigation } from 'react-router';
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
  /* The link itself is busy while the navigation to Home is pending (Page Composition Rule 10); its name stays. */
  const navigation = useNavigation();
  const isPending = navigation.state !== 'idle' && navigation.location.pathname === '/';
  return (
    /* It stands at the end of a title row with free room above and below: 8 px of block reach gives the 32 px link a
       44 px tap on a touch tablet (Rule 1). */
    <Button
      asChild
      size={size}
      className={cn('touch-reach-y-2', isInPhoneBar && 'max-md:hidden')}
      data-slot='new-project-link'
    >
      <NavLink to='/' aria-busy={isPending || undefined}>
        New project
        {isPending ? <Loader /> : null}
      </NavLink>
    </Button>
  );
}
