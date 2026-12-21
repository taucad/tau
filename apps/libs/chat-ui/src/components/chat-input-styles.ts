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
 * A composer docked at a phone's screen bottom (the chat drawer, the Chat tab): 20 px at the sides and 8 px above its
 * box, as the floating tab bar's inset, and a full-width 1 px hairline across its top in the header divider's token
 * (OP73 addendum). It adds nothing below its box: the docked chat pane stands on `--nav-gap`, so the box rests where the
 * tab bar would (operator, 2026-12-10). With the keyboard open the drawer stands on the keyboard and the box keeps 8 px
 * above it. From `md` up the caller's own layout applies.
 */
export const chatComposerDockClassName =
  'max-md:border-t max-md:border-border max-md:px-5 max-md:pt-2 max-md:pb-0 max-md:in-data-[keyboard=open]:pb-2';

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

/*
 * The served composer box's one-row rest on a phone (`data-composer-rest`, the workspace frame's): the box tests its own
 * input, empty and unfocused (`composer-collapsed:`, a subject `:has()`), and sets these properties; each part reads
 * its own with its resting value in the served box as the fallback. A `:has()` on the box that styled its parts would
 * restyle the box's subtree on every mutation inside it in Chromium (app styling performance, S1 and I7). The rich
 * composer's parts are never in such a box, so they read nothing and keep `in-composer-collapsed:`.
 */

/** The served box at rest: the values its parts read, those of `in-composer-collapsed:` below. */
export const chatComposerRestBoxClassName =
  'composer-collapsed:[--composer-rest-bar-rise:calc(var(--spacing)*-6.5)] pointer-coarse:composer-collapsed:[--composer-rest-bar-rise:calc(var(--spacing)*-7.5)] pointer-coarse:composer-collapsed:[--composer-rest-bar-inset:calc(var(--spacing)*1.25)] composer-collapsed:[--composer-rest-bar-pointer-events:none] composer-collapsed:[--composer-rest-visibility:hidden] composer-collapsed:[--composer-rest-opacity:0] composer-collapsed:[--composer-rest-input-inset:calc(var(--spacing)*7)] pointer-coarse:composer-collapsed:[--composer-rest-input-inset:calc(var(--spacing)*10.25)] composer-collapsed:[--composer-rest-input-max-height:calc(var(--spacing)*6)] composer-collapsed:[--composer-rest-overflow:hidden] composer-collapsed:[--composer-rest-text-inset:0px] composer-collapsed:[--composer-rest-line-height:calc(var(--spacing)*6)]';

/** The served bar's rise, inset and pass-through at rest; at work its `mt-auto`, `px-2` and inherited pointer events. */
const restBarClassName =
  '[[data-composer-rest]_&]:[margin-top:var(--composer-rest-bar-rise,auto)] [[data-composer-rest]_&]:[padding-inline:var(--composer-rest-bar-inset,calc(var(--spacing)*2))] [[data-composer-rest]_&]:[pointer-events:var(--composer-rest-bar-pointer-events,inherit)]';

/** The served collapsible controls, hidden at rest. */
const restCollapsibleClassName =
  '[[data-composer-rest]_&]:[visibility:var(--composer-rest-visibility,inherit)] [[data-composer-rest]_&]:[opacity:var(--composer-rest-opacity,1)]';

/** The served input's area at rest; at work the main editor area's (no inset, `max-h-[min(12rem,30cqh)]`, `overflow-y-auto`). */
const restEditorAreaClassName =
  '[[data-composer-rest]_&]:[padding-inline:var(--composer-rest-input-inset,0px)] [[data-composer-rest]_&]:[max-height:var(--composer-rest-input-max-height,min(12rem,30cqh))] [[data-composer-rest]_&]:[overflow:var(--composer-rest-overflow,visible_auto)]';

/** The served input's text at rest; at work the editor text's (`pb-3`, `leading-5`, `leading-6` under touch). */
const restEditorTextClassName =
  '[[data-composer-rest]_&]:[overflow:var(--composer-rest-overflow,auto)] [[data-composer-rest]_&]:[padding-bottom:var(--composer-rest-text-inset,calc(var(--spacing)*3))] [[data-composer-rest]_&]:[line-height:var(--composer-rest-line-height,calc(var(--spacing)*5))] pointer-coarse:[[data-composer-rest]_&]:[line-height:var(--composer-rest-line-height,calc(var(--spacing)*6))]';

/**
 * The bar, risen onto the editor's line in a collapsed composer; taps between its controls reach the editor. Under a
 * coarse pointer + and Send sit 5 px from the capsule's ends as from its top and bottom, so each is concentric with
 * the capsule's rounded end (operator, 2026-12-10).
 */
