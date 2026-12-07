---
title: 'UI Policy'
description: 'Design system entry point: principles, token architecture, typography, spacing, motion, and component composition for all Tau UI surfaces.'
status: active
created: '2026-03-14'
updated: '2026-12-02'
related:
  - docs/policy/color-policy.md
  - docs/policy/diagram-policy.md
  - docs/policy/accessibility-policy.md
  - docs/policy/mobile-ui-policy.md
  - docs/policy/rendering-pipeline-policy.md
  - docs/policy/rendering-policy.md
  - docs/policy/react-policy.md
  - docs/research/billing-redesign-blueprint.md
---

# UI Policy

Internal reference for visual design decisions across all Tau UI surfaces. This is the parent entry point for the design system — it establishes principles and cross-references child policies for domain-specific rules.

## Rationale

Tau's UI spans a CAD editor, documentation site, auth flows, and embeddable components. Without codified visual rules, each surface drifts toward ad-hoc styling decisions. AI agents need explicit rules — not taste — to produce consistent, high-quality UI. This policy provides the constraints that make consistency automatic.

## 1. Design Principles

Five principles govern all visual decisions. When rules conflict, earlier principles take precedence.

### 1.1 Clarity Over Decoration

Every visual element earns its presence. No gratuitous chrome, shadows, or borders. Whitespace is a structural tool, not empty space. Information density is achieved through visual hierarchy, not reduction.

**Why**: Premium products communicate competence through restraint. Strategic whitespace increases perceived quality.

### 1.2 Consistency Through Tokens

Use semantic design tokens for all visual properties. Components never contain raw color values, hardcoded sizes, or magic numbers. Define raw `oklch()` color tokens in their owning stylesheet (Section 2).

**Why**: Tokens create a single source of truth. When the primary hue changes, every surface updates automatically.

### 1.3 Restraint in Color

Muted palettes for UI chrome. Reserve vibrancy for actionable elements (buttons, links), status indicators (success, error), and data visualization. Background surfaces use near-zero chroma.

**Why**: Saturated UI chrome competes with content. A CAD platform must keep geometry as the visual focus.

### 1.4 Accessibility by Default

WCAG 2.2 AA is the minimum bar. All contrast ratios must be met without opt-in effort. Semantic HTML and ARIA attributes are the primary interface for both users and tests. See [Accessibility Policy](accessibility-policy.md) for full rules.

### 1.5 Dark Mode Parity

Both light and dark modes are first-class. Dark mode uses lightness inversion of the shared `--l-*` scale — never separately authored color palettes. See [Color Policy](color-policy.md) for the inversion mechanics.

## 2. Token Architecture

Three-tier model. Components reference semantic tokens, semantics reference primitives. Never skip tiers.

Shared tokens live in `packages/ui/src/styles/tokens.css`, exported as `@taucad/ui/styles/tokens.css`. The app imports that stylesheet in `apps/ui/app/styles/global.css` and adds app-specific tokens there.

| Tier          | Location                                                                          | Example                                                       | Purpose                                             |
| ------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------- |
| **Primitive** | Shared `tokens.css` `:root`                                                       | `--l-base`, `--hue-primary`, `--c-primary`                    | Raw values: lightness levels, hue angles, chroma    |
| **Semantic**  | Shared `tokens.css` `:root`                                                       | `--primary`, `--muted-foreground`, `--border`                 | Purpose-named tokens consumed by Tailwind utilities |
| **Component** | Shared `tokens.css` for reusable tokens; app `global.css` for app-specific tokens | Shared `--chart-1`; app `--diagram-node`, `--scrollbar-thumb` | Scoped tokens for specific UI features              |

Tailwind v4 `@theme inline` in the shared stylesheet maps semantic tokens to utility classes (`bg-primary`, `text-muted-foreground`); the app stylesheet adds mappings for its own tokens. Components use these classes via `cn()`.

### When to Create a New Token

