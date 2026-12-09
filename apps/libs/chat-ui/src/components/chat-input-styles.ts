/** Balanced vertical insets for user-authored history messages. */
export const chatUserMessagePaddingClassName = 'py-3';

/** The toolbar's bottom inset matches its horizontal inset around the circular send control. */
export const chatComposerPaddingClassName = 'pt-3 pb-2';

/** User messages retain the composer's plain-text line height and wrapping. */
export const chatInputTextClassName = 'text-sm leading-5 wrap-break-word whitespace-pre-wrap text-foreground';

/** The tray owns separators between whichever adornment sections actually render. */
export const chatComposerTrayClassName =
  'mx-2 -mb-3 flex flex-col divide-y divide-border rounded-t-2xl border border-b-0 border-border/60 bg-muted/20 pb-3 empty:hidden';

/** Header glyphs share the queue's size-6 icon columns and centered row geometry. */
export const chatComposerTrayHeaderClassName =
  'relative flex h-auto min-h-8 w-full min-w-0 items-center justify-start gap-2 rounded-none px-2 py-1 text-left font-normal group-first/tray-section:rounded-t-2xl hover:bg-accent/50 hover:text-foreground focus-visible:z-10 [&>svg]:mx-1.25';

/*
 * The composer's shape, shared by the rich composer and the native stand-in Home serves before the
 * rich composer's chunk arrives (R2). Both draw the same box from these strings, so the swap
 * between them changes nothing on screen. This module has no imports, so a route can carry it
 * without carrying the editor.
 */

/**
 * A composer docked at a phone's screen bottom (the chat drawer, the Chat tab): Claude's spacing (OP73, measured on
 * Claude screen 29) of 16 px at the sides and 8 px above and below the box, and a full-width 1 px hairline across its
 * top in the header divider's token (OP73 addendum). It adds no safe area: the docked drawer's stand adds it once
 * (R3-1). From `md` up the caller's own layout applies.
 */
export const chatComposerDockClassName = 'max-md:border-t max-md:border-border max-md:px-4 max-md:pt-2 max-md:pb-2';

/** The + trigger's name, its tooltip and the menu's title, as Claude's (OP32). */
export const chatComposerAddMenuTitle = 'Add context';

/** What an empty main composer says; the editor's accessible name too. */
export const chatComposerPlaceholder = 'Ask Tau to build anything...';

/**
 * The composer width, in CSS pixels, from which a composer is `wide`. Below it, it is `compact`, and a collapsible
 * composer may rest as one row (`composer-compact:` in `@taucad/ui/styles/tokens.css`).
 */
export const chatComposerWideWidth = 768;

/** A composer's width class, published as `data-composer-width` by the layout that places it. */
export type ChatComposerWidthTier = 'compact' | 'wide';

/**
 * The width class of a composer this wide. A divider resizes the chat lane and its composer at pointer rate, and in
 * WebKit a query container restyles its whole subtree at every such step, so the composer is no query container
 * (editor layout performance, R2 and I3). The layout that places the composer publishes this tier as the
 * `data-composer-width` attribute instead, from widths it already knows; the `composer-compact:` variant reads the
 * nearest one, as `composer-compact:` read the composer's own width.
 *
 * @param width - The composer's width in CSS pixels.
 * @returns `compact` below {@link chatComposerWideWidth}, otherwise `wide`.
 */
export const chatComposerWidthTier = (width: number): ChatComposerWidthTier =>
  width < chatComposerWideWidth ? 'compact' : 'wide';

/**
 * The positioning context around the composer box (the beam overlay's). It is no query container (R2, I3). A column
 * that may shrink: where its host has less height than the composer wants (a phone sheet at half), the box takes what
 * there is rather than running past the screen's bottom.
 */
export const chatComposerShellClassName = 'relative flex min-h-0 w-full flex-col';

/** The composer box: border, padding, background and shadow. Its corners are the caller's (F19). */
export const chatComposerFrameClassName = `group/chat-textarea relative flex min-h-0 w-full flex-col border border-border/60 bg-background ${chatComposerPaddingClassName} cursor-text overflow-hidden shadow-sm`;

/**
 * What a draft carries above its words: its attachment rail and its comments. One scrolling region, so a short
 * composer scrolls them and never pushes the bar off its box. It and the editor give up height in proportion to what
 * each holds; the bar gives up none.
 */
export const chatComposerContextClassName = 'min-h-0 shrink scroll-shadows-y overflow-y-auto overscroll-contain';

/** The scrolling area that holds the editor: never under one line, however short the composer. */
export const chatComposerEditorAreaClassName = 'max-h-48 min-h-6 min-w-0 overflow-y-auto overscroll-contain';

/** The main composer's editor area stops growing at 30% of its container's height. */
export const chatComposerMainEditorAreaClassName = 'max-h-[min(12rem,30cqh)]';

/** The editor's text box: one line plus its bottom inset, and 16px text under touch, since iOS zooms into anything smaller. */
export const chatComposerEditorTextClassName = `w-full min-h-6 px-3 pb-3 ${chatInputTextClassName} pointer-coarse:text-base pointer-coarse:leading-6`;

