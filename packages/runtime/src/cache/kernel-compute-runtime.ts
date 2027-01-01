/**
 * Runtime-owned compute reuse: capability, scope, publication tail.
 *
 * Kernels own identity, residency, admission and codecs; this module owns the
 * reuse scope, the generation fence, the post-delivery publication permit, the
 * aggregate pending budget and the single evaluate service — all over ONE store
 * session, so there is one fence, one coalescing table and one poisoning rule
 * (D5).
 */

import {
  CacheCorruptionError,
  contentDigest,
  createComputeReuseService,
  createMemoryActionStore,
  createMemoryContentStore,
  digestAction,
  digestContent,
  unsupportedCacheMaintenance,
} from '@taucad/cache-core';
import type {
  ActionDigest,
  ActionStore,
  CacheRetention,
  ComputeAction,
  ComputeActionRecord,
  ComputePublicationOutcome,
  ComputePublicationTask,
  ComputeReuseService,
  ContentDigest,
  ContentStore,
} from '@taucad/cache-core';
import { validateComputeEntry } from '#cache/compute-store-records.js';
import { createMemoryComputeEngine } from '#cache/memory-compute-engine.js';
import { createResidentArtifacts, residentArtifactBytes } from '#cache/resident-artifacts.js';
import type {
  ComputeAnnounceResult,
  ComputeAnnouncement,
  ComputeBinding,
  ComputeDiscoveryContext,
  ComputeGeneration,
  ComputeReuseScope,
  ComputeScopeReceipt,
  ComputeScopeSettlement,
  ComputeStore,
  ComputeStoreControl,
  ComputeStoreEngine,
  ComputeStoreEntry,
  ComputeStoreSession,
  ComputeWarmInput,
  ComputeWarmResult,
  KernelComputeCapability,
  OpenComputeScopeInput,
  ResidentCacheBinding,
} from '#types/runtime-compute.types.js';

/** Aggregate publication holds across every scope of one worker (D24, U36). */
const maxPendingBytes = 64 * 1024 * 1024;
const maxPendingEntries = 4096;
/** Milliseconds an announced hold may sit before the runtime abandons it. */
const maxPendingAge = 60_000;
/** Default admission floor: results whose own native call took at least this long (EQ2). */
/** Milliseconds of measured native cost below which nothing is admitted. */
const defaultAdmissionFloor = 1;
/** Teardown budget for the publication tail (I2, U11). */
/** Milliseconds the publication tail may take at teardown. */
const defaultDrainBudget = 2000;
const defaultWarmEntries = 4096;
const defaultWarmBytes = 64 * 1024 * 1024;
/**
 * Bound on the read cache `evaluate` keeps in front of a Durable store session (T5). A Memory
 * binding keeps none: its engine is in the same worker and is itself the cache.
 */
const durableReadCacheBytes = 64 * 1024 * 1024;
/** The Durable read-cache bound on a memory-constrained device; its hits come from IndexedDB instead. */
const constrainedReadCacheBytes = 16 * 1024 * 1024;
/** Bytes a memory-constrained device's memory engine retains (T5). */
const constrainedMemoryEngineBytes = 32 * 1024 * 1024;
/**
 * Best-effort whole-action publications held for idle: the build and mesh of two edits. Each
 * holds its computed value until it runs, so the bound is on held results, not on bytes.
 */
const maxDeferredPublications = 4;
/**
 * Edits whose deferred results are kept (D9 option (d) on (b)). An edit is a content key the worker
 * derives from a build's inputs with lane, view options and format removed, so the preview build,
 * its mesh, the exact replay and every export of one source and parameter set are one edit, across
 * documents.
 */
const maxDeferredEdits = 2;
/** Deferred results one edit may hold: both lanes' builds, one view's mesh and two exports. */
const maxDeferredPerEdit = 5;
/** Aggregate estimated bytes of held deferred values: today's scope-hold bound. */
const maxDeferredBytes = maxPendingBytes;
/** Objects a held-byte estimate visits before it stops counting. */
const maxEstimateNodes = 50_000;

/** What a deferred publication's value is, for drop order: exports go first, then meshes, builds last. */
export type DeferredPublicationKind = 'build' | 'mesh' | 'export';
/** The edit and kind a compute facet publishes under (D9), and what its value holds beyond the estimate. */
export type DeferredPublicationFacet = {
  readonly edit: string;
  readonly kind: DeferredPublicationKind;
  /**
   * Bytes the computed value keeps alive that are not reachable from it, such as a build's native
   * handle, read once the compute returns. Absent, they are charged 0.
   */
  readonly charge?: () => number;
};
const kindRank: Record<DeferredPublicationKind, number> = { export: 0, mesh: 1, build: 2 };

/**
 * Estimate the bytes a computed value keeps alive: the binary views and buffers reachable from it.
 * @param value - The computed value a deferred publication holds until it runs.
 * @returns Reachable binary bytes, each view counted once.
 */
const estimateHeldBytes = (value: unknown): number => {
  const seen = new Set<unknown>();
  const stack: unknown[] = [value];
  let bytes = 0;
  while (stack.length > 0 && seen.size < maxEstimateNodes) {
    const next = stack.pop();
    if (next === null || typeof next !== 'object' || seen.has(next)) {
      continue;
    }
    seen.add(next);
    if (ArrayBuffer.isView(next)) {
      bytes += next.byteLength;
      continue;
    }
    if (next instanceof ArrayBuffer) {
      bytes += next.byteLength;
      continue;
    }
    if (next instanceof Map) {
      for (const [key, entry] of next) {
        stack.push(key, entry);
      }
      continue;
    }
    if (next instanceof Set) {
      for (const entry of next) {
        stack.push(entry);
      }
      continue;
    }
    for (const entry of Object.values(next)) {
      stack.push(entry);
    }
  }
  return bytes;
};

/** What `evaluate` knows about a publication that its action record does not carry. */
type PublicationSource = {
  readonly action: ComputeAction;
  readonly determinism: 'byte-exact' | 'equivalent';
  readonly generation: ComputeGeneration;
  callers: number;
  /** Whether its value is stored as soon as it is computed, without a place in the bounded queue. */
  immediate: boolean;
};

type PendingEntry = {
  readonly digest: ActionDigest;
  readonly estimatedBytes: number;
  readonly announcedAt: number;
};

type ScopeState = {
  readonly operationId: string;
  generation: ComputeGeneration;
  readonly generationPromise: Promise<ComputeGeneration>;
  generationCaptured: boolean;
  readonly discovery: ComputeDiscoveryContext;
  readonly resident: ResidentCacheBinding;
  readonly pending: Map<ActionDigest, PendingEntry>;
  /** Set for a transient frame's scope, which never publishes. */
  readonly hold: string | undefined;
  outcome: 'open' | 'delivered' | 'failed' | 'cancelled';
  receipt: ComputeScopeReceipt | undefined;
  settle: ((settlement: ComputeScopeSettlement) => void) | undefined;
  settled: boolean;
  running: boolean;
};

/** Registered opaque durable store specs. Host engines register theirs in W2. @internal */
const durableEngines = new WeakMap<
  ComputeStore,
  {
    readonly engine: ComputeStoreEngine;
    readonly workspace: string;
    readonly control: ComputeStoreControl;
    readonly generation?: () => Promise<ComputeGeneration>;
  }
>();

/**
 * Register a host-minted durable store spec against its engine.
 * @param input - The opaque spec, its engine and the workspace it addresses.
 * @returns The opaque spec, ready to place in a `durable` binding.
 * @internal
 */
