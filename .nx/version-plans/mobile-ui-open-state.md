---
taucad-ui: minor
---

An open trigger keeps its state (Mobile UI Policy, Rule 8). While the menu, popover, picker, dialog or drawer a control opens is open, the control keeps the fill its hover draws and shows a 1.5px inset ring in `--trigger-open-ring`, at every width and under either pointer. Hover alone draws no ring. Under `forced-colors: active` the open control shows a `Highlight` outline instead.

- The state is keyed on ARIA through the `trigger-open:` variant (`[aria-haspopup][aria-expanded='true']`, a select's `[role='combobox'][aria-expanded='true']`, never an `input`), not on `data-state`, so a trigger that is also a tooltip trigger stays lit and an expanded collapsible, accordion or navigation menu does not light.
- Owners: every `Button` variant (`buttonVariants`), `SidebarMenuButton` (its open fill no longer waits for hover), `SidebarMenuAction` (stays shown while open), `Toggle` (`toggleVariants`), `SelectTrigger` (`selectControlVariants`), and `nestedActionVariants`, whose open fill moves from `data-[state=open]:` to `trigger-open:`. `primary-action` and `destructive-action` keep their hover finish while open, and the ring takes their foreground.
- `ContextMenuTrigger` renders `data-context-menu-open` while its menu is open, so a control or row it wraps can light through `trigger-open:`. `ContextMenu` still calls `onOpenChange`.
- `--trigger-open-ring` in the High contrast theme (and its `prefers-contrast: more` dark twin) rises from 40% to 45% of the foreground, so the ring reaches 3:1 on an open outline control's fill there.

A consumer that passes `hover:` classes to one of these controls keeps the default open fill unless it also passes a `trigger-open:` class.
