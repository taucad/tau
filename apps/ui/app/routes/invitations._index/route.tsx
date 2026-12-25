/**
 * `/invitations` — accepting a project invitation (charter W5, D27).
 *
 * There is no invitation email, so the link is the whole of what an invitee
 * receives: an address they may not recognise, in an account they may not be
 * signed in to. Every branch it lands in therefore has to be a sentence a
 * stranger can act on with no other context.
 *
 * The link is `/invitations/<token>`, but nothing renders there: that route
 * moves the token out of the address and redirects here (#2290), so no page,
 * pageview, replay or sign-in `redirectTo` ever carries it. This page reads the
 * token back from where that route held it (`#lib/pending-invitation.lib`).
 *
 * Accepting is authenticated, because it binds the invitation to an account and
 * there is no account to bind before signing in. A signed-out visitor signs in
 * with `redirectTo=/invitations` and comes back here to a token still held.
 */

import type { MetaFunction } from 'react-router';
import type { Handle } from '#types/matches.types.js';
import { PageContent } from '#components/layout/page-content.js';
import { PageHeader } from '#components/layout/page-header.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '@better-auth-ui/react';
import { Users } from 'lucide-react';
import { Button } from '@taucad/ui/components/button';
import { Loader } from '@taucad/ui/components/loader';
import { OpenInDesktop } from '#components/desktop/open-in-desktop.js';
import { ENV } from '#environment.config.js';
import { useAuthLinks } from '#hooks/use-auth-links.js';
import { authClient } from '#lib/auth-client.js';
import { cloudProjectsQueryKeyFor, fetchCloudProjects } from '#hooks/use-cloud-projects.js';
import { useOpenCloudProject } from '#hooks/use-open-cloud-project.js';
import { useAwayCopyPrompt } from '#components/project-library/away-copy-dialog.js';
import { clearPendingInvitation, readPendingInvitation } from '#lib/pending-invitation.lib.js';
import { userIdSchema } from '@taucad/types/user-id';

export const meta: MetaFunction = () => [{ title: 'Project invitation · Tau' }];
export const handle: Handle = { title: 'Project invitation' };

/** What the route can end in, once the token has been offered. */
type AcceptOutcome =
  /** Accepted: the token is spent and forgotten, and the project is opening. */
  | Readonly<{ kind: 'accepted' }>
  | Readonly<{ kind: 'mismatch' }>
  | Readonly<{ kind: 'unverified' }>
  | Readonly<{ kind: 'spent' }>
  | Readonly<{ kind: 'failed' }>;

/**
 * Which refusal this is, in the API's own vocabulary (W3 a2).
 *
 * Keyed on `code`, never on the status: `403` covers both an account at the
 * wrong address and an account with no verified address at all, and only one of
 * those is fixed by signing in somewhere else. A code this build has not met
 * gets the generic line rather than a guess.
 *
 * @param code - The error code the API answered with, when it carried one.
 * @returns The state to render.
 */
const outcomeForCode = (code: unknown): AcceptOutcome => {
  if (code === 'INVITATION_EMAIL_MISMATCH') {
    return { kind: 'mismatch' };
  }
  if (code === 'INVITATION_EMAIL_UNVERIFIED') {
    return { kind: 'unverified' };
  }
  if (code === 'INVITATION_NOT_FOUND') {
    return { kind: 'spent' };
  }
  return { kind: 'failed' };
};

/**
 * A centred sentence and one way onwards — the shape every refusal here takes.
 *
 * @param props - The heading, the explanation and the action.
 * @returns The panel.
 */
export function InvitationNotice({
  title,
  detail,
  action,
}: {
  readonly title: string;
  readonly detail: string;
  readonly action: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className='flex flex-col items-center justify-center gap-4 py-16 text-center'>
      <div className='flex size-12 items-center justify-center rounded-full bg-muted'>
        <Users className='size-6 text-muted-foreground' aria-hidden />
      </div>
      <div className='flex max-w-prose flex-col gap-1'>
        <p className='font-medium'>{title}</p>
        <p className='text-sm text-muted-foreground'>{detail}</p>
      </div>
      {action}
    </div>
  );
}

