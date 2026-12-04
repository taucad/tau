import { describe, expect, it } from 'vitest';
import { kernelConfigurations, resolveKernel } from '@taucad/types/constants';
import type { KernelId } from '@taucad/types/constants';
import {
  buildSnapshotKernel,
  entryAdoptionSentence,
  groupKernelsByRepresentation,
  kernelChoiceCondition,
  renderKernelGuidance,
  renderKernelRoutingCard,
  renderKernelRoutingDigest,
} from '#prompts/kernel-routing.js';
import type { KernelRoutingProfile } from '#prompts/kernel-routing.js';

const catalog: readonly KernelId[] = kernelConfigurations.map(({ id }) => id);
const except = (...ids: readonly KernelId[]): KernelId[] => catalog.filter((id) => !ids.includes(id));

/** Blueprint Appendix C, with Zoo closed on every cloud profile and PicoGK's browser assets not shipped. */
const profiles = {
  web: { available: except('zoo', 'build123d', 'smlibpy', 'picogk') },
  desktop: { available: except('zoo') },
  plugin: { available: except('zoo'), withoutSkill: ['opencascadejs'] },
  selfHost: { available: catalog },
} as const satisfies Record<string, KernelRoutingProfile>;

/**
 * Estimated tokens at four characters a token, the convention `system-skills-budget.test.ts` uses. AKS-1b measured
 * these on 2026-11-10 (card: web 1,932, desktop 2,297, plugin 2,293, self-host 2,376; digest 795 to 970); each
 * ceiling is about 10% above the largest, so a
 * rubric change that grows the text fails here and is re-measured on purpose.
 */
const estimatedTokens = (text: string): number => Math.ceil(text.length / 4);
const ceilings = { card: 2600, digest: 1070, guidance: 2650 } as const;

/** The kernel names in the card's kernel table, in order. */
const tableKernels = (card: string): string[] => {
  const start = card.indexOf('| Kernel | Entry |');
  const table = card.slice(start, card.indexOf('\n\n', start)).split('\n').slice(2);
  return table.map((row) => row.split('|')[1]?.trim() ?? '');
};

const namePattern = (id: KernelId): RegExp =>
  new RegExp(`(?<![\\w-])${resolveKernel(id).name.replaceAll(/[()]/gu, String.raw`\$&`)}(?![\\w-])`, 'u');

describe('renderKernelRoutingCard', () => {
  it.each(Object.entries(profiles))('should list exactly the %s kernels, in the given order', (_name, profile) => {
    expect(tableKernels(renderKernelRoutingCard(profile))).toEqual(
      profile.available.map((id) => resolveKernel(id).name),
    );
  });

  it.each(Object.entries(profiles))('should name no kernel the %s host cannot run', (_name, profile) => {
    const card = renderKernelRoutingCard(profile);
    const missing = catalog.filter((id) => !profile.available.includes(id));
    expect(missing.filter((id) => namePattern(id).test(card))).toEqual([]);
  });

  it('should follow the host order, so the eval can perturb it', () => {
    const reversed = { available: [...profiles.web.available].reverse() };
    expect(tableKernels(renderKernelRoutingCard(reversed))).toEqual(
      reversed.available.map((id) => resolveKernel(id).name),
    );
  });

  it('should name no default kernel (D1)', () => {
    for (const profile of Object.values(profiles)) {
      expect(renderKernelRoutingCard(profile)).not.toMatch(/\bdefault\b/iu);
      expect(renderKernelRoutingDigest(profile)).not.toMatch(/\bdefault\b/iu);
    }
  });

  it('should state the skill a host lacks as none', () => {
    const row = renderKernelRoutingCard(profiles.plugin)
      .split('\n')
      .find((line) => line.startsWith('| OpenCascade |'));
    expect(row?.endsWith('| none |')).toBe(true);
  });

  it('should say a zone has no kernel here rather than drop it', () => {
    const card = renderKernelRoutingCard({ available: except('tscircuit') });
    expect(card).toMatch(/\| U9 Electronics \| narrow \| none available here: say so and offer the nearest \|/u);
  });

  it('should drop a catch-all signal once every other signal is filtered out', () => {
    const card = renderKernelRoutingCard(profiles.web);
    expect(card).toContain('| U5 Assemblies and mechanisms in one domain | narrow | Replicad, OpenCascade |  |');
    expect(renderKernelRoutingCard(profiles.desktop)).toContain('Replicad: none of those');
  });

  it('should keep the rules in order with their survivors', () => {
    const card = renderKernelRoutingCard(profiles.web);
    expect(card).toContain('3. Explicit request:');
    expect(card).toContain('Python: none available here');
    expect(card).toContain('7. Representation: Computational engineering');
    expect(card).toMatch(/7\. Representation: [^\n]*: PicoVoxel\./u);
  });

  it('should hold its measured size', () => {
    const sizes = Object.fromEntries(
      Object.entries(profiles).map(([name, profile]) => [
        name,
        {
          card: estimatedTokens(renderKernelRoutingCard(profile)),
          digest: estimatedTokens(renderKernelRoutingDigest(profile)),
          guidance: estimatedTokens(renderKernelGuidance({ preference: 'auto', profile })),
        },
      ]),
    );
    console.info('kernel routing sizes (estimated tokens)', JSON.stringify(sizes));
    for (const size of Object.values(sizes)) {
      expect(size.card).toBeLessThanOrEqual(ceilings.card);
      expect(size.digest).toBeLessThanOrEqual(ceilings.digest);
      expect(size.guidance).toBeLessThanOrEqual(ceilings.guidance);
    }
  });
});

