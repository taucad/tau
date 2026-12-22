import { describe, expect, it } from 'vitest';
import { builtinCardPath, cardFileSlug, cardVersion, clampText, genericCardImage, socialMeta } from '#share-card.js';

describe('cardFileSlug', () => {
  it.each([
    ['Planetary Gear System', 'planetary-gear-system'],
    ['Kestrel 240 Racing Quadcopter', 'kestrel-240-racing-quadcopter'],
    ["Détecteur d'écoulement Ø25", 'detecteur-d-ecoulement-25'],
    ['歯車ボックス', 'tau-project'],
    ['⚙️ Gearbox v2 🚀', 'gearbox-v2'],
    ['', 'tau-project'],
    [`${'a'.repeat(59)} bracket`, 'a'.repeat(59)],
  ])('should name %j %s', (name, slug) => {
    expect(cardFileSlug(name)).toBe(slug);
  });
});

describe('cardVersion', () => {
  it('should hash its seed with FNV-1a', () => {
    expect(cardVersion()).toBe('1');
    expect(cardVersion('')).toBe('1-811c9dc5');
    expect(cardVersion('a')).toBe('1-e40c292c');
  });
});

describe('builtinCardPath', () => {
  it('should put a card in its group', () => {
    expect(builtinCardPath('warehouse.helical-gear')).toBe('/share-cards/warehouse/helical-gear.jpg');
  });

  it.each(['turbofan', 'a.b.c', '../x.y', 'replicad.'])('should refuse %j', (locator) => {
    expect(builtinCardPath(locator)).toBeUndefined();
  });
});

describe('clampText', () => {
  it('should collapse whitespace and leave text that fits', () => {
    expect(clampText('  A \n bracket ', 9)).toBe('A bracket');
  });

  it('should cut at a word and drop trailing punctuation', () => {
    expect(clampText('One bracket, two brackets', 14)).toBe('One bracket…');
  });

  it('should cut a single long word by code points', () => {
    expect(clampText('🚀'.repeat(20), 5)).toBe(`${'🚀'.repeat(4)}…`);
  });
});

describe('socialMeta', () => {
  const page = { documentTitle: 'Vise · Tau', title: 'Vise', description: 'A bench vise.', isIndexable: true };

  it('should describe the card completely for an indexable page', () => {
    const image = { url: 'https://tau.new/share-cards/replicad/vise.jpg?v=1', alt: 'Preview of Vise' };
    expect(socialMeta({ ...page, url: 'https://tau.new/s/x', image })).toEqual([
      { title: 'Vise · Tau' },
      { name: 'description', content: 'A bench vise.' },
      { property: 'og:type', content: 'website' },
      { property: 'og:site_name', content: 'Tau' },
      { property: 'og:title', content: 'Vise' },
      { property: 'og:description', content: 'A bench vise.' },
      { property: 'og:url', content: 'https://tau.new/s/x' },
      { tagName: 'link', rel: 'canonical', href: 'https://tau.new/s/x' },
      { property: 'og:image', content: image.url },
      { property: 'og:image:type', content: 'image/jpeg' },
      { property: 'og:image:width', content: '1200' },
      { property: 'og:image:height', content: '630' },
      { property: 'og:image:alt', content: image.alt },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:title', content: 'Vise' },
      { name: 'twitter:description', content: 'A bench vise.' },
      { name: 'twitter:image', content: image.url },
      { name: 'twitter:image:alt', content: image.alt },
    ]);
  });

  it('should keep an unindexable page out of search and send no referrer', () => {
    const tags = socialMeta({ ...page, url: 'https://tau.new/s/x', isIndexable: false });
    expect(tags).toEqual(
      expect.arrayContaining([
        { name: 'robots', content: 'noindex, nofollow' },
        { name: 'referrer', content: 'no-referrer' },
      ]),
    );
    expect(tags).not.toEqual(expect.arrayContaining([expect.objectContaining({ rel: 'canonical' })]));
  });

  it('should leave out what has no absolute URL', () => {
    const tags = socialMeta({ ...page, image: genericCardImage(undefined) });
    expect(tags).toEqual(expect.arrayContaining([{ name: 'twitter:card', content: 'summary' }]));
    expect(JSON.stringify(tags)).not.toMatch(/og:image|og:url|canonical|twitter:image/u);
  });
});
