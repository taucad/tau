import { readSoftKeyboardFrame } from '@taucad/ui/hooks/use-visual-viewport';
import type { SoftKeyboardFrame } from '@taucad/ui/hooks/use-visual-viewport';

/*
 * The viewport probe's readings (mobile screen real estate blueprint, "The probe"). Every number is read from the
 * live document: the probe elements the page draws carry `data-probe`, and the shell's own elements are found by
 * their `data-slot`.
 */

/** The root-height candidates the probe can try, each appended as one `<style>` (blueprint, "Candidates"). */
export const candidateStyles = {
  none: undefined,
  'C-A': 'html { min-height: min(100lvh, calc(100% + env(safe-area-inset-top))) }',
  'C-B': 'html, body { min-height: 100lvh }',
  /* Does Safari paint in-flow content below the dynamic viewport, under its floating toolbar, without a scroll? The
     stripes start at 100dvh and run 160px further. */
  'C-E':
    "html::after { content: ''; position: absolute; inset-inline: 0; top: 100dvh; height: 160px; background: repeating-linear-gradient(45deg, #e11d48 0 12px, #fde047 12px 24px) }",
} as const satisfies Record<string, string | undefined>;

/** One of {@link candidateStyles}' keys. */
export type Candidate = keyof typeof candidateStyles;

/** The candidates in the order the page offers them. */
export const candidates = Object.keys(candidateStyles) as Candidate[];

/** The plain bottom inset. */
export const insetBottom = 'env(safe-area-inset-bottom, 0px)';

/** The bottom inset less what the browser keeps below the dynamic viewport (Finding 4, WP5). */
export const creditedInsetBottom = 'max(0px, calc(env(safe-area-inset-bottom, 0px) - (100lvh - 100dvh)))';

/** An `env()` fallback that no device reports, so reading it back means the variable is unsupported. */
const unsupportedSentinel = 9999;

/** A box from `getBoundingClientRect()`, rounded to 0.01px. */
export type ProbeBox = {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
};

/** Every number the probe prints and copies. */
export type ProbeReading = {
  readonly numbers: {
    readonly userAgent: string;
    readonly navigatorStandalone: boolean | undefined;
    readonly displayMode: Readonly<Record<'browser' | 'standalone' | 'fullscreen' | 'minimal-ui', boolean>>;
    readonly screen: { readonly width: number; readonly height: number };
    readonly innerWidth: number;
    readonly innerHeight: number;
    readonly outerHeight: number;
    readonly clientHeight: number;
    readonly scrollHeight: number;
    readonly scrollY: number;
    readonly visualViewport:
      | { readonly height: number; readonly offsetTop: number; readonly scale: number }
      | undefined;
  };
  readonly units: { readonly vh: number; readonly svh: number; readonly dvh: number; readonly lvh: number };
  readonly insets: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
    /** `env(safe-area-max-inset-bottom, 9999px)`; `unsupported` where the fallback came back. */
    readonly maxBottom: number | 'unsupported';
    /** {@link creditedInsetBottom}, the bottom inset with the browser's credit. */
    readonly creditedBottom: number;
  };
  readonly boxes: Readonly<Record<string, ProbeBox | undefined>>;
  readonly realSurfaces: {
    readonly tabBarPaddingBottom: number | undefined;
    readonly drawerPaddingBottom: number | undefined;
    readonly composerDockPaddingBottom: number | undefined;
  };
  readonly keyboard: {
    readonly softKeyboardFrame: SoftKeyboardFrame | undefined;
    /** `innerHeight − visualViewport.height`; Tau reads 120px or more as a keyboard (G5). */
    readonly layoutMinusVisual: number | undefined;
  };
};

const round = (value: number): number => Math.round(value * 100) / 100;

const pixels = (value: string): number => round(Number.parseFloat(value) || 0);

const readBox = (element: Element | undefined): ProbeBox | undefined => {
  if (!element) {
    return undefined;
  }
  const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
  return {
    top: round(top),
    bottom: round(bottom),
    left: round(left),
    right: round(right),
    width: round(width),
    height: round(height),
  };
};

const matches = (query: string): boolean => globalThis.matchMedia(query).matches;

/** The element marked `data-probe=<name>`, or `undefined`. */
const findProbe = (document: Document, name: string): HTMLElement | undefined =>
  document.querySelector<HTMLElement>(`[data-probe="${name}"]`) ?? undefined;