| Situation                                           | Action                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| New semantic purpose not covered by existing tokens | Add to the shared stylesheet with light + dark values                                                         |
| New component with unique color needs               | Create `--component-*` tokens in the shared stylesheet when reusable, or the app stylesheet when app-specific |
| One-off color for a single element                  | Use an existing semantic token with an opacity modifier                                                       |
| Three.js scene colors, WebGL materials              | Use constants in a `*.constants.ts` file — not CSS tokens                                                     |

## 3. Typography

Geist Sans for UI text. Geist Mono for code, terminals, and numeric data. Product UI uses three weights: 400 for text; 500 for the `display` and `page` headings, labels and controls; 600 for headings of 24px and below, object names and metric values. `font-light` and `font-bold` are not part of the scale; rendered Markdown keeps its own.

| Element           | Size               | Weight  | Line-height                              | Letter-spacing    |
| ----------------- | ------------------ | ------- | ---------------------------------------- | ----------------- |
| Body (prose)      | 16px (`text-base`) | 400     | 24px in product UI; 28px in docs `prose` | 0                 |
| Body (dense UI)   | 14px (`text-sm`)   | 400     | 20px                                     | 0                 |
| Code              | 14px (`text-sm`)   | 400     | 1.7                                      | 0                 |
| Metadata/captions | 12px (`text-xs`)   | 400-500 | 16px                                     | 0                 |
| Metric value      | 24px (`text-2xl`)  | 600     | 32px                                     | 0, `tabular-nums` |
| Diagram labels    | 14-16px            | 500     | 1.3                                      | 0                 |
| Tabular data      | 14px               | 400     | 1.4                                      | 0, `tabular-nums` |

**Minimum text size**: 12px. Two exceptions:

- Icon labels in constrained spaces (e.g., file format badges at 9.5px), which must have a `title` attribute for accessibility.
- The sidebar project title, the group label over its chats: `--text-group-label`, 11.5/16 at weight 600 in `muted-foreground` (14/20 on a phone), turning `foreground` when its row is selected. Its contrast stays at least 4.5:1 in every theme. The operator chose the size on 2026-12-07 to match Claude's sidebar group labels (about 0.82 of the 14 px row text); no other text uses the token.

### Headings

Render every heading through `Heading` (`@taucad/ui/components/heading`) or a title slot that composes `headingVariants`. `level` is the outline and picks the element; `variant` is the role and picks the look. Choose the level from the document outline (one `h1` per route, each nested heading one level below the heading that owns its region) and the variant from the table. Never pick a level for its size, and never put size, weight, line-height or tracking utilities on a heading or a title slot.

| Role (`variant`)  | Use and owner                                                                                                 | Size / line-height                        | Weight | Letter-spacing |
| ----------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------ | -------------- |
| `display`         | The one hero line of the start surface (`routes/_index` only)                                                 | 30 / 36px, 48 / 48px from `md`            | 500    | -0.025em       |
| `page`            | The page title (`PageHeader` only)                                                                            | 36 / 39.6px (`text-4xl`, `leading-[1.1]`) | 500    | -0.025em       |
| `section`         | A section of a page (`SectionHeader`)                                                                         | 24 / 32px (`text-2xl`)                    | 600    | -0.025em       |
| `title`           | A dialog, a gate screen or a standalone card (`DialogTitle`, `AlertDialogTitle`, `CardTitle variant='title'`) | 18 / 28px (`text-lg`)                     | 600    | 0              |
| `item`            | The name of an object in a card, row or drawer (`CardTitle`, `DrawerTitle`, `SheetTitle`)                     | 16 / 24px (`text-base`)                   | 600    | 0              |
| `label`           | A group or pane heading in dense UI (`CardTitle variant='label'`)                                             | 14 / 20px (`text-sm`)                     | 500    | 0              |
| `overline`        | A quiet label over a short group                                                                              | 12 / 16px (`text-xs`)                     | 500    | 0              |
| Empty-state title | `PanelEmptyState`                                                                                             | 16 / 24px (`text-base`)                   | 500    | 0              |

