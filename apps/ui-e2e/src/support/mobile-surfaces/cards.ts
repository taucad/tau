import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/**
 * The project list's one Filter control (Sort, View and, in the table, Columns) in place of the Sort and View mode
 * menus (D10): the controls group, which both builds draw, is the region. The group's width changes with it, so the
 * search field beside it may shift; it holds the field too.
 */
export const projectControlsChange = {
  id: 'D10',
  selector: '[role="group"][aria-label="Project controls"]',
  /* The Filter control's edge reaches 2px past the group's box. */
  outset: 2,
} as const;

/**
 * A card that `ProjectCard` draws, matched in the merge base's build as in this branch's: the base's card carries no
 * `data-project-card`, and the pixel diff opens, exempts and sweeps both builds with the same selector.
 */
const projectCardInBothBuilds = '[data-slot="card"][class~="group/card"]';

/**
 * D11 (OP8, OP57): a project card loses Preview and, in the grid, its selection checkbox and selected ring, and its
 * corner becomes its controls' radius plus their inset. Every card that `ProjectCard` draws (Home, Projects and the
 * Community's examples) and the skeleton that stands in for one is the region; its `shadow-sm` reaches 4px past the
 * box, and the corner's shadow changes with the corner.
 */
export const projectCardChanges: readonly IntendedDesktopChange[] = [
  { id: 'D11', selector: projectCardInBothBuilds, outset: 4 },
  { id: 'D11', selector: '[data-testid="project-card-skeleton"]', outset: 4 },
];

/** A grid card's own controls: its ⋯ and, after a failed thumbnail, Retry (checked on this branch only). */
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
  /* The cover link spans the card: it is the card's own target, not a control on the size ladder. */
  probeExclude: '[data-project-card] > :is(a[href], button):first-child',
  phoneOnlySizes: true,
  states: [{ name: 'rest', steps: [], ready: `ul[aria-label="Projects"] ${projectCardInBothBuilds}` }],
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
  /* Every control in the list sits inside a card, and every card is D11's exempt region, so the desktop sweep has
     nothing of this surface's to compare; the Projects page's own surface sweeps the controls around the list. */
  sweep: { selector: ':not(*)', minSweep: 0 },
  masks: ['img'],
  /* The Projects page's controls group (D10) sits above the list. */
  intendedDesktopChanges: [...projectCardChanges, projectControlsChange],
};
