---
workbench-panes: patch
---

A `Paneview` section no longer shows through an ancestor hidden with `visibility: hidden`. Dockview marks a shown section with a `visible` class, which Tailwind's `visible` utility turned into `visibility: visible`, so a phone drawer pane built on a `Paneview` (Console, Telemetry) painted over the menu page pushed above it. A section now inherits its visibility.
