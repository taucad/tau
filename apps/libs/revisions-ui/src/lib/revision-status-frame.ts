/**
 * A revision status projection as it crosses into the page (branded ids ID3): a desktop host sends it as JSON and the
 * worker as a structured clone, so its ids arrive as text. {@link parseRevisionStatusFrame} gives each its kind, one
 * field and one row at a time: a value its kind refuses is set aside with a warning, and every other field and row is
 * kept as it came.
 */
import { checkoutIdSchema } from '@taucad/project-core/checkout-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { publicationIdSchema } from '@taucad/project-core/publication-id';
import type { PublicationId } from '@taucad/project-core/publication-id';
import { revisionIdSchema } from '@taucad/project-core/revision-id';
import { revisionBranchNameSchema, revisionVersionIdSchema } from '@taucad/revisions';
import type { RevisionBranchName, RevisionLine, RevisionStatusProjection, RevisionVersionId } from '@taucad/revisions';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import type { RevisionId } from '@taucad/project-core/revision-id';

/** The id kinds a status frame carries as text in the fields the page parses. */
type ParsedKind = CheckoutId | ProjectId | PublicationId | RevisionBranchName | RevisionId | RevisionVersionId;

/** `T` with each {@link ParsedKind} in it as text; plain strings and string literal unions are kept. */
type Textual<T> = T extends ParsedKind
  ? string
  : T extends ReadonlyArray<infer Element>
    ? ReadonlyArray<Textual<Element>>
    : T extends Readonly<Record<string, unknown>>
      ? { readonly [Key in keyof T]: Textual<T[Key]> }
      : T;

/**
 * The fields whose ids the page parses: the project the frame is for, the checkouts and branches it routes and acts on,
 * the revisions they name, the project's versions and the revisions they name, and the last publication.
 */
type ParsedField =
  | 'projectId'
  | 'line'
  | 'checkoutId'
  | 'liveCheckoutId'
  | 'waiting'
  | 'headRevisionId'
  | 'branches'
  | 'conflicts'
  | 'publish';

/**
 * A status projection with the ids the page parses as text: what a host or the worker sends, and what the page parses.
 * A projection is one, so a worker posts its own as it is.
 *
 * @public
 */
export type RevisionStatusFrame = Omit<RevisionStatusProjection, ParsedField> &
  Textual<Pick<RevisionStatusProjection, ParsedField>>;

/** The refused values already warned about, by field; at most {@link warnedLimit}, then it starts again. */
const warned = new Set<string>();
const warnedLimit = 256;

/**
 * Parse one id field: its kind, or `undefined` set aside with a warning (once per field and value).
 *
 * @param schema - The id's schema.
 * @param schema.safeParse - Parses a value.
 * @param value - The text the frame held, or `undefined` when it held none.
 * @param field - The field, for the warning.
 * @returns The id, or `undefined` when there was none or its kind refused it.
 */
const idOf = <Kind>(
  schema: Readonly<{ safeParse: (value: unknown) => { success: true; data: Kind } | { success: false } }>,
  value: string | undefined,
  field: string,
): Kind | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    /* Every frame repeats the projection: a refused value warns once, not once per frame. */
    const key = `${field}\u0000${value}`;
    if (!warned.has(key)) {
      if (warned.size >= warnedLimit) {
        warned.clear();
      }
      warned.add(key);
      console.warn(`[revisions] a status frame's ${field} is not one, so it is set aside`);
    }
    return undefined;
  }
  return parsed.data;
};

/**
 * The line a frame names: a line whose branch is not a branch name reads as unknown, with a warning, and a frame that
 * names no line, as one validated only for its project may, reads as unknown too.
 *
 * @param line - The line as it arrived.
 * @returns The line the page reads.
 */
const lineOf = (line: RevisionStatusFrame['line'] | undefined): RevisionLine => {
  if (line === undefined || line.kind === 'unknown') {
    return { kind: 'unknown' };
  }
  const name = idOf(revisionBranchNameSchema, line.name, 'line');
  return name === undefined ? { kind: 'unknown' } : { kind: line.kind, name };
};

