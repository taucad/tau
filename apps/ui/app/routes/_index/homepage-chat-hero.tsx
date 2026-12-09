import { NavLink } from 'react-router';
import { HomeNewProjectComposerProvider } from '#hooks/active-chat-provider.js';
import { HomeChatComposer } from '#routes/_index/home-chat-composer.js';
import { Separator } from '@taucad/ui/components/separator';
import { buttonVariants } from '@taucad/ui/components/button';
import { Heading } from '@taucad/ui/components/heading';
import { Loader } from '@taucad/ui/components/loader';

/**
 * The homepage chat hero: "What do you want to build?" over the real chat
 * composer (kernel selector + textarea) with a "Build from code" escape hatch from `md` up.
 * Shared by the legacy landing (flag off) and the signed-in home view (flag on),
 * both of which start new projects from the same persistent homepage draft, and
 * by the web and desktop homes, so Home's hero is the same on both.
 */
export function HomepageChatHero({ composer }: { readonly composer?: React.ReactNode } = {}): React.JSX.Element {
  return (
    /* Everything above the project grid takes files for the composer (`useChatDropZone`); only this attribute is in
     * Home's bundle, the listeners come with the composer. */
    <div data-chat-drop-zone='' className='relative'>
      <div className='container mx-auto px-4 py-6 pb-12 md:px-6 md:pt-32'>
        <div className='mx-auto max-w-3xl space-y-6 md:space-y-8'>
          <div className='mb-12 text-center'>
            <Heading level={1} variant='display' className='mx-auto max-w-[16ch] text-balance md:max-w-[20ch]'>
              What do you want to build?
            </Heading>
          </div>

          <HomeNewProjectComposerProvider>{composer ?? <HomeChatComposer />}</HomeNewProjectComposerProvider>
          {/* OP54: below `md` the composer is followed directly by Projects or the Community examples. CSS, not a
              width check, so the served page does not shift; `/projects/new` stays reachable from the palette. */}
          <div className='mx-auto my-6 flex w-20 items-center justify-center max-md:hidden'>
            <Separator />
            <div className='mx-4 text-sm text-muted-foreground'>or</div>
            <Separator />
          </div>
          {/* It stands alone under the "or" line: 8 px of block reach gives it a 44 px tap on a touch tablet (Rule 1). */}
          <div className='flex justify-center touch-reach-y-2 max-md:hidden'>
            {/* A plain secondary action beside the composer, not a second call to action (R15). */}
            <NavLink to='/projects/new' className={buttonVariants({ variant: 'outline' })}>
              {({ isPending }) => (
                <span aria-busy={isPending} className='flex items-center gap-2'>
                  {isPending ? <Loader /> : null}
                  Build from code
                </span>
              )}
            </NavLink>
          </div>
        </div>
      </div>
    </div>
  );
}
