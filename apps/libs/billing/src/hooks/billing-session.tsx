import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { UserId } from '@taucad/types/user-id';

export type BillingSession = {
  readonly environment?: 'development' | 'staging' | 'prod-us' | 'prod-eu';
  readonly apiBaseUrl: string | undefined;
  readonly userId: UserId | undefined;
  /**
   * `false` while `userId` is only the last-known owner: the session has not answered yet, or cannot be checked
   * (offline, network or 5xx failure; W9 R1). Absent means the session answered for this owner.
   */
  readonly isOwnerVerified?: boolean;
};

const signedOutSession: BillingSession = { apiBaseUrl: undefined, userId: undefined };
const BillingSessionContext = createContext<BillingSession>(signedOutSession);

export const BillingSessionProvider = ({
  children,
  value,
}: {
  readonly children: ReactNode;
  readonly value: BillingSession;
}): React.JSX.Element => <BillingSessionContext.Provider value={value}>{children}</BillingSessionContext.Provider>;

export const useBillingSession = (): BillingSession => useContext(BillingSessionContext);
