---
taucad-ui: patch
workbench-panes: patch
---

The sidebar's text is the foreground: `--sidebar-foreground` takes the deepest lightness in every theme (the separate `--l-sidebar-foreground` value is gone), so quieter sidebar text names `muted-foreground`. `fade-label` dissolves only when its text overflows, where scroll-driven animations are supported, so a label that fits is drawn whole; other engines keep the always-on dissolve. `Tabs` and the workbench component row's resting text take `muted-foreground` instead of borrowing `--sidebar-foreground`.
