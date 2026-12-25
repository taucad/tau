/**
 * The host's grant ledger for external agents (R2, WP2 of `docs/research/claude-agent-permissions-and-model-resolution.md`).
 *
 * An "Always Allow" given to Claude Code used to live only where the CLI saved it: in one adapter child's session,
 * which the host replaces routinely, or in `.claude/settings.local.json`, which the CLI stops honouring once Tau's
 * revision capture tracks it. The ledger is Tau's own record of that choice, per project and agent and outside the
 * working tree, so it survives a replaced child and a restarted host. When the adapter offers the same change set
 * again, the host answers the request from the ledger with the allow-once option instead of raising a card, and
 * records the answer in the chat's interrupt stream so the person can see it happened.
 *
 * Only an `allow_always` the person chose creates an entry. Allow once, deny and cancel never do. A change set the
 * canonicaliser does not recognise exactly (a mode change, a removal, a deny rule, an unknown target or version) has
 * no key, so it is never recorded and never answered: the card is raised as before.
 */

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import type { ExternalAgentLogEvent, ExternalAgentTurn, JsonValue } from '@taucad/agent-host';
import { interruptIdSchema, providerPermissionSchema } from '@taucad/agent-host/wire';
import { isRecord } from '@taucad/utils/schema';

import type { AcpAdapter } from '#acp/registry.js';

/** The canonical form of one offered change set: equal keys grant exactly the same thing. @public */
export type AcpGrantKey = string & { readonly __brand: 'AcpGrantKey' };

/**
 * The reviewed adapter whose `allow_always` option describes its change set in `_meta.permission`
 * (`permissionMetadataForAlwaysAllow` in `@agentclientprotocol/claude-agent-acp`). The metadata carries its own
 * `version`, which the canonicaliser checks, so the adapter version is not pinned here.
 */
const reviewedGrantAdapter = {
  id: 'claude',
  package: '@agentclientprotocol/claude-agent-acp',
} as const;

const nonEmpty = z.string().min(1);

/* Loose: `description` and `lifetime` ride along and are deliberately not part of the key. The lifetime the CLI
 * suggests changes with its own state (a tracked local settings file turns `localSettings` into `session`), so a key
 * that included it would miss the very re-ask the ledger exists to answer. */
const toolTargetSchema = z.looseObject({
  type: z.literal('tool'),
  toolName: nonEmpty,
  matcher: z
    .looseObject({
      type: z.literal('provider_rule'),
      provider: z.literal('claudeCode'),
      value: nonEmpty,
    })
    .optional(),
});
const directoryTargetSchema = z.looseObject({
  type: z.literal('filesystem'),
  matcher: z.looseObject({ type: z.literal('directory'), path: nonEmpty }),
});
const grantableChangeSchema = z.looseObject({
  type: z.literal('policy_rule'),
  operation: z.literal('add'),
  ruleBehavior: z.literal('allow'),
  targets: z.array(z.unknown()).min(1),
});
const permissionMetaSchema = z.looseObject({
  version: z.literal(1),
  changes: z.array(z.unknown()).min(1),
});

/**
 * Canonicalise the change set an `allow_always` option describes.
 *
 * Total and pure: every input yields a key or `undefined`. A key exists only when every change adds an allow rule
 * whose every target is a tool (optionally with a Claude Code rule matcher) or a directory; anything else (a mode
 * change, a removal or replacement, a deny or ask rule, an unknown target, an unknown version) makes the whole set
 * ungrantable, because the ledger could not stand in for it faithfully. Targets are deduplicated and sorted, so the
 * order the adapter lists them in does not matter.
 *
 * @param meta - The option's `_meta.permission`, as the adapter sent it.
 * @returns The key, or `undefined` when the change set is not one the ledger may hold.
 * @internal
 */