describe('renderKernelRoutingDigest', () => {
  it.each(Object.entries(profiles))('should give one phrase to each %s kernel and no other', (_name, profile) => {
    const kernels = renderKernelRoutingDigest(profile).split('\nKernels: ')[1] ?? '';
    const phrased = catalog.filter((id) => kernels.split(`${resolveKernel(id).name} (\``).length === 2);
    expect(phrased).toEqual(profile.available);
    expect(kernels.split(' (`').length - 1).toBe(profile.available.length);
  });

  it('should be self-sufficient: the conditional sentence and every rule, pointing at no table', () => {
    const digest = renderKernelRoutingDigest(profiles.plugin);
    expect(digest.startsWith(kernelChoiceCondition)).toBe(true);
    for (const index of [1, 2, 3, 4, 5, 6, 7]) {
      expect(digest).toContain(`(${index}) `);
    }
    expect(digest).not.toMatch(/table|above|below/iu);
  });
});

describe('renderKernelGuidance', () => {
  const owner = { kernel: 'replicad', entryPath: 'main.ts' } as const;

  it('should keep the project kernel under Auto once an entry exists', () => {
    expect(renderKernelGuidance({ preference: 'auto', owner, profile: profiles.web })).toBe(
      "This project's model is written for Replicad (`main.ts`). Activate `cad-replicad`. Keep this kernel; if the request cannot be met in it, say so.",
    );
  });

  it('should give the conditional sentence, the card and the skill step under Auto with no entry', () => {
    const text = renderKernelGuidance({ preference: 'auto', profile: profiles.web });
    expect(text.startsWith(`${kernelChoiceCondition}\n\n`)).toBe(true);
    expect(text).toContain(renderKernelRoutingCard(profiles.web));
    expect(
      text.endsWith(`After choosing, activate that kernel's \`cad-\` skill before writing. ${entryAdoptionSentence}`),
    ).toBe(true);
  });

  it("should keep today's sentence for a manual pick with no entry or the same kernel", () => {
    const today = 'This project uses OpenSCAD; activate the cad-openscad skill.';
    expect(renderKernelGuidance({ preference: 'openscad', profile: profiles.web })).toBe(today);
    expect(
      renderKernelGuidance({
        preference: 'openscad',
        owner: { kernel: 'openscad', entryPath: 'main.scad' },
        profile: profiles.web,
      }),
    ).toBe(today);
  });

  it('should name both kernels when a manual pick differs from the project', () => {
    expect(renderKernelGuidance({ preference: 'openscad', owner, profile: profiles.web })).toBe(
      'The person selected OpenSCAD for this chat; the existing model is Replicad (`main.ts`). Write new models in OpenSCAD with `cad-openscad`. Activate `cad-replicad` before editing the existing model. Do not convert existing files unless asked.',
    );
  });
});

describe('groupKernelsByRepresentation', () => {
  it('should place every kernel once, under its representation, in group order', () => {
    const groups = groupKernelsByRepresentation(catalog);
    expect(groups.map(({ label }) => label)).toEqual(['BRep', 'Mesh', 'Implicit', 'Electronics']);
    expect(groups.flatMap(({ kernels }) => kernels).sort()).toEqual([...catalog].sort());
    for (const { representation, kernels } of groups) {
      expect(kernels.every((id) => resolveKernel(id).representation === representation)).toBe(true);
    }
  });

  it('should drop an empty group', () => {
    expect(groupKernelsByRepresentation(['replicad', 'openscad']).map(({ label }) => label)).toEqual(['BRep', 'Mesh']);
  });
});

