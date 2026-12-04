---
taucad-ui: minor
---

Shared primitives for the phone surfaces of the Mobile UI Policy. Nothing changes from `md` up under a fine pointer, and no shipped component uses the new names yet except `touch-target`, which every `Button` now composes.

Two consumer-visible facts under a coarse pointer (`@media (pointer: coarse)`):

- A `Button`, and any element with `touch-target`, is `position: relative` and draws a decorative, empty `::after` centred on itself. It grows toward the 44px target (`--touch-target`) by at most the reach a bar gives it (`touch-gap-*`, `touch-reach-*`), and with no reach it is the control's own box. A call site's `absolute`, `fixed`, `sticky` or `after:` utility still wins, and `touch-target-none` releases the `::after`.
- A tap in that grown area lands on the `::after`, so `event.target` is the button itself, as for a tap on its padding; a handler that reads `event.target` for a child of the button sees the button there.

New:

- Tokens: `--touch-target`, `--chrome-size` (44px), `--control-size` (36px), `--text-row` (17/24 at phone width, 14/20 from `md` up), `--text-pane`, `--text-badge` (11/16, weight 500), `--control-edge` and `--trigger-open-ring` (solved per theme), `--drawer-ground`, `--drawer-card` and `--sheet-control-shadow`.
- Utilities and variants: `touch-target`, `touch-target-none`, `touch-gap-*`, `touch-gap-y-*`, `touch-reach-*`, `touch-reach-x-*`, `touch-reach-y-*`, `shape-round`, `drawer-group-dividers`, and the `trigger-open:`, `has-trigger-open:` and `edge-needed:` variants. `cn` treats `touch-gap-*` as a `gap-*` and `shape-round` as a `rounded-*`.
- `Button` and `buttonVariants`: `variant` `muted` and `inverse`, `size` `dense`, `shape` (`default` | `round`), `surface` (`none` | `chrome` | `floating` | `card` | `toolbar` | `content`) and `controlSize` (`chrome` | `control`); `ControlSurface`, `useControlSurface` and `useControlSize` (`@taucad/ui/components/control-surface`, with the `Surface` and `ControlSize` types) give a container's surface and size to the controls inside it, and dialogs, sheets, drawers and popovers reset them. `size` `touch` and `icon-touch` are deprecated.
- `ButtonGroup` `appearance` (`joined` | `capsule`); `TabsList` and `ToggleGroup` `surface` and `controlSize` (segmented at phone width, from `@taucad/ui/components/segmented.variants`).
- `HeaderBar` (`@taucad/ui/components/header-bar`): start, title and end slots that give their controls the chrome surface and size. `DrawerBar` takes `start` and `end` and renders one.
- `DrawerContent` `placement` (`edge`, the default and today's geometry, | `docked` | `floating`), with `--drawer-top-radius`; `DrawerGroup` and `DrawerGroupLabel`.
- `DensityProvider` and `useDensity` (`@taucad/ui/components/density-context`): the `sheet` or `pane` type tier a container sets. `Badge` reads it.
- `Badge` `variant` `muted`, `emphasis` and `warning` at one badge size, and `density`; `SelectValue` and `SelectItem` take a `badge`.
- `InputGroup` and `SearchInput` take `controlSize`; `SearchInput` also follows its container's control size or density at phone width.
