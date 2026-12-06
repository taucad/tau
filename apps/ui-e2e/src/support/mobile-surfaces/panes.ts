import type { IntendedDesktopChange, MobileSurface, SurfaceState } from '#support/mobile-probe.js';

/*
 * WP12a's workbench pane bodies (T38, T39, T45, T49–T54). Each body renders inside `PaneSurface`: the `pane` density
 * and the `card` surface, so at phone width every button and field is drawn 36 px with its round shape and a 44 px
 * target, rows are 44 px under a coarse pointer, and the pane header's actions are `content` chips. The Parameters
 * pane's groups are cards on the darker ground with dividers from the row text (OP15, OP16, OP59).
 */

const parametersBody = '[data-slot="parameters-panel-body"]';
const modelBody = '[data-slot="model-panel-body"]';

/** How far a popover's shadow (`0 16px 32px -12px`) reaches past its box. */
const popoverShadow = 36;

/**
 * D25 (OP91): the pane pickers whose own counts went for the shared `'auto'` threshold: the parameter group picker
 * and the export file and More formats pickers lose their inline search with 8 or fewer entries. Their open popover.
 */
export const panePickerSearchChanges: readonly IntendedDesktopChange[] = [
  {
    id: 'D25',
    selector: '[data-radix-popper-content-wrapper]:has([data-slot="command"])',
    outset: popoverShadow,
  },
];

/** A state that taps a phone Workbench destination and waits for its pane body. */
const destination = (name: 'Parameters' | 'Model', body: string): SurfaceState => ({
  name: name.toLowerCase(),
  steps: [
    { waitFor: `nav[aria-label="Workbench"] button:text-is("${name}")` },
    { click: `nav[aria-label="Workbench"] button:text-is("${name}")` },
  ],
  ready: body,
});

/** The seeded project's Parameters pane in its phone drawer: grouped cards, 44 px rows, 36 px fields and buttons. */
export const panesParametersSurface: MobileSurface = {
  id: 'panes-parameters',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  scope: parametersBody,
  widths: { max: 767 },
  states: [destination('Parameters', parametersBody)],
  expectations: [
    {
      name: 'Parameters filter (OP33, OP37: a pane search)',
      selector: `${parametersBody} input[type="search"]`,
      at: 'phone',
      height: 36,
      minCount: 1,
    },
    {
      name: 'Parameter rows (OP15, T52)',
      selector: `${parametersBody} [data-slot="parameter-field"]`,
      at: 'phone',
      minHeight: 44,
      minCount: 1,
    },
    {
      name: 'Parameter group labels (OP15, OP16)',
      selector: `${parametersBody} [data-slot="parameter-group-header"] > button`,
      at: 'phone',
      minHeight: 44,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, input, [role="combobox"], [role="switch"]', minSweep: 2 },
  intendedDesktopChanges: [],
};

/** The seeded project's Model pane in its phone drawer: the filter and the part rows. */
export const panesModelSurface: MobileSurface = {
  id: 'panes-model',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  scope: modelBody,
  widths: { max: 767 },
  states: [destination('Model', modelBody)],
  expectations: [
    {
      name: 'Model filter (OP33, OP37: a pane search)',
      selector: `${modelBody} input[type="search"]`,
      at: 'phone',
      height: 36,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, input', minSweep: 1 },
  intendedDesktopChanges: [],
};

/**
 * D1 per migrated pane trigger (WP12a): each lost its local open tint or hand-sized class for the shared `Button` /
 * `PaneButton`, so while its menu or picker is open it keeps the hover fill and draws the Rule 8 ring. The generic
 * `openTriggerChanges` selector already covers them; naming each keeps the declaration reviewable per trigger. None
 * is open in the seeded 1440px layout today; the final verification pass adds their open states.
 */
export const paneTriggerOpenChanges: readonly IntendedDesktopChange[] = [
  /* Console: "Filter by log level" and "Console settings" (OP56 Funnel; the `bg-muted-foreground/15` open tint went). */
  { id: 'D1', selector: '[data-slot="console-filter"] button[aria-expanded="true"]' },
  /* Kernel timing's trace history picker and the trace condition pickers (`size='dense'`, no `h-7` override). */
  { id: 'D1', selector: 'button[aria-label^="Selected trace:"][aria-expanded="true"]' },
  { id: 'D1', selector: 'div:has(> button[aria-label="Remove filter"]) > button[aria-expanded="true"]' },
  /* History's branch chip (`shape='round'` in place of `rounded-full`). */
  { id: 'D1', selector: '[data-slot="branch-chip"][aria-expanded="true"]' },
];