describe('buildSnapshotKernel', () => {
  const profile: KernelRoutingProfile = { available: ['openscad', 'replicad'] };

  it('should list every other catalog kernel with the neutral reason and render the entry-less text', () => {
    const kernel = buildSnapshotKernel({ preference: 'auto', profile });

    expect(kernel.preference).toBe('auto');
    expect(kernel.owner).toBeUndefined();
    expect(kernel.available).toEqual(['openscad', 'replicad']);
    expect(kernel.unavailable.map(({ kernel: id }) => id).toSorted()).toEqual(
      kernelConfigurations
        .map(({ id }) => id)
        .filter((id) => id !== 'openscad' && id !== 'replicad')
        .toSorted(),
    );
    expect(new Set(kernel.unavailable.map(({ reason }) => reason))).toEqual(new Set(['not available here']));
    expect(kernel.guidance).toBe(renderKernelGuidance({ preference: 'auto', profile }));
    expect(JSON.stringify(kernel)).not.toMatch(/\b(?:pro|plan|free|enterprise|upgrade|subscription)\b/iu);
  });

  it('should carry the owner and keep its kernel in the text', () => {
    const owner = { kernel: 'replicad', entryPath: 'main.ts' } as const;
    const kernel = buildSnapshotKernel({ preference: 'auto', owner, profile });

    expect(kernel.owner).toEqual(owner);
    expect(kernel.guidance).toContain('`cad-replicad`');
    expect(kernel.guidance).not.toContain('### Kernels available here');
  });
});

/*
 * The sentences that decide what the person reads branch on the chat's prose style (agent user-facing prose blueprint,
 * C6). The standard texts are pinned here as `main` renders them: the plugin skill and `llms.md` pass no style.
 */