/**
 * Whatever the route is showing, with the desktop app offered beside it (R4).
 *
 * The offer never gates the page: accepting in the browser is what this route
 * does, and the app is the second way. On the desktop build, and for any link
 * the shell would refuse, `OpenInDesktop` renders nothing and this is the
 * page exactly as it was. The address bar no longer holds the link, so the
 * offer is handed the path it stands for; it never renders it.
 *
 * @param body - What the route decided to show.
 * @param token - The invitation being accepted, when one is held.
 * @returns The page.
 */
const withDesktopOffer = (body: React.ReactNode, token?: string): React.JSX.Element => (
  <PageContent className='space-y-6'>
    <PageHeader title='Project invitation' />
    <div className='flex flex-col items-center gap-6'>
      {body}
      {token === undefined ? undefined : (
        <OpenInDesktop continueLabel='Accept in the browser' path={`/invitations/${token}`} />
      )}
    </div>
  </PageContent>
);

/**
 * The held token is fixed for the life of the page: it is written before the
 * page loads and only ever cleared once the API has answered, which ends the
 * page's use of it. So nothing is subscribed to.
 */
const subscribeHeld = (): (() => void) => () => undefined;
/** The server renders before any cookie or session storage is readable: `null` is "not read yet". */
// oxlint-disable-next-line typescript/no-restricted-types -- `null` is the server's "not read yet", distinct from "no token".
const serverHeld = (): string | undefined | null => null;

/**
 * Accept an invitation as the signed-in account, then open the project.
 *
 * @returns The route.
 */
