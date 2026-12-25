import type { CheckoutId as ProjectCheckoutId, TreeId as CheckoutTreeId } from '@taucad/project-core/checkout-id';
import type {
  LeasedRunName as HistoryLeasedRunName,
  RunId as HistoryRunId,
  TurnId as HistoryTurnId,
} from '@taucad/project-core/chat-history-id';
import type { ChatId as ProjectChatId } from '@taucad/project-core/chat-id';
import type { PlacementRequestId as CorePlacementRequestId } from '@taucad/project-core/placement-request-id';
import type { ProjectId as CoreProjectId } from '@taucad/project-core/project-id';
import type { PublicationId as CorePublicationId } from '@taucad/project-core/publication-id';
import type { RevisionId as ProjectRevisionId } from '@taucad/project-core/revision-id';
import type { LeasedShellExecutionName as CoreLeasedShellExecutionName } from '@taucad/project-core/shell-execution-id';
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

/** One run of the agent host (`@taucad/project-core/chat-history-id`). @public */
export type RunId = HistoryRunId;

/**
 * The run an attempt key, a lease record or a revision's provenance names: a run id, or the legacy run id an earlier
 * build wrote (`@taucad/project-core/chat-history-id`). @public
 */
export type LeasedRunName = HistoryLeasedRunName;

/**
 * A shell execution a turn lease holds: a shell execution id, or the legacy name a lease's earlier rule admitted
 * (`@taucad/project-core/shell-execution-id`). @public
 */
export type LeasedShellExecutionName = CoreLeasedShellExecutionName;

/** One request a placement session answers (`@taucad/project-core/placement-request-id`). @public */
export type PlacementRequestId = CorePlacementRequestId;

/** One publication of a version on Tau Cloud (`@taucad/project-core/publication-id`). @public */
export type PublicationId = CorePublicationId;

/** The project a revision root serves (`@taucad/project-core/project-id`). @public */
export type ProjectId = CoreProjectId;