export const _registerComputeStore = (input: {
  readonly spec: ComputeStore;
  readonly engine: ComputeStoreEngine;
  readonly workspace: string;
  readonly control: ComputeStoreControl;
  readonly generation?: () => Promise<ComputeGeneration>;
}): ComputeStore => {
  durableEngines.set(input.spec, {
    engine: input.engine,
    workspace: input.workspace,
    control: input.control,
    ...(input.generation ? { generation: input.generation } : {}),
  });
  return input.spec;
};

/**
 * Mint the opaque spec of one workspace of a durable engine (SQLite, IndexedDB), whose control reads through the
 * engine's own authority for that workspace on every call.
 * @param input - The engine and the workspace key the spec addresses.
 * @returns The registered opaque spec.
 * @internal
 */
export const _registerEngineWorkspace = (input: {
  readonly store: {
    readonly engine: ComputeStoreEngine;
    readonly control: (input: { readonly workspace: string }) => Promise<ComputeStoreControl>;
  };
  readonly workspace: string;
}): ComputeStore => {
  const authority = async (): Promise<ComputeStoreControl> => input.store.control({ workspace: input.workspace });
  return _registerComputeStore({
    // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- the brand is established by registration.
    spec: {} as ComputeStore,
    engine: input.store.engine,
    workspace: input.workspace,
    control: {
      async inspect(request) {
        const control = await authority();
        return control.inspect(request);
      },
      async clear(request) {
        const control = await authority();
        return control.clear(request);
      },
      async collect(request) {
        const control = await authority();
        return control.collect(request);
      },
    },
  });
};

/** Resolve a same-realm opaque store for trusted transport composition. @internal */
export const _resolveComputeStore = (
  spec: ComputeStore,
):
  | {
      readonly engine: ComputeStoreEngine;
      readonly workspace: string;
      readonly control: ComputeStoreControl;
      readonly generation?: () => Promise<ComputeGeneration>;
    }
  | undefined => durableEngines.get(spec);

const emptySettlement = (status: ComputeScopeSettlement['status'], reason?: string): ComputeScopeSettlement => ({
  status,
  published: [],
  omitted: [],
  conflicts: [],
  ...(reason === undefined ? {} : { reason }),
});

/**
 * Fixed identity for an opaque owned byte leaf; independent of codec metadata.
 * @param digest - Validated identity of the owned payload.
 * @returns Its canonical store action.
 */
const contentAction = (digest: ContentDigest): ComputeAction => ({
  schemaVersion: 1,
  namespace: 'tau.compute.content',
  producer: { id: 'tau.runtime.content', version: '1', implementationAssets: [] },
  operation: 'bytes',
  inputs: [{ kind: 'content', role: 'bytes', digest: contentDigest({ value: digest }) }],
  arguments: {},
  environment: {},
  codec: { id: 'tau.runtime.bytes', version: '1' },
});

/** Producer writes held only until their publication reaches the store session. */
type PublicationStaging = ContentStore & {
  /** The staged bytes themselves, for the session put that copies them. */
  readonly peek: (digest: ContentDigest) => Uint8Array<ArrayBuffer> | undefined;
  /** One publication of these digests settled: drop each once no other publication still stages it. */
  readonly release: (digests: Iterable<ContentDigest>) => void;
  readonly heldBytes: () => number;
};

/**
 * Stage producer writes for a binding whose engine is itself the cache (T5: Memory).
 *
 * A publication writes its closure, then puts it to the session, which keeps its own copy; the
 * staged bytes are released there, so nothing is held twice. Only a publication aborted between
 * its writes and its put leaves bytes behind; they are evicted oldest first past `maxBytes`.
 * @param maxBytes - Bound on bytes staged at once.
 * @returns The staging content store.
 */
const createPublicationStaging = (maxBytes: number): PublicationStaging => {
  const entries = new Map<ContentDigest, { readonly bytes: Uint8Array<ArrayBuffer>; writers: number }>();
  let held = 0;
  let evictions = 0;
  const remove = (digest: ContentDigest): void => {
    const entry = entries.get(digest);
    if (entry) {
      entries.delete(digest);
      held -= entry.bytes.byteLength;
    }
  };
  return {
    read: async ({ digest, signal }) => {
      signal?.throwIfAborted();
      const entry = entries.get(digest);
      return entry ? { status: 'hit', bytes: new Uint8Array(entry.bytes) } : { status: 'miss' };
    },
    write: async ({ digest, bytes, signal }) => {
      signal?.throwIfAborted();
      const existing = entries.get(digest);
      if (existing) {
        existing.writers += 1;
        return { status: 'existing' };
      }
      if (bytes.byteLength > maxBytes) {
        return { status: 'rejected', reason: 'entry-too-large' };
      }
      for (const [oldest] of entries) {
        if (held + bytes.byteLength <= maxBytes) {
          break;
        }
        remove(oldest);
        evictions += 1;
      }
      entries.set(digest, { bytes, writers: 1 });
      held += bytes.byteLength;
      return { status: 'stored' };
    },
    maintenance: {
      status: 'supported',
      inspect: async ({ signal }) => {
        signal?.throwIfAborted();
        return {
          status: 'supported',
          statistics: { entries: entries.size, bytes: held, hits: 0, misses: 0, evictions },
        };
      },
      clear: async ({ signal }) => {
        signal?.throwIfAborted();
        entries.clear();
        held = 0;
        return { status: 'cleared' };
      },
    },
    peek: (digest) => entries.get(digest)?.bytes,
    release: (digests) => {
      for (const digest of digests) {
        const entry = entries.get(digest);
        if (entry && --entry.writers <= 0) {
          remove(digest);
        }
      }
    },
    heldBytes: () => held,
  };
};

/** The store pair `evaluate` uses, and the bytes it holds in front of the session. */
type AdaptedSession = {
  readonly contentStore: ContentStore;
  readonly actionStore: ActionStore;
  readonly heldBytes: () => Promise<number>;
};

/**
 * Adapt one store session to the content/action store pair `evaluate` uses.
 *
 * Whole-action reuse and kernel-scope reuse therefore share one physical store,
 * one generation and one poisoning rule instead of being implemented twice.
 * @param options - The worker's one store session, what `evaluate` knows about each publication in
 * flight, the live generation reader and the read-cache bound (0 keeps none).
 * @returns The adapted store pair.
 */