describe('the prose style of the kernel routing text', () => {
  const standard = {
    broadZone:
      'In a broad zone every listed kernel is correct: weigh the signals against the request, choose, and name the trade-off you weighed. Do not ask. A request that fits no row is read against the nearest one.',
    announce:
      '- Before modelling, say in one sentence which kernel you chose and why; in a broad zone the reason is the trade-off.',
    limit:
      '- When a kernel reaches a limit (`RESOURCE_LIMIT`), state the limit and stop; do not offer to move the model to another kernel.',
    digest:
      'Ask one question only when two rules conflict or the best fit is not available here; otherwise choose, and say which kernel and why in one sentence before modelling.',
  };
  const human = {
    broadZone:
      'In a broad zone every listed kernel is correct: weigh the signals against the request and choose. Do not ask. A request that fits no row is read against the nearest one.',
    announce:
      '- Do not announce the kernel or why you chose it. Before modelling, tell the person only what the choice changes for them, if anything (it cannot be saved as STEP, curves will be faceted, the result is stylised), in those words. Name a kernel only when they named one or ask.',
    limit:
      '- When a kernel reaches a limit (`RESOURCE_LIMIT`), tell the person the model is too large or detailed to build here and what would make it fit, then stop; do not offer to move the model to another kernel.',
    digest:
      'Ask one question only when two rules conflict or the best fit is not available here; otherwise choose. Do not announce the kernel or why you chose it; name one only when the person named one or asks.',
  };
  /** A request to announce the kernel, in any of the standard wordings. */
  const announcement = /say (?:in one sentence )?which kernel|name the trade-off/u;
  const owner = { kernel: 'replicad', entryPath: 'main.ts' } as const;
  const states = [
    { preference: 'auto' },
    { preference: 'auto', owner },
    { preference: 'replicad' },
    { preference: 'openscad', owner },
  ] as const;

  it.each(Object.entries(profiles))(
    'should keep the %s card and digest as they are with no style',
    (_name, profile) => {
      const card = renderKernelRoutingCard(profile);
      const digest = renderKernelRoutingDigest(profile);

      expect(renderKernelRoutingCard(profile, 'standard')).toBe(card);
      expect(renderKernelRoutingDigest(profile, 'standard')).toBe(digest);
      expect(card).toContain(`### Use cases\n\n${standard.broadZone}\n\n`);
      expect(card).toContain(`\n${standard.announce}\n`);
      expect(card.endsWith(`\n${standard.limit}`)).toBe(true);
      expect(digest.split('\n')[2]).toBe(standard.digest);
    },
  );

  it.each(Object.entries(profiles))('should reword only three sentences of the %s card', (_name, profile) => {
    expect(renderKernelRoutingCard(profile, 'human')).toBe(
      renderKernelRoutingCard(profile)
        .replace(standard.broadZone, human.broadZone)
        .replace(standard.announce, human.announce)
        .replace(standard.limit, human.limit),
    );
  });

  it.each(Object.entries(profiles))('should reword only one sentence of the %s digest', (_name, profile) => {
    const digest = renderKernelRoutingDigest(profile, 'human');

    expect(digest).toBe(renderKernelRoutingDigest(profile).replace(standard.digest, human.digest));
    expect(digest.split('\n')[2]).toBe(human.digest);
    expect(new TextEncoder().encode(human.digest).byteLength).toBe(199);
    expect(new TextEncoder().encode(standard.digest).byteLength).toBe(165);
  });

  it('should say what cannot be done in the project when its kernel cannot meet the request', () => {
    expect(renderKernelGuidance({ preference: 'auto', owner, profile: profiles.web, proseStyle: 'human' })).toBe(
      "This project's model is written for Replicad (`main.ts`). Activate `cad-replicad`. Keep this kernel; if the request cannot be met in it, tell the person what cannot be done in this project and what can.",
    );
  });

  it('should carry the human card under Auto with no entry, between the same first and last paragraphs', () => {
    const text = renderKernelGuidance({ preference: 'auto', profile: profiles.web, proseStyle: 'human' });

    expect(text).toBe(
      [
        kernelChoiceCondition,
        renderKernelRoutingCard(profiles.web, 'human'),
        `After choosing, activate that kernel's \`cad-\` skill before writing. ${entryAdoptionSentence}`,
      ].join('\n\n'),
    );
  });

  it('should keep a manual pick as it is under either style', () => {
    for (const state of [states[2], states[3]]) {
      expect(renderKernelGuidance({ ...state, profile: profiles.web, proseStyle: 'human' })).toBe(
        renderKernelGuidance({ ...state, profile: profiles.web }),
      );
    }
  });

  it.each(states)('should keep the $preference text as it is for the standard style', (state) => {
    for (const profile of Object.values(profiles)) {
      expect(renderKernelGuidance({ ...state, profile, proseStyle: 'standard' })).toBe(
        renderKernelGuidance({ ...state, profile }),
      );
      expect(buildSnapshotKernel({ ...state, profile, proseStyle: 'standard' })).toEqual(
        buildSnapshotKernel({ ...state, profile }),
      );
    }
  });

  it('should ask for no kernel announcement in a human chat, in the snapshot text or the digest', () => {
    for (const profile of Object.values(profiles)) {
      /* The standard text asks for it under Auto with no entry: the pattern finds what the style removes. */
      expect(buildSnapshotKernel({ preference: 'auto', profile }).guidance).toMatch(announcement);
      expect(renderKernelRoutingDigest(profile)).toMatch(announcement);
      for (const state of states) {
        const kernel = buildSnapshotKernel({ ...state, profile, proseStyle: 'human' });

        expect(kernel.guidance).not.toMatch(announcement);
        expect(kernel.guidance).toBe(renderKernelGuidance({ ...state, profile, proseStyle: 'human' }));
        /* Only the text follows the style: the object carries the same facts and no style of its own. */
        expect({ ...kernel, guidance: '' }).toEqual({ ...buildSnapshotKernel({ ...state, profile }), guidance: '' });
      }
      expect(renderKernelRoutingDigest(profile, 'human')).not.toMatch(announcement);
    }
  });

  it('should hold its measured size under the human style', () => {
    for (const profile of Object.values(profiles)) {
      expect(estimatedTokens(renderKernelRoutingCard(profile, 'human'))).toBeLessThanOrEqual(ceilings.card);
      expect(estimatedTokens(renderKernelRoutingDigest(profile, 'human'))).toBeLessThanOrEqual(ceilings.digest);
      expect(
        estimatedTokens(renderKernelGuidance({ preference: 'auto', profile, proseStyle: 'human' })),
      ).toBeLessThanOrEqual(ceilings.guidance);
    }
  });
});