/** A computed padding, in px. */
const padding = (element: Element | undefined, side: 'Top' | 'Right' | 'Bottom' | 'Left'): number =>
  element ? pixels(getComputedStyle(element)[`padding${side}`]) : 0;

const readNumbers = (document: Document): ProbeReading['numbers'] => {
  const viewport = globalThis.visualViewport;
  return {
    userAgent: navigator.userAgent,
    navigatorStandalone: (navigator as Navigator & { readonly standalone?: boolean }).standalone,
    displayMode: {
      browser: matches('(display-mode: browser)'),
      standalone: matches('(display-mode: standalone)'),
      fullscreen: matches('(display-mode: fullscreen)'),
      'minimal-ui': matches('(display-mode: minimal-ui)'),
    },
    screen: { width: screen.width, height: screen.height },
    innerWidth: globalThis.innerWidth,
    innerHeight: globalThis.innerHeight,
    outerHeight: globalThis.outerHeight,
    clientHeight: document.documentElement.clientHeight,
    scrollHeight: document.documentElement.scrollHeight,
    scrollY: round(globalThis.scrollY),
    visualViewport: viewport
      ? { height: round(viewport.height), offsetTop: round(viewport.offsetTop), scale: round(viewport.scale) }
      : undefined,
  };
};

const readInsets = (document: Document): ProbeReading['insets'] => {
  const insets = findProbe(document, 'insets');
  const maxBottom = padding(findProbe(document, 'max-inset-bottom'), 'Bottom');
  return {
    top: padding(insets, 'Top'),
    right: padding(insets, 'Right'),
    bottom: padding(insets, 'Bottom'),
    left: padding(insets, 'Left'),
    maxBottom: maxBottom === unsupportedSentinel ? 'unsupported' : maxBottom,
    creditedBottom: padding(findProbe(document, 'credited-inset-bottom'), 'Bottom'),
  };
};

/**
 * Read every number from the live document.
 *
 * @param document - The document that holds the probe elements.
 * @returns The reading.
 */
export function readProbe(document: Document): ProbeReading {
  const height = (name: string): number => round(findProbe(document, name)?.getBoundingClientRect().height ?? 0);
  const sidebarInset = document.querySelector('[data-slot=sidebar-inset]') ?? undefined;
  const tabBar = findProbe(document, 'tab-bar');
  const composerDock = findProbe(document, 'composer-dock');
  const drawer = composerDock?.closest('[data-slot=drawer-content]') ?? undefined;
  const viewport = globalThis.visualViewport;

  return {
    numbers: readNumbers(document),
    units: { vh: height('vh'), svh: height('svh'), dvh: height('dvh'), lvh: height('lvh') },
    insets: readInsets(document),
    boxes: {
      html: readBox(document.documentElement),
      body: readBox(document.body),
      applicationShell: readBox(document.querySelector('[data-slot=application-shell]') ?? undefined),
      sidebarInset: readBox(sidebarInset),
      pageSection: readBox(sidebarInset?.querySelector(':scope > section') ?? undefined),
      fixedInset: readBox(findProbe(document, 'fixed-inset')),
      fixedBottomBar: readBox(findProbe(document, 'fixed-bottom-bar')),
      tabBar: readBox(tabBar),
      drawer: readBox(drawer),
      composerDock: readBox(composerDock),
    },
    realSurfaces: {
      tabBarPaddingBottom: tabBar ? padding(tabBar, 'Bottom') : undefined,
      drawerPaddingBottom: drawer ? padding(drawer, 'Bottom') : undefined,
      composerDockPaddingBottom: composerDock ? padding(composerDock, 'Bottom') : undefined,
    },
    keyboard: {
      softKeyboardFrame: readSoftKeyboardFrame(),
      layoutMinusVisual: viewport ? round(globalThis.innerHeight - viewport.height) : undefined,
    },
  };
}

/**
 * Format a box for a 390px-wide screen.
 *
 * @param box - The box, or `undefined` when its element is absent.
 * @returns `top–bottom (height) × width`, or a dash.
 */
export const formatBox = (box: ProbeBox | undefined): string =>
  box ? `${box.top}–${box.bottom} (h ${box.height}) w ${box.width}` : '—';