/**
 * The Button props a composer control is drawn with (Mobile UI Policy, Rules 2–4 and 10). `surface='card'` gives the
 * look per device: under a coarse pointer the stand-in fill (`bg-muted`, no border, a `--control-edge` border where the
 * theme needs it) and 36 px at phone width; under a fine pointer the ghost row, filled on hover. `grow='touch'` draws a
 * touch tablet's controls 36 px too, as tall as the phone's (OP23, D15): the one size here a pointer moves.
 */
type ChatComposerControlProps = {
  readonly variant: 'ghost' | 'inverse' | 'outline';
  readonly size: 'dense' | 'icon-dense';
  readonly shape: 'round';
  readonly surface: 'card';
  readonly grow: 'touch';
  readonly className: string;
};

/** The muted text a composer control rests in, until hover or a coarse pointer's fill. */
export const chatComposerMutedToneClassName = 'font-normal text-muted-foreground hover:text-foreground';

/** A text pill in the composer (dictation's expanded microphone, a skills retry). */
export const chatComposerPillProps: ChatComposerControlProps = {
  variant: 'ghost',
  size: 'dense',
  shape: 'round',
  surface: 'card',
  grow: 'touch',
  className: chatComposerMutedToneClassName,
};

/** A round icon control in the composer: +, the microphone and dictation's cancel. */
export const chatComposerCircleProps: ChatComposerControlProps = {
  variant: 'ghost',
  size: 'icon-dense',
  shape: 'round',
  surface: 'card',
  grow: 'touch',
  className: `shrink-0 ${chatComposerMutedToneClassName}`,
};

/** The + trigger, "Add context" (OP32): the composer's circle. */
export const chatComposerAddTriggerProps: ChatComposerControlProps = chatComposerCircleProps;

/** The model pill (OP4): the model's name, its effort muted after it; right after the + (OP24). */
export const chatComposerModelPillProps: ChatComposerControlProps = {
  variant: 'ghost',
  size: 'dense',
  shape: 'round',
  surface: 'card',
  grow: 'touch',
  className: 'max-w-64 min-w-0 shrink gap-1 font-normal text-foreground',
};

/** Send, Stop and a reply's send: solid `bg-foreground` at every width (C9, D6). */
export const chatComposerSendProps: ChatComposerControlProps = {
  variant: 'inverse',
  size: 'icon-dense',
  shape: 'round',
  surface: 'card',
  grow: 'touch',
  className: 'shrink-0',
};

/** Resume: Send's fill as a labelled capsule, as tall as Send on a touch tablet but as wide as its label. */
export const chatComposerResumeProps: ChatComposerControlProps = {
  ...chatComposerSendProps,
  size: 'dense',
  className: 'shrink-0',
};

/** Dictation's expanded microphone: outlined, borderless under a coarse pointer outside the themes that need an edge (T30). */
export const chatComposerDictationStopProps: ChatComposerControlProps = {
  variant: 'outline',
  size: 'dense',
  shape: 'round',
  surface: 'card',
  grow: 'touch',
  className: chatComposerMutedToneClassName,
};

/** A collapsible composer animates these between its one-row rest and its full layout. */
export const chatComposerCollapseTransitionClassName =
  'transition-[padding,margin,border-radius,corner-shape,opacity,visibility] duration-200 ease-out motion-reduce:transition-none';

/** The bar, risen onto the editor's line in a collapsed composer; taps between its controls reach the editor. */
const collapsedBarClassName = `${chatComposerCollapseTransitionClassName} composer-compact:group-data-[collapsed]/chat-textarea:-mt-6.5 pointer-coarse:composer-compact:group-data-[collapsed]/chat-textarea:-mt-7.5 composer-compact:group-data-[collapsed]/chat-textarea:pointer-events-none`;

/**
 * The composer's one bar (D6): [+][model pill] at the start and [microphone][Send] at the end, `justify-between`, so
 * the clusters can never overlap (F4). Every cluster sits 8 px apart at every width and pointer (OP23), and its
 * controls' hit areas reach half the gap along it and 8 px across it, so they tile at 44 px without overlapping. It
 * never shrinks: Send stays whole in a composer with less height than its draft wants.
 */
export const chatComposerBarClassName = `group/bar flex shrink-0 items-center justify-between touch-gap-2 px-2 ${collapsedBarClassName}`;

/** The bar's start cluster: +, then the model pill (OP24). */
export const chatComposerBarLeftClassName =
  'pointer-events-auto flex min-w-0 flex-row items-center touch-gap-2 touch-reach-y-2';

/** The bar's end cluster: the context meter, the microphone and Send. */
export const chatComposerBarRightClassName =
  'pointer-events-auto flex shrink-0 flex-row items-center touch-gap-2 touch-reach-y-2';

/** Controls a collapsed composer hides: every one but +, dictation and Send. It is a bar of its own (`touch-gap-2`). */
export const chatComposerCollapsibleControlsClassName = `${chatComposerCollapseTransitionClassName} flex min-w-0 flex-row items-center touch-gap-2 touch-reach-y-2 empty:hidden composer-compact:group-data-[collapsed]/chat-textarea:invisible composer-compact:group-data-[collapsed]/chat-textarea:opacity-0`;
