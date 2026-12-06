import { ArrowLeft, Home, Search, MapPin } from 'lucide-react';
import { useNavigate, Link, useLocation } from 'react-router';
import { Button, buttonVariants } from '@taucad/ui/components/button';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import { InlineCode } from '@taucad/ui/components/inline-code';
import { PageHeader } from '#components/layout/page-header.js';

/** The not-found page's one `h1`, and the name its document title carries. */
export const pageNotFoundTitle = 'Page not found';

export function PageNotFound(): React.JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();

  const goBack = (): void => {
    void navigate(-1);
  };

  return (
    <div className='flex min-h-full flex-1 flex-col items-center justify-center px-4 py-8'>
      <div className='w-full max-w-md animate-in duration-300 fade-in'>
        {/* 404 Header */}
        <div className='mb-8 text-center'>
          <div className='mb-4 flex items-center justify-center gap-3'>
            <div className='flex size-12 items-center justify-center rounded-full bg-muted/50 dark:bg-muted/30'>
              <MapPin className='size-6 text-muted-foreground' />
            </div>
          </div>
          <p className='mb-2 text-6xl font-semibold text-muted-foreground'>404</p>
          <PageHeader title={pageNotFoundTitle} className='justify-center' />
        </div>

        {/* Content Card */}
        <div className='mb-6 rounded-lg border border-border/60 bg-card/50 p-6 shadow-sm dark:border-border/40 dark:bg-card/30'>
          <div className='mb-4 flex items-center gap-3'>
            <Search className='size-5 text-muted-foreground' />
            <p className='text-lg font-medium'>Looks like you&apos;re lost!</p>
          </div>

          <p className='mb-4 wrap-break-word text-muted-foreground'>
            The <InlineCode className='break-all whitespace-pre-wrap'>{location.pathname}</InlineCode> page you&apos;re
            looking for doesn&apos;t exist or has been moved to a different location.
          </p>

          <div className='space-y-2'>
            <p className='text-sm text-muted-foreground'>Here are some helpful options:</p>
            <ul className='ml-4 space-y-1 text-sm text-muted-foreground'>
              <li>• Check the URL for typos</li>
              <li>• Go back to the previous page</li>
              <li>• Visit our homepage</li>
              <li>• Use the navigation menu</li>
            </ul>
          </div>
        </div>

        {/* Action Buttons */}
        {/* The page's ways forward: 44px chrome capsules at phone width (Rule 2), stacked below `sm` 12px apart; a row
            from `sm` up as before, where each grows to share it (a column must not stretch their height). */}
        <ControlSurface surface='chrome' controlSize='chrome'>
          <div className='flex flex-col touch-gap-y-3 sm:flex-row sm:gap-3'>
            <Button variant='outline' className='sm:flex-1' onClick={goBack}>
              <ArrowLeft className='mr-2 size-4' />
              Go Back
            </Button>

            <Button asChild className='sm:flex-1'>
              <Link to='/'>
                <Home className='mr-2 size-4' />
                Go Home
              </Link>
            </Button>
          </div>
        </ControlSurface>

        {/* Additional Help */}
        <div className='mt-6 text-center'>
          {/* Its two inline links stand on their own line: 10px of block reach takes each to a 44px tap (Rule 1). */}
          <p className='text-sm text-muted-foreground touch-reach-y-2.5'>
            Still need help?{' '}
            <Link to='https://docs.tau.new' className={buttonVariants({ variant: 'link', size: 'inline' })}>
              Check our docs
            </Link>{' '}
            or{' '}
            <Link to='/' className={buttonVariants({ variant: 'link', size: 'inline' })}>
              start over
            </Link>
            .
          </p>
        </div>
      </div>
    </div>
  );
}
