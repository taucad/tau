/**
 * The Mobile UI Policy probe (A8): what every visible control on a surface draws and what a tap reaches, read from the
 * live page rather than from screenshots. For each control it records the drawn box, the hit box a tap reaches (found
 * with `elementsFromPoint` stepping out from each edge), whether a tap at each edge of the drawn box reaches it, the
 * computed radius, `corner-shape`, fill and border, and whether a trigger is open.
 *
 * The surfaces it runs over are described once each in `mobile-surfaces/<surface>.ts`: how to open each state, the
 * numbers it draws today, its `status` (`legacy` until its package migrates it) and the regions a pull request may
 * change on desktop (`intendedDesktopChanges`, read by `desktop-diff.ts`). `mobile-ui-policy.test.ts` probes every
 * manifest at the eight viewports of A8; `desktop-pixel-diff.test.ts` sweeps them at 1440×900 and 1024×768.
 *
 * The probe runs inside the page (`page.evaluate`), so it imports nothing and its result is plain data.
 */

/** One step that brings a surface to a state. Selectors are CSS, resolved in the page. */
export type SurfaceStep =
  /* `button: 'right'` opens a context menu; `ifPresent` skips the click where nothing matches (a phone-only control). */
  | Readonly<{ click: string; button?: 'right'; ifPresent?: boolean }>
  | Readonly<{ press: string }>
  | Readonly<{ hover: string }>
  | Readonly<{ waitFor: string }>;

/** A drawn size a surface promises for the controls a selector names, in CSS pixels, at a group of viewports. */
export type SurfaceExpectation = Readonly<{
  /** What the controls are, for the report (an audit row such as `T29` where there is one). */
  name: string;
  /** The controls, as a CSS selector. */
  selector: string;
  /** The viewports it holds at: phone widths (under 768px, with touch) or desktop ones. */
  at: 'phone' | 'desktop';
  /** The drawn height of each, within half a pixel. */
  height?: number;
  /** The drawn width of each, within half a pixel. */
  width?: number;
  /** The least drawn height of each, where a surface promises a floor rather than a size. */
  minHeight?: number;
  /** How many there must be at least, so an empty surface never passes. */
  minCount: number;
}>;

/** A region a pull request is allowed to change on desktop, or whose content only moves (`shift`). */
export type IntendedDesktopChange = Readonly<{
  /** The intended-change id (`D3`) the region belongs to. */
  id: string;
  /** The region, as a CSS selector resolved in the branch's page. */
  selector: string;
  /** Where its content moves, in the branch relative to the base: compared after the shift, never exempted. */
  shift?: Readonly<{ dx: number; dy: number }>;
  /**
   * How far, in CSS pixels, the region reaches past the element's box on every side, for a shadow drawn outside it: a
   * popover's `0 16px 32px -12px` (offset 16, blur 32, spread -12) reaches 20px to its sides and 36px below it.
   */
  outset?: number;
  /**
   * The region is a part drawn inside a control (a glyph, D26): it is exempt from the comparison, but the control
   * whose centre it holds stays in the hover and focus sweep.
   */
  keepsSweep?: boolean;
}>;

/** One state of a surface: how to reach it, from a fresh page at `path`. */
export type SurfaceState = Readonly<{
  name: string;
  /** Steps run after the surface's page settles. */
  steps: readonly SurfaceStep[];
  /** What must be visible once the state is reached. */
  ready: string;
}>;