export const grantKeyOf = (meta: unknown): AcpGrantKey | undefined => {
  const parsed = permissionMetaSchema.safeParse(meta).data;
  if (parsed === undefined) {
    return undefined;
  }
  const targets = new Set<string>();
  for (const raw of parsed.changes) {
    const change = grantableChangeSchema.safeParse(raw).data;
    if (change === undefined) {
      return undefined;
    }
    for (const target of change.targets) {
      const tool = toolTargetSchema.safeParse(target).data;
      const directory = tool === undefined ? directoryTargetSchema.safeParse(target).data : undefined;
      if (tool !== undefined) {
        targets.add(JSON.stringify(['tool', tool.toolName, tool.matcher?.value ?? null]));
      } else if (directory === undefined) {
        return undefined;
      } else {
        targets.add(JSON.stringify(['directory', directory.matcher.path]));
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the brand is earned by the canonicalisation above.
  return JSON.stringify([...targets].toSorted()) as AcpGrantKey;
};

/** What one permission request offers the ledger. @internal */
export type AcpGrantOffer = {
  /** The canonical change set of the request's `allow_always` option. */
  readonly key: AcpGrantKey;
  /** The `allow_always` option the person may choose. */
  readonly alwaysOptionId: string;
  /** The option the host answers with when the ledger already holds the key; absent, the ledger cannot answer. */
  readonly onceOptionId?: string | undefined;
  /** The adapter's own words for the change, for the ledger entry. */
  readonly description?: string | undefined;
};

/**
 * The grant one request offers, when its adapter is the reviewed one and its change set has a key.
 *
 * Read from the raw request, before redaction strips `_meta`. Exactly one `allow_always` option may carry the
 * description; two make the request ambiguous and it is not grantable.
 *
 * @param request - The adapter's `session/request_permission` params.
 * @param adapter - Host-resolved adapter identity, never request-supplied identity.
 * @returns The offer, or `undefined`.
 * @internal
 */
export const grantOfferOf = (
  request: Pick<RequestPermissionRequest, 'options'>,
  adapter: Pick<AcpAdapter, 'id' | 'package'>,
): AcpGrantOffer | undefined => {
  if (adapter.id !== reviewedGrantAdapter.id || adapter.package !== reviewedGrantAdapter.package) {
    return undefined;
  }
  const described = request.options.filter(
    (option) => option.kind === 'allow_always' && option._meta?.['permission'] !== undefined,
  );
  const [always] = described;
  if (always === undefined || described.length !== 1) {
    return undefined;
  }
  const meta = always._meta?.['permission'];
  const key = grantKeyOf(meta);
  if (key === undefined) {
    return undefined;
  }
  const onces = request.options.filter((option) => option.kind === 'allow_once');
  const descriptions =
    isRecord(meta) && Array.isArray(meta['changes'])
      ? meta['changes'].flatMap((change: unknown) =>
          isRecord(change) && typeof change['description'] === 'string' ? [change['description']] : [],
        )
      : [];
  return {
    key,
    alwaysOptionId: always.optionId,
    ...(onces.length === 1 ? { onceOptionId: onces[0]!.optionId } : {}),
    ...(descriptions.length === 0 ? {} : { description: descriptions.join('; ') }),
  };
};

/** The host's record of the person's standing grants for one project. @public */
export type AcpGrantLedger = {
  /**
   * Whether the person granted `key` to `agentId` in this project.
   * @param agentId - The adapter's id.
   * @param key - The canonical change set.
   * @returns `true` only when the ledger holds the key; a missing or unreadable ledger holds nothing.
   */
  has(agentId: string, key: AcpGrantKey): Promise<boolean>;
  /**
   * Record that the person chose "Always Allow" for `key`.
   * @param agentId - The adapter's id.
   * @param grant - The canonical change set and the adapter's description of it.
   */
  record(
    agentId: string,
    grant: {
      readonly key: AcpGrantKey;
      readonly description?: string | undefined;
    },
  ): Promise<void>;
};

const ledgerFileSchema = z.strictObject({
  version: z.literal(1),
  grants: z.array(
    z.strictObject({
      key: z.string().min(1),
      description: z.string().optional(),
      grantedAt: z.string().min(1),
    }),
  ),
});

type LedgerFile = z.infer<typeof ledgerFileSchema>;

/** An agent id becomes a file name only when it cannot name a path. */
const agentFileName = (agentId: string): string | undefined =>
  /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(agentId) && !agentId.includes('..') ? `${agentId}.json` : undefined;

/**
 * A ledger stored as one JSON file per agent under `directory`.
 *
 * The host passes a directory under its config directory keyed by project id, beside the project's checkouts, so the
 * ledger is outside the working tree and never versioned or shared with collaborators. Every `has` reads the file
 * again, so a grant recorded by another host process for the same project, or removed by hand, is seen at once.
 * Writes within one process are serialised and land atomically. A file from a newer version is left untouched and
 * read as empty.
 *
 * @param options - The directory that holds this project's ledger, and the clock entries are stamped with.
 * @returns The ledger.
 * @public
 */
export const createAcpGrantLedger = (options: {
  readonly directory: string;
  readonly now?: (() => Date) | undefined;
}): AcpGrantLedger => {
  const now = options.now ?? (() => new Date());
  let writing: Promise<void> = Promise.resolve();

  const read = async (file: string): Promise<LedgerFile | 'foreign' | undefined> => {
    let text: string;
    try {
      text = await readFile(join(options.directory, file), 'utf8');
    } catch {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      const ledger = ledgerFileSchema.safeParse(parsed).data;
      if (ledger !== undefined) {
        return ledger;
      }
      return isRecord(parsed) && parsed['version'] !== 1 ? 'foreign' : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    has: async (agentId, key) => {
      const file = agentFileName(agentId);
      if (file === undefined) {
        return false;
      }
      const ledger = await read(file);
      return typeof ledger === 'object' && ledger.grants.some((grant) => grant.key === key);
    },
    record: async (agentId, grant) => {
      const file = agentFileName(agentId);
      if (file === undefined) {
        return;
      }
      /* Serialised within this process: each write reads what the one before it wrote. */
      const previous = writing;
      const done = Promise.withResolvers<void>();
      writing = done.promise;
      try {
        await previous;
        const current = await read(file);
        if (current === 'foreign') {
          return;
        }
        const grants = current?.grants ?? [];
        if (grants.some((entry) => entry.key === grant.key)) {
          return;
        }
        const updated: LedgerFile = {
          version: 1,
          grants: [
            ...grants,
            {
              key: grant.key,
              ...(grant.description === undefined ? {} : { description: grant.description }),
              grantedAt: now().toISOString(),
            },
          ],
        };
        await mkdir(options.directory, { recursive: true, mode: 0o700 });
        const target = join(options.directory, file);
        const temporary = join(options.directory, `.${file}-${randomUUID()}.tmp`);
        await writeFile(temporary, `${JSON.stringify(updated, undefined, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
        await rename(temporary, target);
      } finally {
        /* One failed write must not wedge every later one. */
        done.resolve();
      }
    },
  };
};

/**
 * Wrap a turn's `approve` so a request the host marked as answered by the ledger never reaches the person.
 *
 * The marker is `providerPermission.answeredBy: 'host-ledger'` in the payload, which only the host writes
 * (`providerPermissionPayload` builds `providerPermission` from scratch; nothing request-supplied reaches it). Such a
 * request is recorded as a requested and a resolved interrupt in one append, so the chat shows that it was answered
 * and by what, and resolves `approved` with the request's allow-once option. Running through the turn projection's
 * own `approve` keeps the rows after the tool call they answer.
 *
 * @param turn - The turn's seams.
 * @param context - The adapter's id and the id source for the interrupt.
 * @returns The same seams with `approve` answering ledger-marked requests itself.
 * @internal
 */
export const answeringFromLedger = <Turn extends Pick<ExternalAgentTurn, 'append' | 'approve'>>(
  turn: Turn,
  context: { readonly agentId: string; readonly createId: () => string },
): Turn => ({
  ...turn,
  approve: async (request) => {
    const payload = isRecord(request.payload) ? request.payload : undefined;
    const permission = providerPermissionSchema.safeParse(payload?.['providerPermission']).data;
    const options = Array.isArray(payload?.['options']) ? payload['options'] : [];
    const once = options.find(
      (option): option is Record<string, JsonValue> & { readonly optionId: string } =>
        isRecord(option) && option['kind'] === 'allow_once' && typeof option['optionId'] === 'string',
    );
    if (permission?.answeredBy !== 'host-ledger' || once === undefined) {
      return turn.approve(request);
    }
    const interruptId = interruptIdSchema.parse(context.createId());
    const rows: ExternalAgentLogEvent[] = [
      {
        type: 'interrupt.recorded',
        interruptId,
        phase: 'requested',
        reason: request.prompt,
        payload: {
          kind: 'approval',
          prompt: request.prompt,
          agentId: context.agentId,
          ...(request.payload === undefined ? {} : { context: request.payload }),
        },
      },
      {
        type: 'interrupt.recorded',
        interruptId,
        phase: 'resolved',
        reason: 'approved',
        payload: { outcome: 'approved', optionId: once.optionId },
      },
    ];
    await turn.append(rows);
    return { interruptId, outcome: 'approved', optionId: once.optionId };
  },
});