A title slot that sets `leading-none` (`DialogTitle`, `CardTitle`) keeps the role's size and weight and renders one line at the font size. A heading never renders larger than the page's `h1` at any breakpoint. Marketing and docs display headings keep their own scale ([DESIGN](design-policy.md) Typography).

**Why**: the same role rendered at three sizes and two weights across pages because each site wrote its own utilities, and levels were picked for their default size, which broke the outline.

CORRECT:

```tsx
<Heading level={3} variant='label'>
  Materials
</Heading>
```

INCORRECT:

```tsx
<h3 className='text-sm font-semibold'>Materials</h3>
<Heading level={2} variant='item' className='text-xl' />
```

**Enforced by**: `tau-lint/no-raw-heading-type` (error): size, weight, line-height and tracking utilities on `h1`–`h6`, `Heading` and the title slots, and the `page` and `display` variants outside their owners.

### Editable text on a touch screen

Every field a person types into renders its text at 16px or more on a coarse pointer. iOS Safari zooms the page when a field under 16px takes focus and leaves it zoomed after, so the layout spills past the screen edge. Never stop the zoom with `maximum-scale` or `user-scalable=no` in the viewport, which also blocks the reader's own pinch zoom on Android (WCAG 1.4.4).

The size is owned in three layers, so no field depends on its author remembering it:

1. **The primitives own it.** `Input` and `Textarea` from `@taucad/ui` set `pointer-coarse:text-base` beside their desktop size. A typed field is one of them; style it through `className`, never by lowering the coarse size.
2. **Raw fields are technical exceptions.** A raw `<textarea>` or text-taking `<input>` exists only inside the primitives themselves or where no primitive can render for a technical reason, such as the composer served before any bundle loads. An inline editor that needs a different look gets a variant on `Input`, not a raw field. Each exception is a `textFields` entry with its reason in the project's `raw-ui-element.ceiling.json` (§5, [Shared components are mandatory](#shared-components-are-mandatory)), never a disable comment, and still sets `pointer-coarse:text-base`.
3. **A floor catches inheritance.** `@taucad/ui/styles/base.css` sets every typed field and editable region to at least 16px on a coarse pointer, so a field with no size class of its own never inherits a small one.

**Why**: a comment pin's hand-built textarea at `text-sm` zoomed the page on an iPhone and pushed its card's buttons off screen (2026-11-29).

CORRECT:

```tsx
<Textarea className='resize-none p-2' />
```

INCORRECT:

```tsx
<textarea className='p-2 text-sm' />
<Input className='pointer-coarse:text-sm' />
```

**Enforced by**: `tau-lint/no-raw-text-field` (error): a raw `<textarea>` or text-taking `<input>` outside the primitives (`packages/ui/src/components/**`, `apps/libs/ui-kit/src/components/**`) whose file has no matching `textFields` count in its project's `raw-ui-element.ceiling.json`, and every disable comment naming the rule. `tau-lint/require-coarse-pointer-field-text` (error): a raw field under 16px without a coarse-pointer size of 16px or more, and a primitive lowered below it.

## 4. Spacing

4px base unit. All spacing values are multiples of 4: 4, 8, 12, 16, 24, 32, 48, 64. Use Tailwind spacing utilities (`p-2` = 8px, `p-4` = 16px, `gap-6` = 24px).

The radius scale in `packages/ui/src/styles/tokens.css` (`--radius-xs` through `--radius-4xl`) governs border radii. Use `rounded-*` Tailwind utilities.

## 5. Component Composition

### Pattern

All components follow the `cn()` + `cva` + `data-slot` pattern:

- **`cn()`** (`clsx` + `twMerge`) for conditional class merging. Always use `cn()`, never raw string concatenation.
- **`cva`** (class-variance-authority) for variant-driven styling. Define variants as an exhaustive set — no ad-hoc conditional classes.
- **`data-slot`** attributes on compound component sub-elements. Enables CSS targeting without prop drilling.

