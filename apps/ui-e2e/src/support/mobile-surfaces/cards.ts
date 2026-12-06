import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/**
 * D11 (OP8, OP57): a project card loses Preview and, in the grid, its selection checkbox and selected ring, and its
 * corner becomes its controls' radius plus their inset. Every card that `ProjectCard` draws (Home, Projects and the
 * Community's examples) and the skeleton that stands in for one is the region; its `shadow-sm` reaches 4px past the
 * box, and the corner's shadow changes with the corner.
 */
export const projectCardChanges: readonly IntendedDesktopChange[] = [
  { id: 'D11', selector: '[data-project-card]', outset: 4 },
  { id: 'D11', selector: '[data-testid="project-card-skeleton"]', outset: 4 },
];

/** A grid card's own controls: its ⋯ and, after a failed thumbnail, Retry. Its cover link is the card's target. */
const cardControl = 'ul[aria-label="Projects"] [data-project-card] button';

/**
 * The project cards of the library grid, seeded with one project (WP10): each card's controls take the card surface,
 * 36px circles filled under a coarse pointer whose hit areas meet no sibling's, and the card holds no Preview or
 * selection control (T27; HM-10, HM-11; OP8, OP57). At a touch tablet and from `md` up the card keeps its desktop
 * sizes (Rule 10).
 */
export const projectCardsSurface: MobileSurface = {
  id: 'project-cards',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  path: '/projects',
  scope: 'ul[aria-label="Projects"]',
  phoneOnlySizes: true,
  states: [{ name: 'rest', steps: [], ready: 'ul[aria-label="Projects"] [data-project-card]' }],
  expectations: [
    {
      name: 'Card ⋯ (T27, OP66)',
      selector: `${cardControl}[aria-label^="Actions for"]`,
      at: 'phone',
      height: 36,
      width: 36,
      minCount: 1,
    },
    {
      name: 'Card ⋯ on desktop',
      selector: `${cardControl}[aria-label^="Actions for"]`,
      at: 'desktop',
      height: 32,
      width: 32,
      minCount: 1,
    },
  ],
  sweep: { selector: 'a[href], button', minSweep: 2 },
  masks: ['img'],
  intendedDesktopChanges: projectCardChanges,
};