/** One surface of the product, as the probe and the pixel diff see it (A8). */
export type MobileSurface = Readonly<{
  id: string;
  /** `legacy` until a package migrates it: it must not get worse. `migrated` passes Rules 1–4 and 8. */
  status: 'legacy' | 'migrated';
  /** A route to open first that seeds what the surface shows, such as a project for the Recents rows. */
  seed?: string;
  /** Local storage entries the page starts with, such as a local feature flag override the surface needs. */
  localStorage?: Readonly<Record<string, string>>;
  /**
   * Answers the auth session request as signed out, in both builds alike. The suites run with no API, so the request
   * fails and is retried, and a control that waits for the session flips between its pending and signed-out states
   * every few seconds (the Import page's GitHub picker); a screenshot would catch either.
   */
  signedOut?: boolean;
  /** The route the surface is on; left out, the surface is where its seed route lands (a seeded project). */
  path?: string;
  /** The element whose controls are probed and swept. */
  scope: string;
  /**
   * Controls inside `scope` whose rule checks the probe skips because another package owns them and its own manifest
   * probes them (a migrated page that holds a legacy card). They still count for expectations, and the desktop sweep
   * still covers them.
   */
  probeExclude?: string;
  /**
   * Rules 2 and 3 (the drawn size and the round shape) are checked under `md` only. Rule 10's device table keeps a
   * touch tablet at desktop width (`md` up, coarse pointer) at desktop sizes and shapes, the composer's controls
   * aside (OP23), so a surface whose controls follow that row sets it; Rule 1 still holds at every touch viewport, to
   * 44px under `md` and to 24px from it (compact touch).
   */
  phoneOnlySizes?: boolean;
  /** The viewport widths the surface is drawn at as described, where it is not every width (the desktop sidebar). */
  widths?: Readonly<{ min?: number; max?: number }>;
  states: readonly SurfaceState[];
  expectations: readonly SurfaceExpectation[];
  /** The controls the desktop sweep hovers and focuses, inside `scope`; at least `minSweep` of them. */
  sweep: Readonly<{ selector: string; minSweep: number }>;
  /** Elements whose pixels are not the product's to compare (a WebGL canvas, a live clock), hidden in both builds. */
  masks?: readonly string[];
  intendedDesktopChanges: readonly IntendedDesktopChange[];
}>;

/** The viewports of A8. */
export const probeViewports = [
  { width: 320, height: 640, touch: true },
  { width: 360, height: 800, touch: true },
  { width: 375, height: 812, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 768, height: 1024, touch: true },
  { width: 1024, height: 768, touch: true },
  { width: 600, height: 800, touch: false },
  { width: 1440, height: 900, touch: false },
] as const;

export type ProbeViewport = (typeof probeViewports)[number];

/** A box in CSS pixels. */
export type ProbeBox = Readonly<{ left: number; top: number; width: number; height: number }>;

/** What one control draws and what a tap reaches. */
export type ProbedControl = Readonly<{
  /** Its accessible name, or its text, or its tag. */
  name: string;
  /** The first `SurfaceExpectation.selector` it matches, if any. */
  matches: readonly string[];
  drawn: ProbeBox;
  /** The box a tap reaches: the drawn box grown by how far outside each edge `elementsFromPoint` still lands in it. */
  hit: ProbeBox;
  /** Whether a tap one pixel inside each edge of the drawn box reaches it (top, right, bottom, left). */
  edgesReach: readonly [boolean, boolean, boolean, boolean];
  radius: string;
  cornerShape: string;
  fill: string;
  border: string;
  borderWidth: string;
  /** Whether it is a trigger whose surface is open (`aria-expanded=true` with a popup). */
  open: boolean;
  /** The inset ring it draws, from `box-shadow`, while open. */
  ring: string;
  /** Disabled: it takes no tap, so Rule 1 (its size and where a tap lands) and Rule 2 skip it. */
  disabled: boolean;
  /** A list-row control: inside a list item or a menu row, where Rule 11 sets a 40px row on the 44px pitch. */
  listRow: boolean;
  /** A named scrim-type target (the push-reveal's page strip), which Rules 1–3 do not size. */
  scrim: boolean;
  /**
   * Behind an open modal layer: inert, or, while a layer holds the page modal, hidden from assistive technology or
   * taking no pointer events. It takes no tap until the layer closes, so the rule checks skip it.
   */
  background: boolean;
  /**
   * Cut by the viewport: part of its drawn box lies outside it, so a tap at its edges cannot be tried until it is
   * scrolled into view. The rule checks skip it here; a state that scrolls it into view holds it.
   */
  clipped: boolean;
  /**
   * A segment's track height (a `ToggleGroup` item or a `TabsTrigger` inside its 36px phone track): Rule 2 reads the
   * track's height, the size the group draws, rather than the segment's inside it.
   */
  trackHeight?: number;
  /**
   * Inside the surface's `probeExclude`: another package's manifest holds it to the rules, so this surface's rule
   * checks skip it, while its expectations still count it.
   */
  excluded: boolean;
}>;

