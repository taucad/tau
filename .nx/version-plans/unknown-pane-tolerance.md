---
workbench: minor
---

A layout, named layout or device record that names a pane this build of Tau does not know now reads without that pane instead of being refused as `INVALID_RECORD`. Its tabs leave the lane trees: a group keeps its active tab where that tab survives and otherwise shows its last tab, a group the drop empties leaves its split, and a lane the drop empties becomes one empty group. Its keys leave `sections` and `panes`. The current read lists each dropped id once in `unknownPanes` so a reader can warn; every other error still refuses, and `serialize` never writes an unknown pane. `isKnownPaneId` tells whether this build knows a pane id, and `knownPanesOnly(list)` makes a list schema drop entries that name an unknown pane before it validates the rest, for lists that come from another build of Tau.
