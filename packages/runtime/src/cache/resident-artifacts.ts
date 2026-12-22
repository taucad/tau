/**
 * Artifacts a worker can hand out again without reading its compute store.
 *
 * A store hit copies its bytes out of the engine, verifies their SHA-256 and copies them again
 * into the decoded value. For an artifact of tens of megabytes that costs more than a small
 * render. A kernel that names its artifact's content with a `digest` also promises that nobody
 * writes to those bytes again, so the worker may keep the decoded value and return it by reference.
 *
 * Integrity does not rest on the kernel's digest. An entry is found by the action that computed it,
 * never by its digest, so a wrong digest cannot select another artifact. An entry is admitted only
 * after the store acknowledged its publication, or after a store read passed the store's own
 * SHA-256 verification.
 */
import type { ActionDigest, ContentDigest } from '@taucad/cache-core';
import type { ComputeGeneration } from '#types/runtime-compute.types.js';

/**
 * Bytes of artifact content one worker keeps: two of the largest boards measured, so an undo finds
 * the previous one, or a small share on a memory-constrained device, which reads the rest from its store.
 */
export const residentArtifactBytes = (memoryConstrained: boolean): number =>
  (memoryConstrained ? 16 : 96) * 1024 * 1024;

/** A successful render result whose artifact carries a digest, as middleware returns it. */
type DigestedRender = {
  readonly success: true;
  readonly issues?: readonly unknown[];
  readonly data: {
    readonly digest: string;
    readonly content: Uint8Array<ArrayBuffer>;
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Whether a value may be returned by reference: a render whose kernel named its content. */
const isResidentArtifact = (value: unknown): value is DigestedRender =>
  isRecord(value) &&
  value['success'] === true &&
  isRecord(value['data']) &&
  typeof value['data']['digest'] === 'string' &&
  value['data']['content'] instanceof Uint8Array;

/**
 * Give a caller its own result around the shared bytes: everything but the bytes is cloned.
 * @param value - The held render.
 * @returns A render that shares only `data.content` with the held one.
 */
const detachRender = (value: DigestedRender): DigestedRender => {
  const { data, ...result } = value;
  const { content, ...artifact } = data;
  return {
    ...structuredClone(result),
    data: { ...structuredClone(artifact), content },
  };
};

type ResidentEntry = {
  readonly value: DigestedRender;
  readonly contentDigest: ContentDigest;
  readonly generation: ComputeGeneration;
};

/** One worker's resident artifacts. */
export type ResidentArtifacts = {
  readonly get: (
    digest: ActionDigest,
    generation: ComputeGeneration,
  ) => { readonly value: unknown; readonly contentDigest: ContentDigest } | undefined;
  /** Offer an action's value, to be admitted once the store holds it. One without a digest is ignored. */
  readonly propose: (
    digest: ActionDigest,
    offer: { readonly value: unknown; readonly generation: ComputeGeneration },
  ) => void;
  /** The store holds the proposed value, verified, under this content digest. */
  readonly admit: (digest: ActionDigest, contentDigest: ContentDigest) => void;
  /** Forget a proposal: nothing can publish the action any more. An admitted artifact stays. */
  readonly withdraw: (digest: ActionDigest) => void;
  readonly clear: () => void;
};

/**
 * Create the byte-bounded, least-recently-used holder of a worker's resident artifacts.
 * @param maxBytes - Bytes of artifact content held; a larger artifact is not kept.
 * @returns The holder.
 */
export const createResidentArtifacts = (maxBytes: number): ResidentArtifacts => {
  /** In order of use, the oldest first. */
  const entries = new Map<ActionDigest, ResidentEntry>();
  const proposals = new Map<ActionDigest, Omit<ResidentEntry, 'contentDigest'>>();
  let held = 0;
  const remove = (digest: ActionDigest): void => {
    const entry = entries.get(digest);
    if (entry) {
      entries.delete(digest);
      held -= entry.value.data.content.byteLength;
    }
  };
  return {
    get(digest, generation) {
      const entry = entries.get(digest);
      if (!entry) {
        return undefined;
      }
      if (entry.generation !== generation) {
        // The store was cleared since: its artifacts are gone here too.
        remove(digest);
        return undefined;
      }
      entries.delete(digest);
      entries.set(digest, entry);
      return {
        value: detachRender(entry.value),
        contentDigest: entry.contentDigest,
      };
    },
    propose(digest, { value, generation }) {
      if (isResidentArtifact(value) && value.data.content.byteLength <= maxBytes) {
        proposals.set(digest, { value: detachRender(value), generation });
      }
    },
    admit(digest, contentDigest) {
      const proposal = proposals.get(digest);
      if (!proposal) {
        return;
      }
      proposals.delete(digest);
      remove(digest);
      entries.set(digest, { ...proposal, contentDigest });
      held += proposal.value.data.content.byteLength;
      for (const [oldest] of entries) {
        if (held <= maxBytes) {
          break;
        }
        remove(oldest);
      }
    },
    withdraw(digest) {
      proposals.delete(digest);
    },
    clear() {
      proposals.clear();
      entries.clear();
      held = 0;
    },
  };
};
