import { Plus } from 'lucide-react';
import { Link, NavLink, useMatch, useNavigate } from 'react-router';
import { SidebarMenuButton, SidebarMenuItem } from '#components/ui/sidebar.js';
import { Button } from '@taucad/ui/components/button';
import { KeyShortcut } from '@taucad/ui/components/key-shortcut';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { Loader } from '@taucad/ui/components/loader';

/** Starts a project from the Home chat composer; "Build from code" there opens `/projects/new`. */
const newProjectState = { focusChatComposer: true } as const;
const newProjectKeyCombination = { key: 'n', ctrlKey: true } as const;

/**
 * Ctrl+N starts a new project from anywhere; on Home it replaces the entry, so repeated presses do not stack history.
 */
function useNewProjectShortcut(): void {
  const navigate = useNavigate();
  const isMatch = useMatch('/');
  useKeybinding(newProjectKeyCombination, () => {
    void navigate('/', { replace: Boolean(isMatch), state: newProjectState });
  });
}

/**
 * The sidebar's New row (Rule 11): a plain row with a plus, the visible label "New" and the accessible name "New
 * project". Home is where a project starts, so the row takes the current-page fill there, as Projects does on its
 * page. Its shortcut hint shows on hover and keyboard focus (Rule 9); the row carries the shortcut for assistive
 * technology.
 *
 * @returns The row.
 */
export function NavChat(): React.JSX.Element {
  useNewProjectShortcut();
  return (
    <SidebarMenuItem>
      <NavLink end to='/' state={newProjectState} aria-label='New project' aria-keyshortcuts='Control+N'>
        {({ isActive, isPending }) => (
          <SidebarMenuButton asChild isActive={isActive}>
            <span>
              {/* The project rows' New chat glyph, 20 px at a 1.25 stroke; it keeps the 16 px icon column, so New's
                  label lines up with Search and Projects below it. */}
              {isPending ? <Loader /> : <Plus aria-hidden strokeWidth={1.25} className='-mx-0.5 size-5! shrink-0' />}
              <span className='flex-1 whitespace-nowrap'>New</span>
              {/* Drawn at first paint, so it carries both platforms' labels (I7): it keeps its box through hydration. */}
              <KeyShortcut
                aria-hidden
                variant='ghost'
                reveal='row'
                className='ml-2 shrink-0'
                combination={newProjectKeyCombination}
              />
            </span>
          </SidebarMenuButton>
        )}
      </NavLink>
    </SidebarMenuItem>
  );
}

/**
 * The phone sidebar's primary capsule (Rule 7, OP39): "New project" at the bottom bar's trailing end. Its size and
 * shape come from the bar's chrome surface.
 *
 * @returns The capsule.
 */
export function NewProjectCapsule(): React.JSX.Element {
  useNewProjectShortcut();
  return (
    <Button asChild data-slot='new-project-capsule' className='max-md:text-[15px]'>
      <Link to='/' state={newProjectState}>
        <Plus aria-hidden />
        New project
      </Link>
    </Button>
  );
}