/** The publish facet of a frame that carries none: idle, with no versions. */
const noPublish: RevisionStatusProjection['publish'] = {
  phase: 'idle',
  tags: [],
  publicationId: undefined,
  shareUrl: undefined,
  error: undefined,
};

/**
 * Give a status frame's ids their kinds, one field and one row at a time (ID3): a checkout id, branch name or revision
 * id its kind refuses reads as none, a conflict row or a version whose id or revision id is refused is set aside, and each
 * is warned about; nothing else changes. A frame is the projection of one project's root, which opens only for a
 * project id, so a frame whose project is not one is no projection at all.
 *
 * @param frame - The projection as it arrived.
 * @returns The projection the page reads.
 * @throws {Error} `INVALID_REVISION_RESPONSE` when the frame's project is not a project id.
 * @public
 */
export const parseRevisionStatusFrame = (frame: RevisionStatusFrame): RevisionStatusProjection => {
  const {
    projectId,
    line,
    checkoutId,
    liveCheckoutId,
    waiting,
    headRevisionId,
    branches,
    conflicts,
    publish,
    ...rest
  } = frame;
  const project = projectIdSchema.safeParse(projectId);
  if (!project.success) {
    throw Object.assign(new Error('The host returned a revision projection for no project.'), {
      code: 'INVALID_REVISION_RESPONSE',
    });
  }
  const publishFacet = publish as RevisionStatusFrame['publish'] | undefined;
  /* A frame that carries a publish facet carries its versions too, but one from an older host may not. */
  const versions: RevisionStatusFrame['publish']['tags'] | undefined = publishFacet?.tags;
  const waitingBranch =
    waiting?.branch === undefined ? undefined : idOf(revisionBranchNameSchema, waiting.branch, 'waiting branch');
  return {
    ...rest,
    projectId: project.data,
    checkoutId: idOf(checkoutIdSchema, checkoutId, 'checkout id'),
    ...('liveCheckoutId' in frame
      ? {
          liveCheckoutId: idOf(checkoutIdSchema, liveCheckoutId, 'live checkout id'),
        }
      : {}),
    ...(waiting === undefined
      ? {}
      : {
          waiting: {
            kind: waiting.kind,
            ...(waitingBranch === undefined ? {} : { branch: waitingBranch }),
            ...(waiting.runsCommands === undefined ? {} : { runsCommands: waiting.runsCommands }),
          },
        }),
    headRevisionId: idOf(revisionIdSchema, headRevisionId, 'head revision id'),
    line: lineOf(line as RevisionStatusFrame['line'] | undefined),
    /* A frame is validated only for the project it names, so a frame with no branch or conflict list reads as none.
     * A row whose name is not a branch name is set aside: the row is the branch. */
    branches:
      (branches as RevisionStatusFrame['branches'] | undefined)?.flatMap((branch) => {
        const name = idOf(revisionBranchNameSchema, branch.name, 'branch name');
        return name === undefined
          ? []
          : [{ ...branch, name, checkoutId: idOf(checkoutIdSchema, branch.checkoutId, `branch ${name} checkout id`) }];
      }) ?? [],
    conflicts:
      (conflicts as RevisionStatusFrame['conflicts'] | undefined)?.flatMap((conflict) => {
        const revisionId = idOf(revisionIdSchema, conflict.revisionId, 'conflict revision id');
        return revisionId === undefined ? [] : [{ ...conflict, revisionId }];
      }) ?? [],
    /* Likewise a frame with no publish facet, or none of its versions, reads as an idle one with no versions. */
    publish: {
      ...(publishFacet ?? noPublish),
      tags: (versions ?? []).flatMap((tag) => {
        const id = idOf(revisionVersionIdSchema, tag.id, `version ${tag.name} id`);
        const revisionId = idOf(revisionIdSchema, tag.revisionId, `version ${tag.name} revision id`);
        return id === undefined || revisionId === undefined ? [] : [{ ...tag, id, revisionId }];
      }),
      publicationId: idOf(publicationIdSchema, publishFacet?.publicationId, 'publication id'),
    },
  };
};