const collapsedBarClassName = `${chatComposerCollapseTransitionClassName} in-composer-collapsed:-mt-6.5 pointer-coarse:in-composer-collapsed:-mt-7.5 pointer-coarse:in-composer-collapsed:px-1.25 in-composer-collapsed:pointer-events-none ${restBarClassName}`;

/**
 * The composer's one bar (D6): [+][model pill] at the start and [microphone][Send] at the end, `justify-between`, so
 * the clusters can never overlap (F4). Every cluster sits 8 px apart (OP23), but for the start cluster under a fine
 * pointer, and its controls' hit areas reach half the gap along it and 8 px across it, so they tile at 44 px without
 * overlapping. It never shrinks: Send stays whole in a composer with less height than its draft wants.
 */
export const chatComposerBarClassName = `group/bar flex shrink-0 items-center justify-between touch-gap-2 px-2 ${collapsedBarClassName}`;

/**
 * The bar's start cluster: +, then the model pill (OP24). Under a fine pointer both are ghosts at rest, so their own
 * insets already space the glyphs and any gap between the boxes reads as too much; under a coarse pointer their fills
 * show and stand 8 px apart.
 */
export const chatComposerBarLeftClassName =
  'pointer-events-auto flex min-w-0 flex-row items-center touch-gap-2 pointer-fine:touch-gap-0 touch-reach-y-2';

/** The bar's end cluster: the context meter, the microphone and Send. */
export const chatComposerBarRightClassName =
  'pointer-events-auto flex shrink-0 flex-row items-center touch-gap-2 touch-reach-y-2';

/** Controls a collapsed composer hides: every one but +, dictation and Send. It is a bar of its own (`touch-gap-2`). */
export const chatComposerCollapsibleControlsClassName = `${chatComposerCollapseTransitionClassName} flex min-w-0 flex-row items-center touch-gap-2 touch-reach-y-2 empty:hidden in-composer-collapsed:invisible in-composer-collapsed:opacity-0 ${restCollapsibleClassName}`;

/*
 * The one-row rest (`composer-collapsed:`), shared by the rich composer and the workspace frame's served composer, so
 * the frame's row is the live row: the placeholder, + and Send land where the live composer draws them.
 */

/**
 * The collapsed composer box. Under a coarse pointer it is the tab bar's form at rest (operator, 2026-12-10): a 48 px
 * capsule, border included, whose 36 px controls sit 5 px inside it, the editor's 24 px line centred on them. A finite
 * radius interpolates without pill clamping.
 */
export const chatComposerCollapsedBoxClassName = `${chatComposerCollapseTransitionClassName} [corner-shape:superellipse(1.5)] composer-collapsed:rounded-[calc(var(--spacing)*5.5+1px)] composer-collapsed:[corner-shape:round] composer-collapsed:pt-2.5 pointer-coarse:composer-collapsed:rounded-[calc(var(--spacing)*6)] pointer-coarse:composer-collapsed:pt-2.75 pointer-coarse:composer-collapsed:pb-1.25`;

/**
 * The collapsed editor area: one 24 px line between + and the end cluster. Under a coarse pointer it clears the 36 px
 * controls and the gap after them, so a tap at the editor's edge reaches the editor, not + (see
 * {@link chatComposerBarClassName}).
 */
export const chatComposerCollapsedEditorAreaClassName = `${chatComposerCollapseTransitionClassName} in-composer-collapsed:pl-7 pointer-coarse:in-composer-collapsed:pl-10.25 in-composer-collapsed:max-h-6 in-composer-collapsed:overflow-hidden ${restEditorAreaClassName}`;

/** The collapsed editor area's end inset beside Send alone. */
export const chatComposerCollapsedEditorEndClassName =
  'in-composer-collapsed:pr-7 pointer-coarse:in-composer-collapsed:pr-10.25';

/** The collapsed editor area's end inset beside dictation and Send (two 36 px controls 8 px apart under touch). */
export const chatComposerCollapsedEditorEndWithDictationClassName =
  'in-composer-collapsed:pr-15 pointer-coarse:in-composer-collapsed:pr-21.25';

/** The collapsed editor's text: the 24 px line with no bottom inset, under fine and coarse pointers alike. */
export const chatComposerCollapsedEditorTextClassName = `${chatComposerCollapseTransitionClassName} in-composer-collapsed:overflow-hidden in-composer-collapsed:pb-0 in-composer-collapsed:leading-6 ${restEditorTextClassName}`;