const adaptSession = (options: {
  readonly session: ComputeStoreSession;
  readonly publications: ReadonlyMap<ActionDigest, PublicationSource>;
  readonly liveGeneration: () => Promise<ComputeGeneration>;
  readonly readCacheBytes: number;
}): AdaptedSession => {
  const { session, publications, liveGeneration, readCacheBytes } = options;
  // The bounded LRU tiers are a read cache only: the session is the one writer.
  // Its only writer is this realm's publication, which already owns and hashed each leaf (one
  // producer hash); the store session's authority verifies them again on put (U20).
  const tier =
    readCacheBytes > 0
      ? {
          content: createMemoryContentStore({ maxBytes: readCacheBytes, ownsProducerWrites: true }),
          action: createMemoryActionStore({ maxBytes: readCacheBytes }),
        }
      : undefined;
  // Without a tier (a Memory binding, whose engine is the cache), producer writes are staged
  // until their put, and every hit reads the engine.
  const staging = tier ? undefined : createPublicationStaging(maxPendingBytes);
  const contentCache: ContentStore = tier?.content ?? staging!;
  /**
   * The action each looked-up root content belongs to, so the content read that follows the
   * lookup can fetch it again when no tier holds it. Digests only; bounded like the pending entries.
   */
  const roots = new Map<ContentDigest, ActionDigest>();
  const rememberRoot = (content: ContentDigest, action: ActionDigest): void => {
    roots.delete(content);
    roots.set(content, action);
    for (const [oldest] of roots) {
      if (roots.size <= maxPendingEntries) {
        break;
      }
      roots.delete(oldest);
    }
  };
  const clearCaches = async (): Promise<void> => {
    roots.clear();
    await contentCache.maintenance.clear({});
    await tier?.action.maintenance.clear({});
  };
  let { generation } = session;
  const refreshGeneration = async (): Promise<ComputeGeneration> => {
    const current = await liveGeneration();
    if (current !== generation) {
      generation = current;
      await clearCaches();
    }
    return current;
  };
  const isCurrent = async (expected: ComputeGeneration): Promise<boolean> => {
    if ((await refreshGeneration()) === expected) {
      return true;
    }
    // Another request may have refreshed before this request finished its writes.
    // Clear again so late writes from the old generation cannot become new hits.
    await clearCaches();
    return false;
  };
  const fetchLeaf = async (input: {
    readonly digest: ContentDigest;
    readonly generation: ComputeGeneration;
    readonly maxBytes?: number;
    readonly signal?: AbortSignal;
  }): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const action = contentAction(input.digest);
    const digest = await digestAction({ action });
    const result = await session.get({
      digests: [digest],
      maxEntries: 1,
      maxBytes: input.maxBytes ?? defaultWarmBytes,
      generation: input.generation,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const entry = result.status === 'ok' ? result.entries[0] : undefined;
    if (
      !entry ||
      entry.bytes.byteLength > (input.maxBytes ?? defaultWarmBytes) ||
      entry.actionDigest !== digest ||
      entry.contentDigest !== input.digest ||
      (entry.requiredContent?.length ?? 0) !== 0 ||
      entry.mediaType !== 'application/octet-stream' ||
      (await digestAction({ action: entry.action })) !== digest ||
      // The tier trusts its writer, so a leaf headed there is verified here. Without a tier the
      // leaf goes straight to `readCache`, which verifies it before decoding.
      (tier !== undefined && (await digestContent({ bytes: entry.bytes })) !== input.digest) ||
      !(await isCurrent(input.generation))
    ) {
      return undefined;
    }
    input.signal?.throwIfAborted();
    return entry.bytes;
  };
  /**
   * Fetch a looked-up root's content again; `readCache` verifies its digest before decoding.
   * @param input - The root's action and content identities.
   * @returns The engine's copy of the root bytes, or `undefined` once it is gone.
   */
  const fetchRoot = async (input: {
    readonly action: ActionDigest;
    readonly digest: ContentDigest;
    readonly generation: ComputeGeneration;
    readonly signal?: AbortSignal;
  }): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    const result = await session.get({
      digests: [input.action],
      maxEntries: 1,
      maxBytes: defaultWarmBytes,
      generation: input.generation,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const entry = result.status === 'ok' ? result.entries[0] : undefined;
    return entry?.actionDigest === input.action && entry.contentDigest === input.digest ? entry.bytes : undefined;
  };
  const validRoot = async (entry: ComputeStoreEntry, digest: ActionDigest): Promise<boolean> =>
    entry.bytes.byteLength <= defaultWarmBytes &&
    entry.actionDigest === digest &&
    (await validateComputeEntry(entry)) !== undefined;
  /** Bytes this realm wrote for a publication, before its put. */
  const stagedContent = async (
    digest: ContentDigest,
    signal?: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer> | undefined> => {
    if (staging) {
      signal?.throwIfAborted();
      return staging.peek(digest);
    }
    const content = await contentCache.read({ digest, ...(signal ? { signal } : {}) });
    return content.status === 'hit' ? content.bytes : undefined;
  };
  const contentStore: ContentStore = {
    ...contentCache,
    read: async (input) => {
      const current = await refreshGeneration();
      const cached = await contentCache.read(input);
      if (cached.status === 'hit') {
        return (await isCurrent(current)) ? cached : { status: 'miss' };
      }
      const root = roots.get(input.digest);
      const bytes =
        root === undefined
          ? await fetchLeaf({ ...input, generation: current })
          : await fetchRoot({ ...input, action: root, generation: current });
      if (!bytes) {
        return { status: 'miss' };
      }
      if (!tier) {
        // The engine already handed out its own copy; nothing in this realm keeps it.
        return (await isCurrent(current)) ? { status: 'hit', bytes } : { status: 'miss' };
      }
      await contentCache.write({ ...input, bytes });
      return (await isCurrent(current)) ? { status: 'hit', bytes: new Uint8Array(bytes) } : { status: 'miss' };
    },
  };
  /**
   * Put one publication's closure to the session, then record it in the tier when there is one.
   * @param input - The closure's entries, its action record and the generation it was built in.
   * @returns The action store's publication outcome.
   */
  const putClosure = async (input: {
    readonly entries: readonly ComputeStoreEntry[];
    readonly record: ComputeActionRecord;
    readonly current: ComputeGeneration;
    readonly signal?: AbortSignal;
  }): ReturnType<ActionStore['publish']> => {
    const { record, current, signal } = input;
    const result = await session.put({
      entries: input.entries,
      generation: current,
      durability: 'disposable',
      ...(signal ? { signal } : {}),
    });
    if (result.status !== 'committed') {
      const reason = result.status === 'quota' || result.status === 'stale-generation' ? result.status : 'unavailable';
      return { status: 'rejected', reason };
    }
    if (!result.published.includes(record.actionDigest)) {
      return { status: 'rejected', reason: 'conflict' };
    }
    if (!(await isCurrent(current))) {
      return { status: 'rejected', reason: 'stale-generation' };
    }
    return tier ? tier.action.publish({ record, ...(signal ? { signal } : {}) }) : { status: 'published' };
  };
  /**
   * Look one action up in the session and rebuild its record from the validated root.
   * @param digest - The action to look up.
   * @param current - The generation the lookup runs in.
   * @param signal - Cancels the lookup.
   * @returns The root entry and its record, or `undefined` on a miss.
   */
  const lookupRoot = async (
    digest: ActionDigest,
    current: ComputeGeneration,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly entry: ComputeStoreEntry; readonly record: ComputeActionRecord } | undefined> => {
    const result = await session.get({
      digests: [digest],
      maxEntries: 1,
      maxBytes: defaultWarmBytes,
      generation: current,
      ...(signal ? { signal } : {}),
    });
    const entry = result.status === 'ok' ? result.entries[0] : undefined;
    if (!entry || !(await validRoot(entry, digest)) || !(await isCurrent(current))) {
      return undefined;
    }
    const requiredContent = [...new Set(entry.requiredContent ?? [])].sort();
    if (requiredContent.length + 1 > maxPendingEntries) {
      return undefined;
    }
    rememberRoot(entry.contentDigest, entry.actionDigest);
    return {
      entry,
      record: {
        schemaVersion: 1,
        actionDigest: entry.actionDigest,
        codec: entry.action.codec,
        output: { digest: entry.contentDigest, size: entry.bytes.byteLength, mediaType: entry.mediaType },
        dependencies: entry.action.inputs.filter((input) => input.kind === 'action').map((input) => input.digest),
        ...(requiredContent.length > 0 ? { requiredContent } : {}),
      },
    };
  };
  const publish: ActionStore['publish'] = async ({ record, signal }) => {
    const current = await refreshGeneration();
    const source = publications.get(record.actionDigest);
    const content = await stagedContent(record.output.digest, signal);
    if (!source || source.generation !== current || content?.byteLength !== record.output.size) {
      return { status: 'rejected', reason: 'unavailable' };
    }
    const requiredContent = [...new Set(record.requiredContent ?? [])].sort();
    if (requiredContent.length + 1 > maxPendingEntries) {
      return { status: 'rejected', reason: 'entry-too-large' };
    }
    let bytes = content.byteLength;
    const entries: ComputeStoreEntry[] = [];
    for (const required of requiredContent) {
      // oxlint-disable-next-line no-await-in-loop -- read only already-owned parts before atomic session publication.
      const leaf = await stagedContent(required, signal);
      if (!leaf) {
        return { status: 'rejected', reason: 'unavailable' };
      }
      bytes += leaf.byteLength;
      if (bytes > maxPendingBytes) {
        return { status: 'rejected', reason: 'entry-too-large' };
      }
      const action = contentAction(required);
      entries.push({
        action,
        // oxlint-disable-next-line no-await-in-loop -- leaf identity is verified in the bounded publication order.
        actionDigest: await digestAction({ action }),
        contentDigest: required,
        mediaType: 'application/octet-stream',
        bytes: leaf,
        determinism: 'byte-exact',
      });
    }
    if (bytes > maxPendingBytes || !(await isCurrent(current))) {
      return { status: 'rejected', reason: 'unavailable' };
    }
    entries.push({
      action: source.action,
      actionDigest: record.actionDigest,
      contentDigest: record.output.digest,
      mediaType: record.output.mediaType,
      bytes: content,
      determinism: source.determinism,
      ...(requiredContent.length > 0 ? { requiredContent } : {}),
    });
    return putClosure({ entries, record, current, ...(signal ? { signal } : {}) });
  };
  return {
    contentStore,
    actionStore: {
      read: async ({ digest, signal }) => {
        const current = await refreshGeneration();
        const cached = tier ? await tier.action.read({ digest, ...(signal ? { signal } : {}) }) : undefined;
        if (cached?.status === 'hit') {
          // The content tier may have evicted this root while its record stayed.
          rememberRoot(cached.record.output.digest, cached.record.actionDigest);
          return (await isCurrent(current)) ? cached : { status: 'miss' };
        }
        const root = await lookupRoot(digest, current, signal);
        if (!root) {
          return { status: 'miss' };
        }
        const { entry, record } = root;
        if (!tier) {
          // `readCache` reads the root and every leaf next, each from the engine, and verifies them.
          return { status: 'hit', record };
        }
        let bytes = entry.bytes.byteLength;
        const leaves: Array<{ digest: ContentDigest; bytes: Uint8Array<ArrayBuffer> }> = [];
        for (const required of record.requiredContent ?? []) {
          // oxlint-disable-next-line no-await-in-loop -- reuse the verified leaf tier before loading another metadata root.
          const cachedLeaf = await contentCache.read({ digest: required, ...(signal ? { signal } : {}) });
          const leaf =
            cachedLeaf.status === 'hit'
              ? cachedLeaf.bytes
              : // oxlint-disable-next-line no-await-in-loop -- bound aggregate bytes before admitting the next owned leaf.
                await fetchLeaf({
                  digest: required,
                  generation: current,
                  maxBytes: defaultWarmBytes - bytes,
                  ...(signal ? { signal } : {}),
                });
          if (!leaf || bytes + leaf.byteLength > defaultWarmBytes) {
            return { status: 'miss' };
          }
          bytes += leaf.byteLength;
          if (cachedLeaf.status === 'miss') {
            leaves.push({ digest: required, bytes: leaf });
          }
        }
        if (!(await isCurrent(current))) {
          return { status: 'miss' };
        }
        await Promise.all(leaves.map(async (leaf) => contentCache.write({ ...leaf, ...(signal ? { signal } : {}) })));
        await contentCache.write({ digest: entry.contentDigest, bytes: entry.bytes, ...(signal ? { signal } : {}) });
        await tier.action.publish({ record, ...(signal ? { signal } : {}) });
        return (await isCurrent(current)) ? { status: 'hit', record } : { status: 'miss' };
      },
      publish: staging
        ? async (input) => {
            try {
              return await publish(input);
            } finally {
              // Settled either way: the engine holds its copy, or nothing will put these bytes.
              staging.release([input.record.output.digest, ...new Set(input.record.requiredContent ?? [])]);
            }
          }
        : publish,
      maintenance: unsupportedCacheMaintenance,
    },
    heldBytes: async () => {
      if (staging) {
        return staging.heldBytes();
      }
      const [content, action] = await Promise.all([
        tier!.content.maintenance.inspect({}),
        tier!.action.maintenance.inspect({}),
      ]);
      return (
        (content.status === 'supported' ? content.statistics.bytes : 0) +
        (action.status === 'supported' ? action.statistics.bytes : 0)
      );
    },
  };
};

/** One worker's compute facet, resolved once from its transport binding. @internal */
export type ComputeCapabilityHost = {
  /**
   * The compute facet of one operation.
   *
   * `hold` names a transient frame: its best-effort results queue but never publish unless
   * `releaseHeld` later names the same frame, and its scopes are abandoned (R4).
   */
  readonly capability: (
    signal: AbortSignal,
    operationId?: string,
    options?: {
      readonly hold?: string;
      /** The content-derived edit and the kind of result this facet publishes (D9). */
      readonly publication?: DeferredPublicationFacet;
      /**
       * Store each computed value before `evaluate` returns it, for an operation that computes many: the queue of
       * unkeyed results keeps four. A held frame's results still wait, since the frame may never be adopted.
       */
      readonly immediate?: boolean;
    },
  ) => KernelComputeCapability;
  /**
   * Permit the publication tail of every closed scope.
   *
   * Called by the runtime only after the operation's result has actually been
   * delivered to the client. A microtask, a `.then` or an unawaited export is
   * not this barrier (D2, I2, U9, U35).
   */
  readonly permitPublication: () => void;
  /**
   * Stop the running deferred publication at its next await: an operation was admitted.
   * It stays first in the queue and runs again at the next idle.
   */
  readonly interruptPublication: () => void;
  /**
   * A committed state adopted a transient frame's results: its queued publications may now run
   * at the next permit, once each, even though the frame itself was superseded.
   */
  readonly releaseHeld: (hold: string) => void;
  /** The worker's operation lane drained: run eligible deferred publications. */
  readonly notifyIdle: () => void;
  /** Await every settled receipt within a budget, then abandon the rest (U11, U36). */
  readonly drain: (input?: { readonly deadline?: number }) => Promise<void>;
  readonly dispose: () => Promise<void>;
  /** Authority-side inspect/clear/collect, when this binding has a control facet. */
  readonly control: ComputeStoreControl | undefined;
  /** Bytes the read cache in front of the store session holds now; 0 for a binding without one. */
  readonly readCacheBytes: () => Promise<number>;
};

/** Off installs nothing: every lifecycle hook is an explicit no-operation. */
const noOperation = (): void => {
  // Off has no scope, no store session and no publication tail to act on.
};
const noAsyncOperation = async (): Promise<void> => {
  noOperation();
};

const offHost: ComputeCapabilityHost = {
  capability: () => ({ status: 'off' }),
  permitPublication: noOperation,
  interruptPublication: noOperation,
  releaseHeld: noOperation,
  notifyIdle: noOperation,
  drain: noAsyncOperation,
  dispose: noAsyncOperation,
  control: undefined,
  readCacheBytes: async () => 0,
};

/**
 * Resolve one worker's compute facet from its transport binding.
 *
 * `off` constructs nothing at all: no engine, no session, no evaluate service,
 * no telemetry (D14, U1). A `durable` spec that this realm cannot resolve
 * degrades to memory with one diagnostic; required work still refuses a false
 * durability guarantee.
 * @internal
 * @param input - The bound facet, the workspace it addresses and a diagnostic sink.
 * @returns The worker-scoped compute host.
 */
export const createComputeCapabilityHost = (input: {
  readonly binding: ComputeBinding;
  readonly workspace: string;
  readonly onDiagnostic?: (message: string) => void;
  readonly onScopeSettled?: (summary: {
    readonly operationId: string;
    readonly generation: ComputeGeneration;
    readonly settlement: ComputeScopeSettlement;
  }) => void;
  /**
   * Whether the worker has no operation admitted to its lane. Deferred publications run only
   * then; absent means always idle (a host with no lane of its own).
   */
  readonly isIdle?: () => boolean;
  /** One deferred publication settled: stored, skipped, or dropped without running. */
  readonly onPublicationSettled?: (summary: {
    readonly actionDigest: ActionDigest;
    readonly operationId: string;
    readonly status: ComputePublicationOutcome['status'] | 'dropped';
    readonly reason?: string;
    /** Milliseconds from its first run to settlement; 0 when dropped before running. */
    readonly duration: number;
    /** The edit and kind it was queued under, when the facet named them. */
    readonly edit?: string;
    readonly kind?: DeferredPublicationKind;
    /** Estimated bytes its value held while queued. */
    readonly heldBytes?: number;
  }) => void;
}): ComputeCapabilityHost => {
  if (input.binding.mode === 'off') {
    return offHost;
  }

  const memoryConstrained = input.binding.memoryConstrained === true;
  const memory = createMemoryComputeEngine(memoryConstrained ? { maxBytes: constrainedMemoryEngineBytes } : {});
  const resolved = input.binding.mode === 'durable' ? durableEngines.get(input.binding.store) : undefined;
  if (input.binding.mode === 'durable' && !resolved) {
    input.onDiagnostic?.(
      'Compute reuse degraded to memory: the supplied durable store spec is not resolvable in this realm.',
    );
  }
  const mode: 'memory' | 'durable' = resolved ? 'durable' : 'memory';
  const engine = resolved?.engine ?? memory.engine;
  const workspace = resolved?.workspace ?? input.workspace;
  const control = resolved?.control ?? memory.control({ workspace });
  let readCacheBytes = 0;
  if (mode === 'durable') {
    readCacheBytes = memoryConstrained ? constrainedReadCacheBytes : durableReadCacheBytes;
  }

  let sessionPromise: Promise<ComputeStoreSession> | undefined;
  const openSession = async (): Promise<ComputeStoreSession> => {
    sessionPromise ??= engine.open({ workspace });
    const pending = sessionPromise;
    try {
      return await pending;
    } catch (error) {
      if (sessionPromise === pending) {
        sessionPromise = undefined;
      }
      throw error;
    }
  };

  /**
   * Bounded by actions in flight: each entry remains until its last caller settles. A deferred
   * publication is a caller too, until it settles, so the store adapter can still accept it.
   */
  const publications = new Map<ActionDigest, PublicationSource>();
  const residents = createResidentArtifacts(residentArtifactBytes(memoryConstrained));
  const releasePublication = (digest: ActionDigest): void => {
    const source = publications.get(digest);
    if (source && --source.callers === 0) {
      publications.delete(digest);
    }
  };

  /** Which operation each capability signal belongs to, for settlement telemetry. */
  const operations = new WeakMap<AbortSignal, string>();
  /** Which transient frame each capability signal computes for, if any (R4). */
  const holds = new WeakMap<AbortSignal, string>();
  /** Which edit and result kind each capability signal publishes, if its facet named them (D9). */
  const edits = new WeakMap<AbortSignal, DeferredPublicationFacet>();
  let sequence = 0;
  type DeferredPublication = {
    readonly task: ComputePublicationTask;
    readonly generation: ComputeGeneration;
    readonly operationId: string;
    readonly edit: string | undefined;
    readonly kind: DeferredPublicationKind | undefined;
    readonly heldBytes: number;
    readonly sequence: number;
    permitted: boolean;
    /** A transient frame's result: never permitted while held. */
    hold: string | undefined;
    /** Released by a committed state, so its superseded frame's abort no longer cancels it. */
    released: boolean;
    startedAt: number | undefined;
  };
  /** Best-effort publications waiting for delivery and idle, oldest first (D1). */
  const deferred: DeferredPublication[] = [];
  let running: { readonly entry: DeferredPublication; readonly controller: AbortController } | undefined;
  let pumpPromise: Promise<void> | undefined;
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  let draining = false;

  const settleDeferred = (
    entry: DeferredPublication,
    status: ComputePublicationOutcome['status'] | 'dropped',
    reason?: string,
  ): void => {
    const index = deferred.indexOf(entry);
    if (index !== -1) {
      deferred.splice(index, 1);
    }
    releasePublication(entry.task.actionDigest);
    input.onPublicationSettled?.({
      actionDigest: entry.task.actionDigest,
      operationId: entry.operationId,
      status,
      ...(reason === undefined ? {} : { reason }),
      duration: entry.startedAt === undefined ? 0 : Date.now() - entry.startedAt,
      ...(entry.edit === undefined ? {} : { edit: entry.edit }),
      ...(entry.kind === undefined ? {} : { kind: entry.kind }),
      heldBytes: entry.heldBytes,
    });
  };

  /**
   * The task to drop first among candidates: a held transient frame, then an unkeyed task, then by
   * kind (exports, meshes, builds), then the older edit, then the older task.
   * @param candidates - Queued tasks that may be dropped.
   * @param editAge - Each edit's recency, lower is older.
   * @returns The task to drop, or undefined.
   */
  const firstToDrop = (
    candidates: readonly DeferredPublication[],
    editAge: ReadonlyMap<string, number>,
  ): DeferredPublication | undefined => {
    const score = (entry: DeferredPublication): readonly number[] => [
      entry.hold === undefined ? 1 : 0,
      entry.edit === undefined ? 0 : 1,
      entry.kind === undefined ? 0 : kindRank[entry.kind],
      entry.edit === undefined ? 0 : (editAge.get(entry.edit) ?? 0),
      entry.sequence,
    ];
    const precedes = (a: readonly number[], b: readonly number[]): boolean =>
      (a.map((value, index) => value - (b[index] ?? 0)).find((delta) => delta !== 0) ?? 0) < 0;
    let best: DeferredPublication | undefined;
    let bestScore: readonly number[] = [];
    for (const entry of candidates) {
      const entryScore = score(entry);
      if (best === undefined || precedes(entryScore, bestScore)) {
        best = entry;
        bestScore = entryScore;
      }
    }
    return best;
  };

  /**
   * Hold every bound on the deferred queue (D9). Unkeyed tasks keep today's count of four. Keyed
   * tasks keep the newest two edits (an edit whose every task is a held frame goes first), at most
   * five tasks per edit, dropping exports, then meshes, and never a build within its edit's cap.
   * Every held value together stays under the aggregate byte guard.
   */
  const enforceBounds = (): void => {
    const active = running?.entry;
    const droppable = (entry: DeferredPublication): boolean => entry !== active;
    for (;;) {
      const unkeyed = deferred.filter((queued) => queued.edit === undefined);
      if (unkeyed.length <= maxDeferredPublications) {
        break;
      }
      // A full queue drops the oldest disposable work, held transient results first; it never backpressures a render.
      const oldest =
        unkeyed.find((queued) => droppable(queued) && queued.hold !== undefined) ??
        unkeyed.find((queued) => droppable(queued));
      if (!oldest) {
        break;
      }
      settleDeferred(oldest, 'dropped', 'queue-full');
    }
    const byEdit = (): Map<string, DeferredPublication[]> => {
      const grouped = new Map<string, DeferredPublication[]>();
      for (const queued of deferred) {
        if (queued.edit !== undefined) {
          const group = grouped.get(queued.edit);
          if (group) {
            group.push(queued);
          } else {
            grouped.set(queued.edit, [queued]);
          }
        }
      }
      return grouped;
    };
    for (;;) {
      const grouped = byEdit();
      if (grouped.size <= maxDeferredEdits) {
        break;
      }
      const ordered = [...grouped.entries()]
        .map(([edit, tasks]) => ({
          edit,
          tasks,
          newest: Math.max(...tasks.map((task) => task.sequence)),
          held: tasks.every((task) => task.hold !== undefined),
        }))
        .filter((group) => group.tasks.some((task) => droppable(task)))
        .toSorted((a, b) => a.newest - b.newest);
      const victim = ordered.find((group) => group.held) ?? ordered[0];
      if (!victim) {
        break;
      }
      for (const task of victim.tasks.filter((queued) => droppable(queued))) {
        settleDeferred(task, 'dropped', 'queue-full');
      }
    }
    const editAge = new Map<string, number>();
    for (const [edit, tasks] of byEdit()) {
      editAge.set(edit, Math.max(...tasks.map((task) => task.sequence)));
    }
    for (const [, tasks] of byEdit()) {
      let remaining = tasks;
      while (remaining.length > maxDeferredPerEdit) {
        const victim = firstToDrop(
          remaining.filter((task) => droppable(task) && task.kind !== 'build'),
          editAge,
        );
        if (!victim) {
          break;
        }
        settleDeferred(victim, 'dropped', 'queue-full');
        remaining = remaining.filter((task) => task !== victim);
      }
    }
    for (;;) {
      let total = 0;
      for (const queued of deferred) {
        total += queued.heldBytes;
      }
      if (total <= maxDeferredBytes) {
        break;
      }
      const victim = firstToDrop(
        deferred.filter((queued) => droppable(queued)),
        editAge,
      );
      if (!victim) {
        break;
      }
      settleDeferred(victim, 'dropped', 'held-bytes');
    }
  };

  const schedulePublication = (task: ComputePublicationTask): void => {
    const source = publications.get(task.actionDigest);
    if (!source) {
      // The evaluation that computed it has already settled; nothing can accept it any more.
      return;
    }
    source.callers += 1;
    const publication = task.signal && edits.get(task.signal);
    sequence += 1;
    const entry: DeferredPublication = {
      task,
      generation: source.generation,
      operationId: (task.signal && operations.get(task.signal)) ?? 'unobserved',
      edit: publication ? publication.edit : undefined,
      kind: publication ? publication.kind : undefined,
      heldBytes: estimateHeldBytes(task.value) + (publication?.charge?.() ?? 0),
      sequence,
      permitted: source.immediate,
      hold: task.signal && holds.get(task.signal),
      released: false,
      startedAt: undefined,
    };
    // Results of one action stay queued side by side: a repeated evaluation may reuse the first
    // one's native handle and dispose its own, so either may be the one that can still encode.
    deferred.push(entry);
    if (!source.immediate) {
      enforceBounds();
    }
  };

  /**
   * Run one permitted publication to its settlement, or until an admitted operation interrupts it.
   * @param entry - The queued publication.
   * @returns Whether it was interrupted and stays queued.
   */
  const runEntry = async (entry: DeferredPublication): Promise<'settled' | 'interrupted'> => {
    const controller = new AbortController();
    running = { entry, controller };
    entry.startedAt ??= Date.now();
    try {
      const outcome = await entry.task.run({ signal: controller.signal });
      if (outcome.status === 'stored') {
        // This task's own value: another evaluation of the action may have computed one that differs.
        residents.admit(entry.task.actionDigest, {
          value: entry.task.value,
          contentDigest: outcome.contentDigest,
          generation: entry.generation,
        });
      }
      settleDeferred(entry, outcome.status, outcome.status === 'skipped' ? outcome.reason : undefined);
      if (outcome.status === 'stored') {
        // oxlint-disable-next-line unicorn/no-useless-spread -- settleDeferred mutates the queue.
        for (const queued of [...deferred]) {
          if (queued.task.actionDigest === entry.task.actionDigest) {
            settleDeferred(queued, 'dropped', 'duplicate');
          }
        }
      }
      return 'settled';
    } catch (error) {
      if (!controller.signal.aborted) {
        settleDeferred(entry, 'skipped', error instanceof Error ? error.message : String(error));
        return 'settled';
      }
      if (controller.signal.reason !== 'interrupted') {
        settleDeferred(entry, 'dropped', 'aborted');
        return 'settled';
      }
      // Interrupted by an admitted operation: it stays first and runs again at the next idle.
      return 'interrupted';
    } finally {
      running = undefined;
    }
  };

  const runDeferred = async (options: { readonly ignoreIdle: boolean }): Promise<void> => {
    for (;;) {
      if (!options.ignoreIdle && !(input.isIdle?.() ?? true)) {
        return;
      }
      const entry = deferred.find((queued) => queued.permitted);
      // oxlint-disable-next-line no-await-in-loop -- deferred publications run one at a time, in order.
      if (!entry || (await runEntry(entry)) === 'interrupted') {
        return;
      }
    }
  };

  /**
   * Publish a delivered, still queued result of this action now, so a revisit before the worker
   * was idle hits instead of recomputing. Other queued work waits for idle as before.
   * @param digest - The action the operation is about to look up.
   */
  const publishBeforeLookup = async (digest: ActionDigest): Promise<void> => {
    await pumpPromise;
    const entry = deferred.find((queued) => queued.permitted && queued.task.actionDigest === digest);
    if (entry && running === undefined) {
      await runEntry(entry);
    }
  };

  /** Run eligible publications on a later macrotask, so the delivery that permitted them goes first. */
  const pump = (): void => {
    if (pumpTimer !== undefined || pumpPromise !== undefined || draining) {
      return;
    }
    pumpTimer = setTimeout(() => {
      pumpTimer = undefined;
      pumpPromise = (async () => {
        try {
          await runDeferred({ ignoreIdle: false });
        } catch {
          // Each task settles its own failure; only a throwing settlement observer can land here.
        } finally {
          pumpPromise = undefined;
          // An idle notification that arrived while this pump ran was skipped; honour it now.
          if (deferred.some((queued) => queued.permitted) && (input.isIdle?.() ?? true)) {
            pump();
          }
        }
      })();
    }, 0);
  };

  const permitDeferred = (): void => {
    // oxlint-disable-next-line unicorn/no-useless-spread -- settleDeferred mutates the queue.
    for (const entry of [...deferred]) {
      if (entry.permitted || entry.hold !== undefined) {
        continue;
      }
      if (!entry.released && entry.task.signal?.aborted) {
        // Superseded or cancelled before its result was delivered: it never publishes (D24).
        settleDeferred(entry, 'dropped', 'cancelled');
        continue;
      }
      entry.permitted = true;
    }
    pump();
  };

  const interruptPublication = (): void => {
    running?.controller.abort('interrupted');
  };

  const releaseHeld = (hold: string): void => {
    for (const entry of deferred) {
      if (entry.hold === hold) {
        entry.hold = undefined;
        entry.released = true;
      }
    }
  };

  let servicePromise: Promise<ComputeReuseService> | undefined;
  let adapted: AdaptedSession | undefined;
  const openService = async (): Promise<ComputeReuseService> => {
    servicePromise ??= (async () => {
      const session = await openSession();
      adapted = adaptSession({ session, publications, liveGeneration, readCacheBytes });
      return createComputeReuseService({
        contentStore: adapted.contentStore,
        actionStore: adapted.actionStore,
        schedulePublication,
        promote: async ({ actionDigest: action, retention, signal }) => {
          const generation = await liveGeneration();
          const outcome = await session.pin({
            digests: [action],
            retention,
            generation,
            signal,
          });
          return outcome.status === 'pinned' ? { status: 'promoted' } : { status: 'no-durable-storage' };
        },
      });
    })();
    const pending = servicePromise;
    try {
      return await pending;
    } catch (error) {
      if (servicePromise === pending) {
        servicePromise = undefined;
      }
      throw error;
    }
  };

  let currentGeneration = 1 as ComputeGeneration;
  let generationObserved = false;
  const observeGeneration = async (): Promise<void> => {
    try {
      const session = await openSession();
      currentGeneration = session.generation;
      generationObserved = true;
    } catch {
      // A degraded binding keeps the default generation.
    }
  };
  const bootstrap = observeGeneration();

  /**
   * The live data generation reported by this binding's control facet.
   */
  const liveGeneration = async (): Promise<ComputeGeneration> => {
    let generation: ComputeGeneration;
    if (resolved?.generation) {
      generation = await resolved.generation();
    } else {
      const inspection = await control.inspect({});
      generation = inspection.generation;
    }
    currentGeneration = generation;
    generationObserved = true;
    return generation;
  };

  const residentGenerations = new WeakMap<ResidentCacheBinding, ComputeGeneration>();
  const captureScopeGeneration = async (scope: ScopeState): Promise<void> => {
    if (!scope.generationCaptured) {
      scope.generation = await scope.generationPromise;
      scope.generationCaptured = true;
      const previous = residentGenerations.get(scope.resident);
      if (previous !== undefined && previous !== scope.generation) {
        scope.resident.clear({ generation: scope.generation });
      }
      residentGenerations.set(scope.resident, scope.generation);
    }
  };

  const scopes = new Set<ScopeState>();
  const inFlight = new Set<Promise<void>>();
  let pendingBytes = 0;
  let pendingEntries = 0;

  const releaseHold = (scope: ScopeState): void => {
    for (const entry of scope.pending.values()) {
      pendingBytes -= entry.estimatedBytes;
      pendingEntries -= 1;
    }
    scope.pending.clear();
  };

  const settleOnce = (scope: ScopeState, settlement: ComputeScopeSettlement): void => {
    if (scope.settled) {
      return;
    }
    scope.settled = true;
    releaseHold(scope);
    scopes.delete(scope);
    scope.settle?.(settlement);
    input.onScopeSettled?.({ operationId: scope.operationId, generation: scope.generation, settlement });
  };

  const publish = async (scope: ScopeState): Promise<void> => {
    try {
      const session = await openSession();
      await captureScopeGeneration(scope);
      if ((await liveGeneration()) !== scope.generation) {
        settleOnce(scope, emptySettlement('abandoned', 'stale-generation'));
        return;
      }
      const digests = [...scope.pending.keys()];
      if (digests.length === 0) {
        settleOnce(scope, emptySettlement('published'));
        return;
      }
      const controller = new AbortController();
      const exported = await scope.resident.exportEntries({ digests, signal: controller.signal });
      // Recheck the live generation after the asynchronous encode (D24, I7).
      if ((await liveGeneration()) !== scope.generation) {
        settleOnce(scope, emptySettlement('abandoned', 'stale-generation'));
        return;
      }
      const entries: ComputeStoreEntry[] = await Promise.all(
        exported.entries.map(async (entry) => ({
          action: entry.action,
          actionDigest: await digestAction({ action: entry.action }),
          contentDigest: await digestContent({ bytes: entry.bytes }),
          mediaType: entry.mediaType,
          bytes: entry.bytes,
          determinism: entry.determinism,
        })),
      );
      const result = await session.put({
        entries,
        discovery: scope.discovery,
        generation: scope.generation,
        durability: 'disposable',
      });
      if (result.status !== 'committed') {
        settleOnce(scope, {
          ...emptySettlement(result.status === 'stale-generation' ? 'abandoned' : 'failed', result.status),
          omitted: digests,
        });
        return;
      }
      settleOnce(scope, {
        status: 'published',
        published: result.published,
        omitted: exported.omitted,
        conflicts: result.conflicts,
      });
    } catch (error) {
      settleOnce(scope, {
        ...emptySettlement('failed', error instanceof Error ? error.message : String(error)),
      });
    }
  };

  const activate = (scope: ScopeState): void => {
    if (scope.outcome === 'open' || scope.settled || scope.running) {
      return;
    }
    if (scope.outcome !== 'delivered') {
      // A cancelled or failed operation never publishes (D24).
      settleOnce(scope, emptySettlement('abandoned', scope.outcome));
      return;
    }
    if (scope.hold !== undefined) {
      // A transient frame never publishes (R4).
      settleOnce(scope, emptySettlement('abandoned', 'transient'));
      return;
    }
    scope.running = true;
    const run = async (): Promise<void> => {
      try {
        await publish(scope);
      } finally {
        inFlight.delete(running);
      }
    };
    const running = run();
    inFlight.add(running);
  };

  const permitPublication = (): void => {
    // oxlint-disable-next-line unicorn/no-useless-spread -- activate settles scopes, mutating the set.
    for (const scope of [...scopes]) {
      activate(scope);
    }
    permitDeferred();
  };

  const openScope = (
    open: OpenComputeScopeInput,
    context: {
      readonly signal: AbortSignal;
      readonly operationId: string;
      readonly generationPromise: Promise<ComputeGeneration>;
      readonly hold: string | undefined;
    },
  ): ComputeReuseScope => {
    const { signal, operationId, generationPromise, hold } = context;
    const generation = currentGeneration;
    const scope: ScopeState = {
      operationId,
      generation,
      generationPromise,
      generationCaptured: false,
      discovery: {
        namespace: open.namespace,
        producer: open.producer,
        environment: open.environment,
        ...(open.discovery === undefined ? {} : { hint: open.discovery }),
      },
      resident: open.resident,
      pending: new Map(),
      hold,
      outcome: 'open',
      receipt: undefined,
      settle: undefined,
      settled: false,
      running: false,
    };
    scopes.add(scope);
    const floor = open.admissionFloor ?? defaultAdmissionFloor;

    const warm = async (request: ComputeWarmInput): Promise<ComputeWarmResult> => {
      try {
        const session = await openSession();
        await captureScopeGeneration(scope);
        const result = await session.get({
          digests: request.digests,
          discovery: scope.discovery,
          resident: request.digests.filter((digest) => scope.resident.contains({ digest })),
          maxEntries: request.maxEntries ?? defaultWarmEntries,
          maxBytes: request.maxBytes ?? defaultWarmBytes,
          generation: scope.generation,
          ...(request.signal ? { signal: request.signal } : { signal }),
        });
        // Recheck after the fetch and again after the import (hook contract step 2).
        if (result.status === 'stale-generation' || (await liveGeneration()) !== scope.generation) {
          return { status: 'stale-generation' };
        }
        const imported = await scope.resident.importEntries({
          entries: result.entries,
          signal: request.signal ?? signal,
        });
        const generation = await liveGeneration();
        if (generation !== scope.generation) {
          scope.resident.clear({ generation });
          return { status: 'stale-generation' };
        }
        let importedBytes = 0;
        for (const entry of result.entries) {
          importedBytes += entry.bytes.byteLength;
        }
        return {
          status: 'imported',
          imported: imported.imported,
          omitted: [...imported.omitted, ...result.omitted.map(({ digest }) => digest)],
          bytes: importedBytes,
        };
      } catch (error) {
        return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
      }
    };

    const announce = (request: { readonly entries: readonly ComputeAnnouncement[] }): ComputeAnnounceResult => {
      const admitted: ActionDigest[] = [];
      const rejected: Array<{ digest: ActionDigest; reason: 'below-floor' | 'duplicate' | 'pending-budget' }> = [];
      const now = Date.now();
      for (const entry of request.entries) {
        if (entry.kind !== 'action') {
          continue;
        }
        if (entry.computeDuration < floor) {
          rejected.push({ digest: entry.digest, reason: 'below-floor' });
          continue;
        }
        if (scope.pending.has(entry.digest)) {
          // Deduplicate before charging the budget (hook contract step 3).
          rejected.push({ digest: entry.digest, reason: 'duplicate' });
          continue;
        }
        if (pendingBytes + entry.estimatedBytes > maxPendingBytes || pendingEntries + 1 > maxPendingEntries) {
          // A full queue drops disposable work; it never backpressures the render.
          rejected.push({ digest: entry.digest, reason: 'pending-budget' });
          continue;
        }
        scope.pending.set(entry.digest, {
          digest: entry.digest,
          estimatedBytes: entry.estimatedBytes,
          announcedAt: now,
        });
        pendingBytes += entry.estimatedBytes;
        pendingEntries += 1;
        admitted.push(entry.digest);
      }
      return { admitted, rejected };
    };

    return {
      get generation() {
        return scope.generation;
      },
      warm,
      announce,
      close: ({ outcome }) => {
        if (scope.receipt) {
          // Closing twice returns the same receipt and never enqueues twice (U9).
          return scope.receipt;
        }
        scope.outcome = outcome;
        const receipt: ComputeScopeReceipt = {
          settled: new Promise<ComputeScopeSettlement>((resolve) => {
            scope.settle = resolve;
          }),
        };
        scope.receipt = receipt;
        return receipt;
      },
    };
  };

  const expireStaleHolds = (): void => {
    const now = Date.now();
    // oxlint-disable-next-line unicorn/no-useless-spread -- settleOnce deletes from the set.
    for (const scope of [...scopes]) {
      let oldest = now;
      for (const entry of scope.pending.values()) {
        oldest = Math.min(oldest, entry.announcedAt);
      }
      if (now - oldest > maxPendingAge) {
        settleOnce(scope, emptySettlement('abandoned', 'pending-age'));
      }
    }
  };

  const drain = async (options?: { readonly deadline?: number }): Promise<void> => {
    await bootstrap;
    expireStaleHolds();
    permitPublication();
    const deadline = options?.deadline ?? defaultDrainBudget;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout');
      }, deadline);
    });
    try {
      const settleAll = async (): Promise<'done'> => {
        await Promise.allSettled(inFlight);
        // Teardown does not wait for idle: run what was delivered, after any pump in progress.
        draining = true;
        if (pumpTimer !== undefined) {
          clearTimeout(pumpTimer);
          pumpTimer = undefined;
        }
        await pumpPromise;
        await runDeferred({ ignoreIdle: true });
        return 'done';
      };
      const outcome = await Promise.race([settleAll(), expired]);
      if (outcome === 'timeout') {
        // oxlint-disable-next-line unicorn/no-useless-spread -- settleOnce deletes from the set.
        for (const scope of [...scopes]) {
          settleOnce(scope, emptySettlement('abandoned', 'drain-deadline'));
        }
        running?.controller.abort('drain-deadline');
      }
      // oxlint-disable-next-line unicorn/no-useless-spread -- settleDeferred mutates the queue.
      for (const entry of [...deferred]) {
        if (entry !== running?.entry) {
          settleDeferred(entry, 'dropped', outcome === 'timeout' ? 'drain-deadline' : 'undelivered');
        }
      }
    } finally {
      draining = false;
      // Cancel the timer rather than leaving dispose awaiting the same tail.
      if (timer) {
        clearTimeout(timer);
      }
    }
  };

  const captureGeneration = async (): Promise<ComputeGeneration> => {
    if (generationObserved) {
      return liveGeneration();
    }
    const session = await openSession();
    currentGeneration = session.generation;
    generationObserved = true;
    return session.generation;
  };

  return {
    capability: (signal, observedOperationId, options) => {
      const operationId = observedOperationId ?? 'unobserved';
      const hold = options?.hold;
      const publication = options?.publication;
      const immediate = options?.immediate === true && hold === undefined;
      return {
        status: 'on',
        mode,
        evaluate: async (evaluation) => {
          const generation = await liveGeneration();
          const service = await openService();
          const digest = await digestAction({ action: evaluation.action });
          const existing = publications.get(digest);
          if (existing) {
            existing.callers += 1;
            existing.immediate ||= immediate;
          } else {
            publications.set(digest, {
              action: evaluation.action,
              determinism: evaluation.codec.determinism ?? 'byte-exact',
              generation,
              callers: 1,
              immediate,
            });
          }
          try {
            // A required evaluation still needs the store's own pin and barrier.
            const residentOf = () =>
              evaluation.policy === 'best-effort' ? residents.get(digest, generation) : undefined;
            let resident = residentOf();
            if (!resident) {
              await publishBeforeLookup(digest);
              // Publishing first may be what admitted it.
              resident = residentOf();
            }
            const evaluationSignal = evaluation.signal ?? signal;
            if (resident) {
              evaluationSignal.throwIfAborted();
              // The action names its codec, so the held value is of this evaluation's own type.
              const value = resident.value as Awaited<ReturnType<typeof evaluation.compute>>;
              return { source: 'cache', ...resident, value, actionDigest: digest };
            }
            operations.set(evaluationSignal, operationId);
            if (hold === undefined) {
              holds.delete(evaluationSignal);
            } else {
              holds.set(evaluationSignal, hold);
            }
            if (publication === undefined) {
              edits.delete(evaluationSignal);
            } else {
              edits.set(evaluationSignal, publication);
            }
            const result = await service.evaluate({
              ...evaluation,
              compute: async (computeInput) => {
                const value = await evaluation.compute(computeInput);
                /* A nested evaluation on the same signal (an export's exact build runs inside the export's
                 * compute) rebound the signal's entries; rebind them to this facet before it is queued. */
                operations.set(evaluationSignal, operationId);
                if (hold === undefined) {
                  holds.delete(evaluationSignal);
                } else {
                  holds.set(evaluationSignal, hold);
                }
                if (publication === undefined) {
                  edits.delete(evaluationSignal);
                } else {
                  edits.set(evaluationSignal, publication);
                }
                return value;
              },
              codec: {
                ...evaluation.codec,
                decode: async (input) => {
                  if ((await liveGeneration()) !== generation) {
                    throw new CacheCorruptionError('Compute generation changed before cached decoding.');
                  }
                  const value = await evaluation.codec.decode(input);
                  if ((await liveGeneration()) !== generation) {
                    throw new CacheCorruptionError('Compute generation changed during cached decoding.');
                  }
                  return value;
                },
              },
              signal: evaluationSignal,
            });
            if (result.source === 'cache') {
              residents.admit(digest, { ...result, generation });
            } else if (immediate) {
              // The task was permitted when it was queued, so this stores it now.
              await publishBeforeLookup(digest);
            }
            return result;
          } finally {
            releasePublication(digest);
          }
        },
        openScope: (open) => {
          const generationPromise = captureGeneration();
          /* A scope may not warm immediately; keep the original rejection for its later consumer. */
          void Promise.allSettled([generationPromise]);
          return openScope(open, { signal, operationId, generationPromise, hold });
        },
      };
    },
    permitPublication,
    interruptPublication,
    releaseHeld,
    notifyIdle: pump,
    drain,
    dispose: async () => {
      await drain({ deadline: defaultDrainBudget });
      // oxlint-disable-next-line unicorn/no-useless-spread -- settleOnce deletes from the set.
      for (const scope of [...scopes]) {
        settleOnce(scope, emptySettlement('abandoned', 'disposed'));
      }
      residents.clear();
      if (sessionPromise) {
        const session = await sessionPromise;
        await session.close();
      }
    },
    control,
    readCacheBytes: async () => (adapted ? adapted.heldBytes() : 0),
  };
};

/**
 * Mint an authorized retention owner for one required workload.
 * @internal
 * @param input - The owning job or checkpoint's diagnostic name.
 * @returns An opaque retention owner.
 */
export const _mintComputeRetention = (input: { readonly name: string }): CacheRetention =>
  ({ name: input.name }) as unknown as CacheRetention;
