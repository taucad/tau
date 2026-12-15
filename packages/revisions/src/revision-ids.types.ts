import type { CheckoutId as ProjectCheckoutId, TreeId as CheckoutTreeId } from '@taucad/project-core/checkout-id';
import type { TurnId as HistoryTurnId } from '@taucad/project-core/chat-history-id';
import type { ChatId as ProjectChatId } from '@taucad/project-core/chat-id';
import type { RevisionId as ProjectRevisionId } from '@taucad/project-core/revision-id';
import type { RevisionBranchName as AuthorityBranchName } from '#revision-authority.js';

/*
 * The id kinds the revision machines carry, as types only: a machine takes them
 * from here so it imports no runtime module outside its own package (I20/AC22).
 */

/** A revision, by the id its git store printed (`@taucad/project-core/revision-id`). @public */
export type RevisionId = ProjectRevisionId;

/** A git tree object id (`@taucad/project-core/checkout-id`). @public */
export type TreeId = CheckoutTreeId;

/** One checkout of a project, `live` or one derived from a branch (`@taucad/project-core/checkout-id`). @public */
export type CheckoutId = ProjectCheckoutId;

/** A branch name git accepts (`#revision-authority.js`'s `revisionBranchNameSchema`). @public */
export type RevisionBranchName = AuthorityBranchName;

/** One chat of a project (`@taucad/project-core/chat-id`). @public */
export type ChatId = ProjectChatId;

/** One turn of a chat (`@taucad/project-core/chat-history-id`). @public */
export type TurnId = HistoryTurnId;
