/**
 * Resolve a file part's URL to something an `<img>` or download link can use
 * (blueprint §Flows: Render).
 *
 * Three addresses are read. An `attachments/<hash>.<ext>` reference is read from
 * the directory that owns it; a project path (`exports/plate.png`, a file a
 * `send_files` call delivered) is read from the project that owns that
 * directory, within the attachment cap of its kind (chat file delivery
 * blueprint, "Carousel integration"). Either is served as an object URL. One
 * object URL exists per source capability and absolute path, however many
 * consumers show it, and it is revoked when the last of them unmounts. A
 * `data:` URL (legacy rows, D14) passes through unchanged.
 *
 * `absent` is settled for the life of the consumer: bytes that arrive later (a
 * sync still landing) show once the part remounts. D19 asks only for the
 * placeholder.
 */

import { useContext, useEffect, useMemo, useState } from 'react';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import { createAttachmentStore } from '#db/attachment-store.js';
import {
  attachmentCapBytes,
  attachmentFileName,
  attachmentReferenceOf,
  attachmentUrlPrefix,
  isAttachmentUrl,
  isSupportedAttachmentMediaType,
} from '#utils/attachment.utils.js';

/** What a consumer renders for one file part. */
export type AttachmentSource =
  | { readonly status: 'loading' }
  /** The bytes are not on this device (yet); render the placeholder. */
  | { readonly status: 'absent' }
  /** `byteLength` is known when the bytes were read here, not for a passthrough URL. */
  | { readonly status: 'ready'; readonly src: string; readonly byteLength?: number };

const loading: AttachmentSource = { status: 'loading' };
const absent: AttachmentSource = { status: 'absent' };

/** The label a consumer shows for an `absent` source. */
export const attachmentAbsentLabel = 'Not available on this device yet';

type CacheEntry = {
  consumers: number;
  source: Promise<AttachmentSource>;
  /** Set once the object URL exists, so the last release can revoke it. */
  url?: string;
};

type AttachmentReader = Parameters<typeof createAttachmentStore>[0];

const caches = new WeakMap<AttachmentReader, Map<string, CacheEntry>>();

const cacheFor = (client: AttachmentReader): Map<string, CacheEntry> => {
  let cache = caches.get(client);
  if (!cache) {
    cache = new Map();
    caches.set(client, cache);
  }
  return cache;
};

type AttachmentRequest = {
  readonly client: AttachmentReader;
  /** The absolute path the bytes are read from: the cache's key. */
  readonly path: string;
  readonly url: string;
  readonly mediaType: string;
  /** A project path, read as it is, rather than an attachment reference read through its store. */
  readonly isProjectPath: boolean;
};

const pathOf = (directory: string, url: string): string => `${directory}/${url.slice(attachmentUrlPrefix.length)}`;

/** A URL that names its scheme (`data:`, `blob:`, `https:`): never a project path. */
const schemePattern = /^[a-z][\d+.a-z-]*:/iu;

/**
 * Whether a part's URL is a project path: relative to the project root, with no scheme, no leading `/` and no `.` or
 * `..` segment, and not an attachment reference.
 *
 * @param url - A file part's URL.
 * @returns True for a project path such as `exports/plate.png`.
 */
export const isProjectPathUrl = (url: string): boolean =>
  url !== '' &&
  !isAttachmentUrl(url) &&
  !schemePattern.test(url) &&
  !url.startsWith('/') &&
  url.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');

/**
 * The project root that owns an attachment directory: `/projects/<id>` for a chat's or a record's directory under it.
 *
 * @param directory - An absolute attachment directory.
 * @returns The root, or undefined for a directory outside a project.
 */
export const projectRootOf = (directory: string): string | undefined =>
  /^(?<root>\/projects\/[^/]+)\//u.exec(directory)?.groups?.['root'];

/** A project file's bytes, or undefined when it is not there or is past the cap of its kind. */
const readProjectFile = async (request: AttachmentRequest): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const cap = attachmentCapBytes(request.mediaType.startsWith('image/') ? 'image' : 'document');
  try {
    const bytes = await request.client.readFile(request.path);
    return bytes.byteLength > cap ? undefined : bytes;
  } catch {
    // Gone, not yet on this device, or not readable here: each shows the same placeholder.
    return undefined;
  }
};

const load = async (entry: CacheEntry, request: AttachmentRequest): Promise<AttachmentSource> => {
  const bytes = request.isProjectPath
    ? await readProjectFile(request)
    : await createAttachmentStore(request.client, request.path.slice(0, request.path.lastIndexOf('/'))).read(
        request.url,
      );
  if (bytes === undefined) {
    return absent;
  }
  const objectUrl = URL.createObjectURL(new Blob([bytes], { type: request.mediaType }));
  if (entry.consumers === 0) {
    // Every consumer left while the bytes were loading.
    URL.revokeObjectURL(objectUrl);
  } else {
    entry.url = objectUrl;
  }
  return { status: 'ready', src: objectUrl, byteLength: bytes.byteLength };
};