export type ProbeReport = Readonly<{
  viewport: Readonly<{ width: number; height: number }>;
  controls: readonly ProbedControl[];
}>;

/**
 * Probes the controls inside `scope`; run it with `page.evaluate(probeControls, { scope, selectors })`.
 *
 * @param argument - The scope selector and the expectation selectors to tag matches with.
 * @param argument.scope - The element whose controls are probed.
 * @param argument.selectors - The expectation selectors each control is checked against.
 * @param argument.exclude - Controls the rule checks skip (`MobileSurface.probeExclude`); they are still reported.
 * @returns The report.
 */
export const probeControls = (argument: {
  readonly scope: string;
  readonly selectors: readonly string[];
  readonly exclude?: string;
}): ProbeReport => {
  const actionSelector = [
    'button',
    'a[href]',
    'input:not([type=hidden])',
    'textarea',
    '[role="button"]',
    '[role="tab"]',
    '[role="switch"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="combobox"]',
    '[contenteditable="true"]',
  ].join(',');
  /* How far past each edge the hit box is searched: past the 44px target from a 16px control. */
  const reachLimit = 16;
  const root = document.querySelector(argument.scope) ?? document.body;

  /* A field's tap host (`InputGroup`, `InputHost`, `SearchInput`: `data-field-host`) focuses its first field on a tap
     that lands on the host, its reach or a part of it that is no control of its own (an addon), so such a tap reaches
     that field. Every other control takes only a tap on itself. */
  const fieldHost = (control: Element): Element | undefined => {
    const host = control.closest('[data-field-host]');
    return host?.querySelector('input:not([type=hidden]), textarea') === control ? host : undefined;
  };

  const reaches = (control: Element, x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) {
      return false;
    }
    const [top] = document.elementsFromPoint(x, y);
    if (top === undefined) {
      return false;
    }
    if (top === control || control.contains(top)) {
      return true;
    }
    const host = fieldHost(control);
    if (host === undefined || !host.contains(top)) {
      return false;
    }
    const owner = top.closest(actionSelector);
    return owner === null || !host.contains(owner);
  };

  const outward = (control: Element, from: (step: number) => readonly [number, number]): number => {
    let reach = 0;
    for (let step = 1; step <= reachLimit; step += 1) {
      const [x, y] = from(step);
      if (!reaches(control, x, y)) {
        break;
      }
      reach = step;
    }
    return reach;
  };

  const disabledSelector = ':disabled, [aria-disabled="true"], [data-disabled="true"]';
  const listRowSelector = 'li, [role="listitem"], [role="menuitem"], [role="option"], [role="row"]';
  const scrimSelector = '[data-slot="sidebar-strip"]';
  /* A modal layer (a dialog, a drawer, a modal menu) holds the page: Radix and vaul turn the body's pointer events off
     and hide everything outside the layer (`aria-hidden`); a native modal dialog makes it inert. */
  const isModalOpen =
    getComputedStyle(document.body).pointerEvents === 'none' || document.querySelector('[aria-modal="true"]') !== null;
  const isBackground = (control: Element): boolean =>
    control.closest('[inert]') !== null ||
    (isModalOpen &&
      (getComputedStyle(control).pointerEvents === 'none' || control.closest('[aria-hidden="true"]') !== null));
  const segmentTrack = (control: Element): { trackHeight?: number } => {
    const track = control.parentElement;
    return control.matches('[data-slot="toggle-group-item"], [data-slot="tabs-trigger"]') &&
      track?.matches('[data-slot="toggle-group"], [data-slot="tabs-list"]') === true
      ? { trackHeight: track.getBoundingClientRect().height }
      : {};
  };
  const controls = [...root.querySelectorAll(actionSelector)].filter((element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      box.bottom > 0 &&
      box.top < window.innerHeight &&
      box.right > 0 &&
      box.left < window.innerWidth
    );
  });

  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    controls: controls.map((control) => {
      const box = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      const midX = box.left + box.width / 2;
      const midY = box.top + box.height / 2;
      const top = outward(control, (step) => [midX, box.top - step]);
      const right = outward(control, (step) => [box.right - 1 + step, midY]);
      const bottom = outward(control, (step) => [midX, box.bottom - 1 + step]);
      const left = outward(control, (step) => [box.left - step, midY]);
      const isOpen =
        control.getAttribute('aria-expanded') === 'true' &&
        (control.hasAttribute('aria-haspopup') || control.getAttribute('role') === 'combobox');
      const text = control.textContent.trim().slice(0, 40);
      return {
        name: control.getAttribute('aria-label') ?? (text === '' ? control.tagName.toLowerCase() : text),
        matches: argument.selectors.filter((selector) => control.matches(selector)),
        excluded: argument.exclude !== undefined && control.closest(argument.exclude) !== null,
        drawn: { left: box.left, top: box.top, width: box.width, height: box.height },
        hit: {
          left: box.left - left,
          top: box.top - top,
          width: box.width + left + right,
          height: box.height + top + bottom,
        },
        edgesReach: [
          reaches(control, midX, box.top + 1),
          reaches(control, box.right - 2, midY),
          reaches(control, midX, box.bottom - 2),
          reaches(control, box.left + 1, midY),
        ],
        radius: style.borderTopLeftRadius,
        cornerShape: style.getPropertyValue('corner-shape'),
        fill: style.backgroundColor,
        border: style.borderTopColor,
        borderWidth: style.borderTopWidth,
        open: isOpen,
        ring: isOpen ? style.boxShadow : '',
        disabled: control.matches(disabledSelector),
        listRow: control.closest(listRowSelector) !== null,
        background: isBackground(control),
        clipped:
          box.left < -0.5 ||
          box.top < -0.5 ||
          box.right > window.innerWidth + 0.5 ||
          box.bottom > window.innerHeight + 0.5,
        ...segmentTrack(control),
        scrim:
          control.matches(scrimSelector) &&
          ((control.getAttribute('aria-label') ?? '').trim() !== '' || control.hasAttribute('aria-labelledby')),
      };
    }),
  };
};

