/*
 * The user id kind (TypeScript policy § 14; branded ids ID7, GI2). A user id is Better Auth's `user.id`: the account a
 * session, a desktop grant or a cloud host acts for. The API owns every row that holds one (projects, storage
 * tenants, billing owners), the page reads it from its session, and a commit's author address can name one, so the
 * kind is declared here, where the revisions engine reaches it too (`@taucad/types/user-id` re-exports it). The API
 * parses it where Better Auth hands a user to Tau's code
 * (`SessionResolver`, `DesktopGrantVerifier`); everything after that point carries the kind.
 *
 * A user id is opaque. Tau's `generateId` hook mints `user_` and 21 letters or digits, but Better Auth's own default
 * (32 letters and digits) may have minted older rows, so the format bounds the id rather than requiring a prefix: 1 to
 * 128 letters, digits and `. _ : -`, never a whole `.` or `..`. Every id either mint produces is inside it, and it is
 * the identity format billing's wire has always required of an owner (`financialIdentitySchema`), so no row an earlier
 * build wrote and no owner billing ever accepted is refused.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One user account, as Better Auth's `user.id` names it. @public */
export type UserId = Id<'UserId'>;

/** Validates and brands a user id: 1 to 128 letters, digits and `. _ : -`, never a whole `.` or `..`. @public */
export const userIdSchema: IdSchema<UserId> = idSchema(opaqueIdFormat({ noun: 'user id', maxLength: 128 }));
