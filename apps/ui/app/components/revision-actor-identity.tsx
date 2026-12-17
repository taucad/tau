/**
 * Publishes who is signed in, for the revision client that mints as them (S37).
 *
 * Headless, mounted once at the application root — the only place the session's
 * react-query provider is guaranteed — so nothing deeper has to grow a query
 * dependency to record a truthful author.
 */

import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useSession } from '@better-auth-ui/react';
import { authClient } from '#lib/auth-client.js';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { userIdSchema } from '@taucad/types/user-id';

/**
 * Mirror the session into the revision actor store.
 *
 * @returns Nothing rendered.
 */
export function RevisionActorIdentity(): ReactNode {
  const { data: session } = useSession(authClient);
  const user = session?.user;
  /* The session's user id, parsed where the page receives it: one that is not a user id mints as no one, as signed
   * out does. */
  const id = userIdSchema.safeParse(user?.id).data;
  const name = user?.name;

  useEffect(() => {
    setRevisionSessionUser(
      id === undefined
        ? undefined
        : {
            id,
            ...(name === undefined || name === '' ? {} : { name }),
          },
    );
  }, [id, name]);

  return null;
}
