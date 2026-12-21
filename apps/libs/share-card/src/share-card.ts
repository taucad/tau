/**
 * What a shared Tau link shows in a chat app: the card's constants, its URLs and the tags that name it. Pure, so the
 * UI's server bundle can hold it; the renderer is `@taucad/share-card/render`.
 */

/** The card every share link shows. Bump `version` when a number of the renderer's layout changes: it is in every URL. */
export const shareCard = {
  version: '1',
  width: 1200,
  height: 630,
  mimeType: 'image/jpeg',
  maxBytes: 300_000,
} as const;

/** The wordmark-only card, for every link that has no picture it may show. */
export const genericCardPath = '/share-cards/tau.jpg';

/** The Community page's card. */
export const communityCardPath = '/share-cards/community.jpg';

const fileSlugMaxLength = 60;
const fallbackFileSlug = 'tau-project';
const titleMaxLength = 120;
const descriptionMaxLength = 160;

/** FNV-1a, 32 bits, over the UTF-8 bytes. A cache key, not a security boundary. */
const hashText = (text: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (const byte of new TextEncoder().encode(text)) {
    // oxlint-disable-next-line eslint/no-bitwise -- FNV-1a is defined on 32-bit words.
    hash = Math.imul(hash ^ byte, 0x01_00_01_93);
  }
  // oxlint-disable-next-line eslint/no-bitwise -- reads the signed word as unsigned.
  return (hash >>> 0).toString(16).padStart(8, '0');
};

/**
 * The `v` of a card URL: it changes when the layout or the picture does, which is what makes a chat app fetch again.
 *
 * @param seed - What identifies the picture, such as its content-hashed URL or storage key.
 * @returns The layout version, followed by the seed's hash when one is given.
 */
export const cardVersion = (seed?: string): string =>
  seed === undefined ? shareCard.version : `${shareCard.version}-${hashText(seed)}`;

/**
 * A readable ASCII file name, without its extension, for a project name.
 *
 * @param name - The project's name, in any script.
 * @returns The slug, or `tau-project` when the name leaves nothing readable.
 */
export const cardFileSlug = (name: string): string => {
  const slug = name
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll(/[^\da-z]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')
    .slice(0, fileSlugMaxLength)
    .replace(/-$/u, '');
  return slug.length < 2 ? fallbackFileSlug : slug;
};

/**
 * The card the UI build writes for a builtin project.
 *
 * @param locator - `<group>.<name>`, such as `replicad.turbofan` or `warehouse.helical-gear`.
 * @returns The root-relative path, or `undefined` when the locator is not one a file is written for.
 */
export const builtinCardPath = (locator: string): string | undefined => {
  const match = /^([\da-z-]+)\.([\da-z-]+)$/u.exec(locator);
  return match ? `/share-cards/${match[1]}/${match[2]}.jpg` : undefined;
};

/**
 * Whitespace collapsed, and cut at a word when longer than `max` code points.
 *
 * @param value - The text.
 * @param max - The most code points to return, the ellipsis included.
 * @returns The text, ending in `…` when it was cut.
 */
export const clampText = (value: string, max: number): string => {
  const text = value.replaceAll(/\s+/gu, ' ').trim();
  const points = [...text];
  if (points.length <= max) {
    return text;
  }
  const lastSpace = points.lastIndexOf(' ', max - 1);
  const cut = points.slice(0, lastSpace > 0 ? lastSpace : max - 1).join('');
  return `${cut.replace(/[\s\p{P}]+$/u, '')}…`;
};

/** One entry of a React Router `meta` result. */
export type SocialMetaTag =
  | { title: string }
  | { name: string; content: string }
  | { property: string; content: string }
  | { tagName: 'link'; rel: string; href: string };

/** What {@link socialMeta} writes tags for. Every URL is absolute. */
export type SocialMetaInput = Readonly<{
  /** The browser tab's title. */
  documentTitle: string;
  /** The title a chat app prints, without the site's name. */
  title: string;
  description: string;
  /** The link's own address; left out when the server cannot know all of it. */
  url?: string;
  image?: Readonly<{ url: string; alt: string }>;
  /** `false` also asks for no referrer, because the link itself is the key to what it opens. */
  isIndexable: boolean;
}>;

const canonicalLink = (href: string): SocialMetaTag => ({ tagName: 'link', rel: 'canonical', href });

/**
 * The tags that make a chat app draw a link as a card.
 *
 * @param input - What the page is and which card shows it.
 * @returns The page's `meta` entries.
 */
export const socialMeta = (input: SocialMetaInput): SocialMetaTag[] => {
  const { documentTitle, url, image, isIndexable } = input;
  const title = clampText(input.title, titleMaxLength);
  const description = clampText(input.description, descriptionMaxLength);
  return [
    { title: documentTitle },
    { name: 'description', content: description },
    { property: 'og:type', content: 'website' },
    { property: 'og:site_name', content: 'Tau' },
    { property: 'og:title', content: title },
    { property: 'og:description', content: description },
    ...(url === undefined ? [] : [{ property: 'og:url', content: url }]),
    ...(url !== undefined && isIndexable ? [canonicalLink(url)] : []),
    ...(image === undefined
      ? []
      : [
          { property: 'og:image', content: image.url },
          { property: 'og:image:type', content: shareCard.mimeType },
          { property: 'og:image:width', content: String(shareCard.width) },
          { property: 'og:image:height', content: String(shareCard.height) },
          { property: 'og:image:alt', content: image.alt },
        ]),
    { name: 'twitter:card', content: image === undefined ? 'summary' : 'summary_large_image' },
    { name: 'twitter:title', content: title },
    { name: 'twitter:description', content: description },
    ...(image === undefined
      ? []
      : [
          { name: 'twitter:image', content: image.url },
          { name: 'twitter:image:alt', content: image.alt },
        ]),
    ...(isIndexable
      ? []
      : [
          { name: 'robots', content: 'noindex, nofollow' },
          { name: 'referrer', content: 'no-referrer' },
        ]),
  ];
};

/**
 * The wordmark-only card as an image input.
 *
 * @param origin - The site's origin; without one there is no absolute URL to give.
 * @returns The image, or `undefined` without an origin.
 */
export const genericCardImage = (origin: string | undefined): SocialMetaInput['image'] =>
  origin === undefined ? undefined : { url: `${origin}${genericCardPath}?v=${cardVersion()}`, alt: 'Tau' };