/** Why an expectation of a surface does not hold in a report, one line each. */
export const unmetExpectations = (
  report: ProbeReport,
  expectations: readonly SurfaceExpectation[],
  at: 'phone' | 'desktop',
): string[] => {
  const problems: string[] = [];
  for (const expectation of expectations.filter((candidate) => candidate.at === at)) {
    const matched = report.controls.filter((control) => control.matches.includes(expectation.selector));
    if (matched.length < expectation.minCount) {
      problems.push(`${expectation.name}: ${matched.length} found, at least ${expectation.minCount} expected`);
    }
    for (const control of matched) {
      const { width, height } = control.drawn;
      if (expectation.height !== undefined && Math.abs(height - expectation.height) > 0.5) {
        problems.push(`${expectation.name} "${control.name}": ${height}px high, ${expectation.height} expected`);
      }
      if (expectation.width !== undefined && Math.abs(width - expectation.width) > 0.5) {
        problems.push(`${expectation.name} "${control.name}": ${width}px wide, ${expectation.width} expected`);
      }
      if (expectation.minHeight !== undefined && height < expectation.minHeight - 0.5) {
        problems.push(`${expectation.name} "${control.name}": ${height}px high, under ${expectation.minHeight}`);
      }
    }
  }
  return problems;
};

/**
 * Whether no rule holds a control: another surface's manifest holds it (`excluded`); it stands behind an open modal
 * layer and takes no tap (`background`); the viewport cuts it, so its edges cannot be tapped where it stands (`clipped`);
 * or it is a named scrim-type target (the push-reveal's page strip), which spans the page it closes and is not a control
 * to size. An unnamed strip is checked like any other control.
 *
 * @param control - The probed control.
 * @returns Whether the rule checks skip it.
 */
