/*
 * User ids for tests (testing policy: a fixture parses its kind, never casts). The user id format admits a readable
 * name such as `'owner-a'` or `'user_1'` as it is, so a test names the account it means.
 */
import { userIdSchema } from '@taucad/project-core/user-id';
import type { UserId } from '@taucad/project-core/user-id';

/**
 * A user id, parsed.
 *
 * @param name - 1 to 128 letters, digits and `. _ : -`, such as `'owner-a'`.
 * @returns The user id.
 * @throws ZodError - When `name` is not a user id: a test that means one never passes such a name.
 * @public
 */
export const testUserId = (name: string): UserId => userIdSchema.parse(name);