export default function AcceptInvitation(): React.JSX.Element {
  const held = useSyncExternalStore(subscribeHeld, readPendingInvitation, serverHeld);
  const token = held ?? undefined;
  const { data: session, isPending, errorUpdateCount } = useSession(authClient);
  /* A check that failed has answered as far as this page can use: with no session, accepting waits for a sign-in.
     TanStack Query puts a query with no data back to pending on each retry cycle, so `isPending` alone would hold the
     spinner for as long as the API is unreachable. */
  const isCheckingSession = isPending && errorUpdateCount === 0;
  const { signIn } = useAuthLinks();
  const navigate = useNavigate();
  const awayCopy = useAwayCopyPrompt();
  const openProject = useOpenCloudProject(awayCopy.ask);
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<AcceptOutcome>();
  /* The POST binds a membership, so it runs once per mount: React's development
     double-effect would otherwise spend the token twice and the second answer
     would race the first one's navigation. */
  const offered = useRef(false);

  useEffect(() => {
    /* F2: better-auth answers `null` for a signed-out session, not `undefined`.
       An `=== undefined` guard let a signed-out visitor spend their token on an
       unauthenticated POST and then read "could not be accepted". */
    if (token === undefined || !session || offered.current) {
      return;
    }
    offered.current = true;
    const accept = async (): Promise<void> => {
      try {
        const apiBaseUrl = ENV.TAU_API_URL.replace(/\/$/u, '');
        /* The token rides in the body: a request line reaches access logs. */
        const response = await fetch(`${apiBaseUrl}/v1/invitations/accept`, {
          method: 'POST',
          credentials: 'include',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });
        if (!response.ok) {
          const refused = (await response.json().catch(() => ({}))) as Readonly<{ code?: unknown }>;
          const refusal = outcomeForCode(refused.code);
          /* A spent token never works again; the other refusals are fixed by
             another account or a verified address, and keep it for the retry. */
          if (refusal.kind === 'spent') {
            clearPendingInvitation(token);
          }
          setOutcome(refusal);
          return;
        }
        setOutcome({ kind: 'accepted' });
        clearPendingInvitation(token);
        const accepted = (await response.json()) as Readonly<{
          projectId?: unknown;
        }>;
        if (typeof accepted.projectId !== 'string') {
          setOutcome({ kind: 'failed' });
          return;
        }
        /* The accept answers an id and a role, not a name — and a project created
         under a placeholder name keeps that name as its directory. The listing
         the collaboration has just joined carries the real one. */
        const listing = await fetchCloudProjects();
        /* N2: the listing this accept has just joined is the one the project
           route reads its role from. Dropping it left the opened project a frame
           with no role at all, which folds every collaborator affordance away. */
        const userId = userIdSchema.safeParse(session.user.id).data;
        if (userId !== undefined) {
          queryClient.setQueryData(cloudProjectsQueryKeyFor(userId), listing);
        }
        const listed = listing.find((project) => project.id === accepted.projectId);
        if (listed === undefined) {
          /* Accepted, but the listing did not answer: the library is where every
           reachable project is named, so that is where they are sent. */
          await navigate('/projects');
          return;
        }
        await openProject(listed);
      } catch {
        setOutcome({ kind: 'failed' });
      }
    };
    // async-iife: bootstrap -- the effect cannot await; `accept` settles every branch into state.
    void accept();
  }, [navigate, openProject, queryClient, session, token]);

  const page = (body: React.ReactNode): React.JSX.Element =>
    withDesktopOffer(
      <>
        {body}
        {awayCopy.dialog}
      </>,
      token,
    );

  /* Only before an answer: once the API has answered, the token is forgotten
     (`clearPendingInvitation`) and the answer is what the page shows. */
  if (held === undefined && outcome === undefined) {
    return page(
      <InvitationNotice
        title='There is no invitation to open.'
        detail='Open the invitation link you were sent again. If it no longer works, ask the project owner for a new one.'
        action={
          <Button asChild variant='outline'>
            <Link to='/projects'>Go to projects</Link>
          </Button>
        }
      />,
    );
  }

  if (isCheckingSession || held === null) {
    return page(
      <div
        role='status'
        aria-busy='true'
        aria-label='Checking your account'
        className='flex items-center justify-center py-16'
      >
        <Loader className='size-6 text-muted-foreground' />
      </div>,
    );
  }

  if (!session) {
    return page(
      <InvitationNotice
        title='Sign in to accept this invitation'
        detail='Tau records who works on a project, so it needs to know who you are before it can add you to this one.'
        action={
          <Button asChild>
            <Link to={signIn}>Sign in</Link>
          </Button>
        }
      />,
    );
  }

  if (outcome?.kind === 'mismatch') {
    const address = session.user.email;
    return page(
      <InvitationNotice
        title='This invitation was sent to a different email address.'
        detail={`You are signed in as ${address}. Sign in with the invited address to accept it.`}
        action={
          <Button asChild variant='outline'>
            <Link to={signIn}>Use a different account</Link>
          </Button>
        }
      />,
    );
  }

  if (outcome?.kind === 'unverified') {
    return page(
      <InvitationNotice
        title='Verify your email address, then open this link again.'
        detail='An invitation is issued to an address, so Tau adds you only once that address is proven to be yours.'
        action={
          <Button asChild variant='outline'>
            <Link to='/settings/account'>Go to account settings</Link>
          </Button>
        }
      />,
    );
  }

  if (outcome?.kind === 'spent') {
    return page(
      <InvitationNotice
        title='This invitation link is no longer valid.'
        detail='It was revoked or it has expired. Ask the project owner for a new one.'
        action={
          <Button asChild variant='outline'>
            <Link to='/projects'>Go to projects</Link>
          </Button>
        }
      />,
    );
  }

  if (outcome?.kind === 'failed') {
    return page(
      <InvitationNotice
        title='Couldn’t accept the invitation'
        detail='Open the link again in a moment.'
        action={
          <Button asChild variant='outline'>
            <Link to='/projects'>Go to projects</Link>
          </Button>
        }
      />,
    );
  }

  return page(
    <div role='status' aria-busy='true' className='flex items-center justify-center gap-3 py-16'>
      <Loader className='size-6 text-muted-foreground' />
      <span className='text-sm text-muted-foreground'>Opening the invitation…</span>
    </div>,
  );
}
