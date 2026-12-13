/*
 * The cloud's publication and share kinds (branded ids ID1; OQ-B5: each kind mints its own prefix). A publication is
 * one version of a project shown at a link; a project's link is its one stable address (`/s/tau~shr_…`); an invitation
 * lets one email open a private link. Each id is minted by the API and only Tau stores it, so each has the strict
 * prefixed format, and none reads as another: a link id is never a version's id.
 */
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One publication: a version of a project shown at its link. @public */
export type PublicationId = Id<'PublicationId'>;

/**
 * Validates and brands a publication id: `pub_` followed by 21 letters or digits.
 *
 * @public
 */
export const publicationIdSchema: IdSchema<PublicationId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.publication, noun: 'publication id' }),
);

/**
 * Mint a fresh publication id, by parse of a newly generated value.
 *
 * @returns A new publication id.
 * @public
 */
export const generatePublicationId = (): PublicationId =>
  publicationIdSchema.parse(generatePrefixedId(idPrefix.publication));

/** A project's stable cloud link, the reference in `/s/tau~shr_…`. @public */
export type ProjectShareId = Id<'ProjectShareId'>;

/**
 * Validates and brands a link id: `shr_` followed by 21 letters or digits.
 *
 * @public
 */
export const projectShareIdSchema: IdSchema<ProjectShareId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.projectShare, noun: 'link id' }),
);

/**
 * Mint a fresh link id, by parse of a newly generated value.
 *
 * @returns A new link id.
 * @public
 */
export const generateProjectShareId = (): ProjectShareId =>
  projectShareIdSchema.parse(generatePrefixedId(idPrefix.projectShare));

/** An exact-email invitation to open a private link. @public */
export type ProjectShareAccessId = Id<'ProjectShareAccessId'>;

/**
 * Validates and brands an invitation id: `sga_` followed by 21 letters or digits.
 *
 * @public
 */
export const projectShareAccessIdSchema: IdSchema<ProjectShareAccessId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.projectShareAccess, noun: 'invitation id' }),
);

/**
 * Mint a fresh invitation id, by parse of a newly generated value.
 *
 * @returns A new invitation id.
 * @public
 */
export const generateProjectShareAccessId = (): ProjectShareAccessId =>
  projectShareAccessIdSchema.parse(generatePrefixedId(idPrefix.projectShareAccess));