### Rules

- No inline `style=` for color, typography, or spacing. Exceptions: Three.js scene properties, dynamic values from user input (color pickers, sliders), and third-party library requirements.
- Variant composition over conditional class strings. If a component has 3+ conditional styles, extract a `cva` definition.
- Keep `bg-*` and `scroll-shadows-*` on separate elements. The scroll mask fades the entire masked element, including its background; put the background on an unmasked parent and the mask on the scrolling content.
- Use Tailwind opacity modifiers (`bg-neutral/30`, `border-border/50`) for transparent variants; allowed values follow [Color Policy](color-policy.md#opacity-modifiers).

### One Component Per Repeated Piece

A piece of UI that appears on more than one surface has one implementation, and every surface imports it. Before writing a control, a badge, a notice, a summary row, a price, a payment method line or a plan card, look for the owner below or in the generated [component catalogue](../architecture/ui-components.md), which lists every `@taucad/ui` and `@taucad/ui-kit` export with its variants. If the piece is new and will repeat, add it to the owner rather than to the screen; if an owner almost fits, add a variant to it instead of styling a raw element.

| Piece                                                                            | Owner                                                                                              |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Text field (single line, password, search, multiline, with addons)               | `Input`, `PasswordInput`, `SearchInput`, `Textarea`, `InputGroup` in `packages/ui`                 |
| Numeric field with scrubbing                                                     | `SliderInput` in `packages/ui`                                                                     |
| Button, icon button, toggle and button group                                     | `Button` (`buttonVariants`), `CopyButton`, `Toggle`, `ToggleGroup`, `ButtonGroup` in `packages/ui` |
| Select and searchable choice list                                                | `Select`, `ComboBoxResponsive` in `packages/ui`; `@taucad/ui-kit/components/combobox`              |
| Checkbox, radio and switch                                                       | `Checkbox`, `RadioGroup`, `Switch`, `SwitchRow` in `packages/ui`                                   |
| Label, description and error for a control                                       | `Label`, `Field` and its `FieldLabel`, `FieldDescription`, `FieldError` in `packages/ui`           |
| Table                                                                            | `Table` in `packages/ui`; `@taucad/ui-kit/components/data-table` for sorting, paging or large data |
| Dialog and sheet close control                                                   | `DialogContent`, `SheetContent` in `packages/ui`                                                   |
| Loading placeholder                                                              | `Skeleton` in `packages/ui`                                                                        |
| Wait indicator for work with no shape                                            | `WaitIndicator` and `utils/wait-timing` in `packages/ui`                                           |
| Plan cards, coming-soon icon and legend                                          | `@taucad/ui-kit/components/plan-cards` (app Billing and public pricing)                            |
| Card brand and saved payment method                                              | `@taucad/ui-kit/components/payment-method`                                                         |
| Plan catalogue (names, prices, features)                                         | `@taucad/billing/plan-catalog`                                                                     |
| Money formatting                                                                 | `formatUsd*`, `formatMonthlyPrice` in `@taucad/billing`                                            |
| Billing badge, notice, inline error, summary rows, billing date, first-line icon | `apps/ui/app/components/billing/billing-primitives.tsx`                                            |
| Settings rows, groups and their loading placeholders                             | `@taucad/settings-ui/components/settings/settings-item`                                            |

**Why**: the billing surfaces carried three card-brand formatters, four money formats and two plan grids that disagreed with the pricing page; one owner makes a wording or styling change a one-file change.

### Shared Components Are Mandatory

CI always mandates the shared component. There is no in-place exception: a disable comment for `tau-lint/no-raw-ui-element` or `tau-lint/no-raw-text-field` is itself an error, whatever reason it gives. When nothing fits, climb this ladder and stop at the first step that works:

1. **Check the catalogue.** The [component catalogue](../architecture/ui-components.md) lists every shared export and its variants; the piece usually exists.
2. **Add a variant.** If an owner almost fits, add a variant to the shared component in the same pull request and use it.
3. **Use `ButtonBase` for a whole-surface button.** A `<button>` that is a whole surface with its own content (a card, a tile, a row) is `ButtonBase` from `@taucad/ui/components/button-base`. A text label or a single icon is `Button`.
4. **Record a technical exception.** Only a technical constraint justifies a raw element: write an entry with its reason in the project's `raw-ui-element.ceiling.json`. The owner reviews every entry through CODEOWNERS.

A valid reason is technical: the element sits on a critical bundle path that cannot load the component, the markup must exist before the app loads, or a third-party library owns the element. Looks, spacing, size and a deadline are never reasons; each is a variant.

The manifest maps a path relative to itself to one of two values. A positive integer is a legacy ceiling of raw UI elements, held until the file migrates; it may only go down. An object is a permanent technical exception: `elements` counts what `no-raw-ui-element` owns, `textFields` what `no-raw-text-field` owns, at least one is set, and each must match the file exactly. `reason` names the constraint in at least 20 characters.

```json
{
  "app/components/chat/chat-early-input.tsx": {
    "textFields": 1,
    "reason": "Served before any bundle loads, so no component can render it."
  },
  "app/routes/legacy-table.tsx": 3
}
```

**Why**: an in-place exception is approved by whoever writes it, so it drifts into a styling escape hatch; a reasoned manifest entry is one reviewed, greppable list.

CORRECT:

```tsx
<ButtonBase onClick={open}>
  <Thumbnail src={preview} />
  <span>{name}</span>
</ButtonBase>
```

INCORRECT:

```tsx
<>
  {/* oxlint-disable-next-line tau-lint/no-raw-ui-element -- needs a tighter padding */}
  <button className='p-1'>Save</button>
  <ButtonBase>Save</ButtonBase>
</>
```

**Enforced by**: `tau-lint/no-raw-ui-element` (error): a raw `<button>`, `<select>`, `<label>`, table element or non-text `<input>` outside the primitives (`packages/ui/src/components/**`, `apps/libs/ui-kit/src/components/**`); its message names the shared component, points to `ButtonBase` and links the catalogue. A file is held by its entry in the nearest `raw-ui-element.ceiling.json`: over a legacy ceiling reports every site and under it asks to lower the line; a technical exception's `elements` must match exactly. A malformed, unsorted, duplicated or stale entry, or a reason under 20 characters, is reported. Every disable comment naming the rule is reported. `tau-lint/no-raw-text-field` (error) owns raw typed fields the same way through `textFields` (§3, [Editable text on a touch screen](#editable-text-on-a-touch-screen)). `tau-lint/no-trivial-button-base` (error): a `ButtonBase` whose content is only text or a single icon.

### Close Controls

A dialog or sheet closes from one control: a ghost icon button (`variant='ghost'`, `size='icon-sm'`) in the top inline-end corner, with the `X` glyph, `text-muted-foreground`, and the screen-reader name "Close". It is the same control, with the same hover and focus treatment, as "Close settings". `DialogContent` and `SheetContent` render it; never restyle it, reposition it or add a second bare `X`.

This rule covers a centred dialog at every width and a side sheet from `md` up. At phone width a centred dialog's close control keeps its corner and its glyph and is drawn as a 44 px `chrome` circle ([Mobile UI Policy](mobile-ui-policy.md) Rule 2, OP27). Under `md`, a bottom drawer and a surface that fills the screen take the header of [Mobile UI Policy](mobile-ui-policy.md) Rule 6 instead: the control that leaves the surface is a 44 px chrome circle at the inline start of the header, in the start slot of `DrawerBar` (a drawer) or `HeaderBar` (a full-screen surface), with Rule 6's two exceptions: a nested view that offers both puts Back at the start and Close in an end circle, and the phone search sheet (OP95) puts Close in the end slot beside its field.

**Why**: the old close mark was a bare, half-opaque glyph with no hover surface and a 16px target; it read as decoration and was hard to hit.

### Icon Beside Text

An icon that sits beside a line of text is centred on the first line of that text, whatever the text wraps to. Put the icon in a box one line tall (`flex h-lh shrink-0 items-center`) inside a `flex items-start` row. Use `FirstLineIcon` or `IconLine` from the billing primitives, or the same two classes; never `items-center` on a row whose text can wrap, and never a margin nudge (`mt-0.5`).

CORRECT:

```tsx
<span className='flex items-start gap-2'>
  <span className='flex h-lh shrink-0 items-center'>
    <Info aria-hidden='true' className='size-4' />
  </span>
  <span>Canceling your plan keeps your account and your projects.</span>
</span>
```

INCORRECT:

```tsx
<span className='flex items-center gap-2'>{/* icon floats to the middle of a wrapped paragraph */}</span>
<Info className='mt-0.5 size-4' /> {/* breaks at any other font size or line height */}
```

**Why**: `1lh` follows the text's own line height, so the pair stays aligned at every size; a centred or nudged icon drifts as soon as the copy wraps.

### Coming-Soon Features

Mark a feature that is not available yet with the coming-soon icon (`ComingSoonIcon`, the lucide `Circle`: an empty, muted circle) in place of the tick, never with a tick, a greyed tick or a text suffix on each line. Any list that uses the icon shows `ComingSoonLegend` once beneath it, with the same icon and the words "Coming soon" only, and each such item carries the screen-reader prefix "Coming soon: ". A feature that exists on a plan is never marked coming soon.

**Why**: a tick means "you get this"; a list that mixes shipped and unshipped features under one mark misleads a buyer, and an unexplained icon is a puzzle.

### Loading Placeholders

Content that is loading is drawn as its own shape: `Skeleton` bars where the text, controls and cards are about to appear, at their final size, so nothing moves when the data arrives. Do not show a centred spinner, a "Loading…" sentence or an empty card for content. One wrapper carries `role='status'`, `aria-busy='true'` and the words for screen readers; the bars are `aria-hidden`. A spinner remains correct inside a busy button and for work whose result has no shape yet (an upload, a running job). Such a wait, and a background refresh over content already on screen (a Tau Cloud listing, a model check), uses `WaitIndicator` in a slot the frame already has.

Skeletons are generic: they draw the region's usual shape (a fixed number of cards or rows), not a count or names remembered from an earlier visit. They are server-rendered, so the first paint already shows where content will appear.

**Why**: a spinner tells the person nothing about what is coming and shifts the layout when it is replaced, and an empty frame on first paint reads as a broken page. The 2026-11-13 rule that removed skeletons left Home blank from first paint until hydration on every load, and was reversed on 2026-11-15 ([Home projects skeleton restoration](../research/home-projects-skeleton-restoration.md)).

## 6. Motion

Prefer CSS transitions. Honor `prefers-reduced-motion`. Animations are functional, not decorative.

| Interaction             | Duration  | Easing     |
| ----------------------- | --------- | ---------- |
| Hover, focus, toggle    | 100-150ms | `ease-out` |
| Dropdown, tooltip, menu | 200-300ms | `ease-out` |
| Modal, panel, route     | 300-500ms | `ease-out` |
| Maximum acceptable      | 500ms     | -          |

Only animate `transform` and `opacity` — these are GPU-composited. Never animate `width`, `height`, `margin`, or position properties.

Loading states follow the wait ladder in [Progressive Loading Policy](progressive-loading-policy.md) rule 16 (`utils/wait-timing`): skeleton bars for a wait that starts on the client from 300 ms, a wait indicator from 1,000 ms and then for at least 500 ms. Content loads as a layout-matching skeleton, not a spinner (§5 Loading Placeholders). Rules 15 to 22 of that policy say which region speaks, in what words, and how a wait fails.

```css
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

Use `0.01ms` rather than `0s` to preserve `transitionend` and `animationend` event firing.

### Steady-state decorations

Waiting and streaming can last minutes, so a decoration that runs for more than 1 s costs nothing on the main thread. The 2026-11-25 chat profile measured flat spinners and text shimmers at 171 ms of every second while a turn waited.

1. A looping decoration animates only `transform` or `opacity` on its own layer (`will-change: transform`), or is a single canvas presented directly. No `background-position`, `width`, colour or SVG child transform in a loop, no per-frame script, no layout read in a frame loop, and no per-frame copy from one canvas to another. The one exception is the shared liquid-metal spinner on WebGPU: one renderer for the page, its frame copied into each spinner on screen, paused while none is visible.
2. A spinning glyph turns its own box (`spin-glyph`) at a whole-pixel size (`size-3`, `size-3.5`, `size-4`), where WebKit's pixel-snapped centre is the true centre.
3. A text sweep is a masked band that moves on the compositor over the text (`animate-activity-shimmer`), never a gradient under `background-clip: text`; work in flight breathes on opacity (`animate-shiny-text`).
4. The fallback path, with no WebGPU, is the composited flat glyph, which every caller of the liquid-metal spinner passes as its `fallback`. It never renders 3D into a detached canvas and copies it per frame; `?graphicsBackend=webgl` still runs the WebGL renderer, for its browser suite and for diagnosis only.
5. Sizes come from a `ResizeObserver` and are cached; a paint loop never calls `getBoundingClientRect`.
6. A surface renders on demand. An unchanged scene requests no frames; only a change to what the frame shows schedules one (the viewer stops Three's internal loop, `render-on-demand.ts`).

`app/styles/steady-state-animations.test.ts` rejects a looping keyframe that animates anything but compositor properties.

## Anti-Patterns

- Hardcoded hex values in `.tsx` files (use semantic tokens; see [Color Policy](color-policy.md))
- Inline `style=` for colors, spacing, or typography (use Tailwind classes)
- Raw `oklch()` in components (define tokens in their owning shared or app-specific stylesheet)
- Animation durations exceeding 500ms
- Shadows for elevation in dark mode (use tonal elevation via surface token lightness)
- `text-[11px]` or any arbitrary size below 12px without accessibility justification (the sidebar project title's `--text-group-label` is the one named exception, §3)
- A second implementation of a piece that has an owner in §5 (a local money formatter, card-brand label, plan grid or status badge)
- A raw button, select, checkbox, label or table styled in place where a shared component or a new variant of it would serve (check the [component catalogue](../architecture/ui-components.md))
- A bare `X` glyph as a close control, or a restyled dialog close button
- A spinner or "Loading…" text where the content's shape is known
- A tick, or no explanation, on a feature that is not available yet
- A tinted border to signal state on a badge; state is a glyph plus words on the standard badge variants
- A typed field under 16px on a touch screen (see §3, "Editable text on a touch screen")
- Size, weight, line-height or tracking utilities on a heading or title slot, or a heading level picked for its size (use `Heading` and its variants; see §3)

## References

- [UX Policy](ux-policy.md) — Interaction design: inline editing, progressive disclosure, confirmation patterns, user-side copy
- [Color Policy](color-policy.md) — OKLCH system, chroma ranges, contrast requirements
- [Diagram Policy](diagram-policy.md) — Mermaid diagram styling and authoring
- [Accessibility Policy](accessibility-policy.md) — ARIA conventions, E2E selectors
- [Mobile UI Policy](mobile-ui-policy.md) — Touch targets, phone-width sizes, shapes and surface styles, drawer and header geometry, trigger open state
- [Rendering Pipeline Policy](rendering-pipeline-policy.md) — PBR defaults, materials, tone mapping
- [Rendering Policy](rendering-policy.md) — Virtualization, content budgets, scroll management
- [React Policy](react-policy.md) — Component memoization, state management, hook patterns
