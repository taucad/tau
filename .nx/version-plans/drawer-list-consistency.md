---
taucad-ui: patch
workbench-panes: patch
---

Every phone drawer menu draws its rows as one set of grouped cards. A responsive combobox's sub-view triggers (such as the composer menu's Kernel row) now sit in a card with the same inset and row text as the rows above, with no hairline drawn between the cards. `CommandItem`, `CommandGroup` and `CommandSeparator` keep their own `data-slot`, so a caller can no longer rename one out of the drawer's styles; a drawer's command separators hide, and a menu drawer's separator that renders inside a card draws nothing, leaving the rows' own dividers. A part's ⋯ menu and a parameter entry's menu pass their separators to the menu, so a drawer parts their cards there.
