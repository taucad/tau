import { z } from 'zod';

/** What an artifact's link shows, as `GET /v1/artifacts/:projectId/:artifactId` answers. */
const sharedArtifactSchema = z.object({
  title: z.string(),
  number: z.number(),
  publishedAt: z.string(),
  files: z.array(z.object({ path: z.string(), bytes: z.number() })),
});

export type SharedArtifact = z.infer<typeof sharedArtifactSchema>;
export type SharedFile = SharedArtifact['files'][number];

/** There is no such artifact, or its link was taken back. The API does not say which. */
export class ArtifactGoneError extends Error {
  public override readonly name = 'ArtifactGoneError';
}

/** Where one artifact is asked for. */
export type ArtifactAddress = {
  readonly apiUrl: string;
  /** The project and the artifact, as the page's own address has them: `<project>/<artifact>`. */
  readonly place: string;
  readonly key: string;
};

/** A longer text is offered as a file instead of being laid out. */
const longestReport = 1024 * 1024;

const pictureTypes: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
]);

const baseOf = ({ apiUrl, place }: ArtifactAddress): string => new URL(`/v1/artifacts/${place}`, apiUrl).href;

/**
 * The key a link carries behind its `#`.
 *
 * @param hash - The page's fragment.
 * @returns The key, or nothing when the link was cut short.
 */
export const keyOfHash = (hash: string): string | undefined => /^#(?<key>[0-9a-f]{32})$/u.exec(hash)?.groups?.['key'];

/**
 * @param address - The artifact.
 * @param path - One of its files.
 * @returns Where the browser gets the file.
 */
export const sharedFileUrl = (address: ArtifactAddress, path: string): string =>
  `${baseOf(address)}/files?${new URLSearchParams({ key: address.key, path }).toString()}`;

/**
 * @param path - A file.
 * @returns Its media type when it is a picture a page can show.
 */
export const pictureTypeOf = (path: string): string | undefined =>
  pictureTypes.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase());

/**
 * The text the page opens with: `report.md`, or else the first Markdown file at the top.
 *
 * @param files - The artifact's files.
 * @returns The file, if there is one.
 */
export const reportOf = (files: readonly SharedFile[]): SharedFile | undefined => {
  const texts = files.filter(({ path, bytes }) => /^[^/]+\.md$/iu.test(path) && bytes <= longestReport);
  return texts.find(({ path }) => path.toLowerCase() === 'report.md') ?? texts[0];
};

/**
 * The file of the artifact that an address in its report means.
 *
 * @param files - The artifact's files.
 * @param reference - An address as the report has it, such as `views/front.png`.
 * @returns The file's path, or nothing when the address leads elsewhere.
 */
export const fileOfReference = (files: readonly SharedFile[], reference: string): string | undefined => {
  const top = 'http://artifact.invalid/';
  try {
    const url = new URL(reference, top);
    const path = decodeURIComponent(url.pathname.slice(1));
    return url.origin === new URL(top).origin && files.some((file) => file.path === path) ? path : undefined;
  } catch {
    return undefined;
  }
};

/**
 * What a report says under each of its pictures. One pass over the text, however it is written.
 *
 * @param files - The artifact's files.
 * @param report - The report's text.
 * @returns The words by the picture's path; a picture that the report does not show is not there.
 */
export const captionsOf = (files: readonly SharedFile[], report: string | undefined): ReadonlyMap<string, string> => {
  const captions = new Map<string, string>();
  for (const { groups } of (report ?? '').matchAll(/!\[(?<words>[^[\]]*)\]\(<?(?<reference>[^)\s>]+)/gu)) {
    const path = fileOfReference(files, groups?.['reference'] ?? '');
    if (path !== undefined && !captions.has(path)) {
      const words = groups?.['words'] ?? '';
      captions.set(path, words === '' ? path.slice(path.lastIndexOf('/') + 1) : words);
    }
  }
  return captions;
};

/** As much of a page's tree as {@link linkArtifactFiles} reads. */
type PageNode = {
  readonly tagName?: string;
  readonly properties?: Record<string, unknown>;
  readonly children?: readonly PageNode[];
};

/**
 * A rehype plugin that points a report's pictures and links at the artifact's own files. The rest is left as it is.
 *
 * @param options - The artifact and its files.
 * @returns What changes the tree.
 */
export const linkArtifactFiles = (options: {
  readonly address: ArtifactAddress;
  readonly files: readonly SharedFile[];
}): ((tree: PageNode) => void) => {
  const walk = (node: PageNode): void => {
    const attribute = node.tagName === 'img' ? 'src' : node.tagName === 'a' ? 'href' : undefined;
    const reference = attribute === undefined ? undefined : node.properties?.[attribute];
    if (attribute !== undefined && typeof reference === 'string' && !reference.startsWith('#')) {
      const path = fileOfReference(options.files, reference);
      if (path !== undefined && node.properties !== undefined) {
        node.properties[attribute] = sharedFileUrl(options.address, path);
      }
    }
    for (const child of node.children ?? []) {
      walk(child);
    }
  };
  return walk;
};

/**
 * A report begins with its title, which the page has above it already.
 *
 * @param report - The report's text.
 * @param title - What the page says above it.
 * @returns The text without a first line that only says the title again.
 */
export const withoutTitle = (report: string, title: string): string => {
  const [first = '', ...rest] = report.trimStart().split('\n');
  return first.trim() === `# ${title.trim()}` ? rest.join('\n') : report;
};

const ask = async (url: string, signal: AbortSignal): Promise<Response> => {
  /* Without cookies: what a link shows does not depend on who is signed in. */
  const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (response.status === 404 || response.status === 400) {
    throw new ArtifactGoneError('This link shows nothing.');
  }
  if (!response.ok) {
    throw new Error(`The artifact could not be loaded (${String(response.status)}).`);
  }
  return response;
};

/**
 * @param address - The artifact.
 * @param signal - Ends the request.
 * @returns What its link shows, with the report's text.
 */
export const openSharedArtifact = async (
  address: ArtifactAddress,
  signal: AbortSignal,
): Promise<SharedArtifact & { readonly report: string | undefined }> => {
  const response = await ask(`${baseOf(address)}?key=${address.key}`, signal);
  const artifact = sharedArtifactSchema.parse(await response.json());
  const file = reportOf(artifact.files);
  const written = file === undefined ? undefined : await ask(sharedFileUrl(address, file.path), signal);
  const report = await written?.text();
  return { ...artifact, report: report === undefined ? undefined : withoutTitle(report, artifact.title) };
};
