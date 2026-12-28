import type { MetaFunction } from 'react-router';
import { PageContent } from '#components/layout/page-content.js';
import { PageHeader } from '#components/layout/page-header.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button } from '@taucad/ui/components/button';
import {
  GithubRequestError,
  githubConnectReturn,
  githubConnections,
  githubErrorMessage,
  githubSetupReturn,
  safeReturnPath,
} from '#lib/github-connections.js';
import { githubAttemptIdSchema } from '@taucad/types/github-connection-id';

export const meta: MetaFunction = () => [{ title: 'GitHub connection · Tau' }];
/** What the page says; `code` is the refusal's, when it named one. */
type Outcome = Readonly<{ title: string; detail: string; failed: boolean; code?: string | undefined }>;

/*
 * R24: an attempt lives 600 s. One that outlived its start or completion record
 * is not wrong, only late, so the page starts a fresh one instead of only
 * pointing back.
 */
const expiredAttemptCodes: ReadonlySet<string> = new Set(['GITHUB_CALLBACK_EXPIRED', 'GITHUB_COMPLETION_EXPIRED']);

/** The `state` Rev0 adds to the App's installation address, and where its sheet waits to be told that GitHub is done. */
const appSetupState = 'rev0';
const appSetupReturn = 'com.taucad.revzero:/github';

export default function GithubConnectionCompleteRoute(): React.JSX.Element {
  const [parameters] = useSearchParams();
  const navigate = useNavigate();
  const attempt = parameters.get('attempt');
  /* An expired attempt's callback names no return: its start record, which held it, is gone. */
  const requestedReturn = safeReturnPath(parameters.get('returnTo') ?? undefined);
  const returnTo = requestedReturn ?? '/import';
  const desktopPolling = parameters.get('mode') === 'desktop-poll';
  /* D7: the API redirects every callback failure here as `?error=<CODE>`. */
  const callbackError = parameters.get('error');
  /* D16d: GitHub's App Setup URL redirect after an install or access change carries no attempt. */
  const setupReturn = attempt === null && parameters.has('setup_action');
  const [outcome, setOutcome] = useState<Outcome | undefined>(() => {
    if (callbackError !== null) {
      return {
        title: 'GitHub connection failed',
        detail: desktopPolling
          ? `${githubErrorMessage({ code: callbackError })} Return to the Tau desktop app to try again.`
          : githubErrorMessage({ code: callbackError }),
        failed: true,
        code: callbackError,
      };
    }
    if (desktopPolling) {
      return { title: 'GitHub connected', detail: 'Return to the Tau desktop app to continue.', failed: false };
    }
    if (attempt === null && !setupReturn) {
      return { title: 'GitHub connection failed', detail: 'This GitHub return is incomplete.', failed: true };
    }
    return undefined;
  });
  const [restarting, setRestarting] = useState(false);
  /* R10: the setup return is taken once per page, so an effect that runs again (Strict Mode) still has it. */
  const setupPath = useRef<{ path: string | undefined }>(undefined);

  useEffect(() => {
    if (outcome !== undefined) {
      return;
    }
    if (setupReturn) {
      if (parameters.get('state') === appSetupState) {
        globalThis.location.assign(appSetupReturn);
        // oxlint-disable-next-line react/set-state-in-effect -- what stays in sight where no Rev0 sheet takes the address.
        setOutcome({ title: 'GitHub access updated', detail: 'Return to Rev0 to continue.', failed: false });
        return;
      }
      /* Session storage is read here, not during render, so the server render matches the first client one. */
      setupPath.current ??= { path: githubSetupReturn.take() };
      const { path } = setupPath.current;
      if (path === undefined) {
        // oxlint-disable-next-line react/set-state-in-effect -- the remembered return exists only in this tab's storage.
        setOutcome({
          title: 'GitHub access updated',
          detail: 'Return to Tau and refresh the repository list to see the change.',
          failed: false,
        });
      } else {
        void navigate(path, { replace: true });
      }
      return;
    }
    if (attempt === null) {
      return;
    }
    let active = true;
    const complete = async (): Promise<void> => {
      const attemptId = githubAttemptIdSchema.safeParse(attempt).data;
      if (attemptId === undefined) {
        setOutcome({
          title: 'GitHub connection failed',
          detail: 'This link does not name a GitHub connection. Connect GitHub again.',
          failed: true,
          code: undefined,
        });
        return;
      }
      try {
        await githubConnections.complete(attemptId);
        if (active) {
          await navigate(returnTo, { replace: true });
        }
      } catch (error) {
        if (active) {
          setOutcome({
            title: 'GitHub connection failed',
            detail: githubErrorMessage(error),
            failed: true,
            code: error instanceof GithubRequestError ? error.code : undefined,
          });
        }
      }
    };
    // async-iife: bootstrap -- effect cleanup fences completion from an unmounted route.
    void complete();
    return () => {
      active = false;
    };
  }, [attempt, navigate, outcome, parameters, returnTo, setupReturn]);

  const connectAgain = async (): Promise<void> => {
    setRestarting(true);
    try {
      const started = await githubConnections.start(requestedReturn ?? githubConnectReturn.read() ?? '/import');
      globalThis.location.assign(started.authorizationUrl);
    } catch (error) {
      setOutcome({ title: 'GitHub connection failed', detail: githubErrorMessage(error), failed: true });
      setRestarting(false);
    }
  };
  const offersConnectAgain = !desktopPolling && outcome?.code !== undefined && expiredAttemptCodes.has(outcome.code);

  return (
    <PageContent>
      <div role={outcome?.failed === true ? 'alert' : 'status'} aria-busy={outcome === undefined} className='space-y-6'>
        <div>
          <PageHeader title={outcome?.title ?? 'Connecting GitHub…'} />
          <p className='mt-2 text-sm text-muted-foreground'>
            {outcome?.detail ?? 'You will return to Tau automatically.'}
          </p>
        </div>
        {outcome === undefined || desktopPolling ? undefined : (
          <div className='flex flex-wrap gap-2'>
            {offersConnectAgain ? (
              <Button
                disabled={restarting}
                onClick={() => {
                  void connectAgain();
                }}
              >
                Connect GitHub again
              </Button>
            ) : undefined}
            <Button asChild variant='outline'>
              <Link to={returnTo}>Back to Tau</Link>
            </Button>
          </div>
        )}
      </div>
    </PageContent>
  );
}