const acquire = (request: AttachmentRequest): CacheEntry => {
  const { path } = request;
  const cache = cacheFor(request.client);
  const existing = cache.get(path);
  if (existing) {
    existing.consumers += 1;
    return existing;
  }
  const entry: CacheEntry = { consumers: 1, source: Promise.resolve(loading) };
  entry.source = load(entry, request);
  cache.set(path, entry);
  return entry;
};

const release = (client: AttachmentReader, path: string, entry: CacheEntry): void => {
  entry.consumers -= 1;
  if (entry.consumers > 0) {
    return;
  }
  const cache = cacheFor(client);
  if (cache.get(path) === entry) {
    cache.delete(path);
  }
  if (entry.url !== undefined) {
    URL.revokeObjectURL(entry.url);
  }
};

/**
 * The name a download of this part is saved under: its own `filename`, else
 * the attachment's stored name, else `undefined` for the caller's fallback.
 */
export const attachmentDownloadName = (part: {
  readonly url: string;
  readonly mediaType: string;
  readonly filename?: string;
}): string | undefined => {
  if (part.filename !== undefined) {
    return part.filename;
  }
  const reference = attachmentReferenceOf(part);
  return reference && isSupportedAttachmentMediaType(reference.mediaType) ? attachmentFileName(reference) : undefined;
};

/**
 * Where a part's `attachments/` reference may live, most likely first. An open
 * edit names its composer's directory and then its chat's, because a sent
 * attachment it re-references stays only in the chat's.
 */
export type AttachmentDirectories = string | readonly string[] | undefined;

/**
 * The renderable source of one file part.
 *
 * @param directories - The absolute directories that may own the part's `attachments/` reference, in order; the
 *   first that holds the bytes wins.
 * @param part - The file part's URL and media type.
 * @returns `ready` with a URL to render, `loading`, or `absent` when no directory on this device holds the bytes.
 */
export function useAttachmentSource(
  directories: AttachmentDirectories,
  part: { readonly url: string; readonly mediaType: string },
): AttachmentSource {
  // Optional: a surface without a filesystem still renders `data:` parts, and shows references as absent.
  const client = useContext(FileManagerContext)?.recordFiles;
  const [resolved, setResolved] = useState<
    { client: AttachmentReader; key: string; source: AttachmentSource } | undefined
  >(undefined);
  const isReference = attachmentReferenceOf(part) !== undefined;
  const isProjectPath = !isReference && isProjectPathUrl(part.url);
  const listed = typeof directories === 'string' ? [directories] : (directories ?? []);
  const projectRoot = isProjectPath
    ? listed.map((directory) => projectRootOf(directory)).find((root) => root !== undefined)
    : undefined;
  const paths = isReference
    ? listed.map((directory) => pathOf(directory, part.url))
    : projectRoot === undefined
      ? []
      : [`${projectRoot}/${part.url}`];
  // A string, so a caller's fresh array of the same directories does not re-read.
  const key = paths.length > 0 && client !== undefined ? paths.join('\n') : undefined;
  const passthrough = useMemo<AttachmentSource>(() => ({ status: 'ready', src: part.url }), [part.url]);

  useEffect(() => {
    if (key === undefined || client === undefined) {
      return undefined;
    }
    const held: Array<{ path: string; entry: CacheEntry }> = [];
    let active = true;
    const settle = async (): Promise<void> => {
      for (const path of key.split('\n')) {
        const entry = acquire({ client, path, url: part.url, mediaType: part.mediaType, isProjectPath });
        held.push({ path, entry });
        // oxlint-disable-next-line no-await-in-loop -- directories are tried in order; a later one is read only when an earlier one lacks the bytes
        const source = await entry.source;
        if (!active) {
          return;
        }
        if (source.status !== 'absent') {
          setResolved({ client, key, source });
          return;
        }
      }
      setResolved({ client, key, source: absent });
    };
    // async-iife: bootstrap — the shared entries own the reads; a consumer that unmounted ignores their results
    void settle();
    return () => {
      active = false;
      for (const { path, entry } of held) {
        release(client, path, entry);
      }
    };
  }, [client, isProjectPath, key, part.mediaType, part.url]);

  if (!isReference && !isProjectPath) {
    // `data:` and other legacy URLs render as they are.
    return passthrough;
  }
  if (key === undefined) {
    // Nowhere to read the bytes from on this surface.
    return absent;
  }
  return resolved !== undefined && resolved.client === client && resolved.key === key ? resolved.source : loading;
}