const isUnchecked = (control: ProbedControl): boolean =>
  control.excluded || control.background || control.scrim || control.clipped;

/* Rule 10 (compact touch): from `md` up a touch tablet keeps desktop density, and a target fills the room its
   neighbours leave, never under WCAG 2.5.8's 24px; at phone width Rule 1's 44px holds. */
const minTargetAt = (width: number): number => (width >= 768 ? 24 : 44);

/**
 * Rules 1–3 for a migrated surface at a touch viewport: each control's hit box is at least 44px on both axes or
 * meets its neighbour's (from `md` up, where Rule 10 keeps the desktop's density, at least WCAG 2.5.8's 24px), its drawn height (a segment's, its track's) is one of the phone sizes (44 chrome, 36 control, 24 chip, or a list row's
 * 40 on the 44 pitch), and a round
 * control draws a full radius with `corner-shape: round`. A disabled control takes no tap, so Rules 1 and 2 skip it, and a control behind an open modal layer is not held at all. A
 * field's hit box is its tap host's where it has one (`data-field-host`), as the probe measures it. Rule 4 and Rule 8 read the fill, border and ring the report
 * records against the surface's tokens, which the surface's package names when it migrates.
 *
 * @param report - The probe's report.
 * @param options - `sizes: false` leaves out Rules 2 and 3, for a touch tablet a surface draws at desktop sizes.
 * @param options.sizes - Whether Rules 2 and 3 apply at this viewport.
 * @returns One line per control that breaks a rule.
 */
export const ruleViolations = (report: ProbeReport, { sizes = true }: { readonly sizes?: boolean } = {}): string[] => {
  const problems: string[] = [];
  const minTarget = minTargetAt(report.viewport.width);
  for (const control of report.controls.filter((candidate) => !isUnchecked(candidate))) {
    const { drawn, hit } = control;
    /* A disabled control takes no tap (E): Rule 1's size and Rule 2 do not hold it to a target it does not offer. */
    if (!control.disabled && (hit.width < minTarget - 0.5 || hit.height < minTarget - 0.5)) {
      const tiled = report.controls.some(
        (other) =>
          other !== control &&
          Math.abs(other.hit.left - (hit.left + hit.width)) <= 0.5 + Number.EPSILON &&
          Math.abs(other.drawn.top - drawn.top) <= 0.5,
      );
      if (!tiled) {
        problems.push(`Rule 1 "${control.name}": hit box ${hit.width}×${hit.height}`);
      }
    }
    /* Rule 11 (OP25, OP40): a list-row control (inside a list item or a menu row) may draw the 40px row, when its hit
       area reaches the 44px row pitch. Every other control draws 44, 36 or 24. */
    const isListRow = control.listRow && Math.abs(drawn.height - 40) <= 0.5 && hit.height >= 44 - 0.5;
    if (
      sizes &&
      !control.disabled &&
      !isListRow &&
      ![44, 36, 24].some((size) => Math.abs((control.trackHeight ?? drawn.height) - size) <= 0.5)
    ) {
      problems.push(`Rule 2 "${control.name}": drawn ${drawn.height}px high`);
    }
    /* Chromium serializes a computed `corner-shape: round` as `superellipse(1)`. */
    const isRound = control.cornerShape === 'round' || control.cornerShape === 'superellipse(1)';
    if (sizes && Number.parseFloat(control.radius) >= drawn.height / 2 - 0.5 && !isRound) {
      problems.push(`Rule 3 "${control.name}": full radius without corner-shape: round`);
    }
    if (!control.disabled && !control.edgesReach.every(Boolean)) {
      problems.push(`Rule 1 "${control.name}": a tap inside its drawn box reaches another control`);
    }
  }
  return problems;
};
