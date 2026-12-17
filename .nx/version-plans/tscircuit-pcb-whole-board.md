---
tscircuit: minor
---

tscircuit's PCB view shows the whole board. The board's edge is drawn on a neutral surround, so connectors, labels and silkscreen that overhang the edge read against it instead of the page, and a non-rectangular outline leaves its cut-outs unfilled. New view options: `side` (`top`, or `bottom` seen from below and mirrored, with its own silkscreen, pours and mask colour), `layer` (one copper layer in the engineering palette, or `all`), `courtyards`, `paste` and `fabricationNotes` (off by default in the fabrication palette, which shows the board as fabricated). Pin numbers take the dark or light ink that contrasts most with their pad, haloed in the pad colour, instead of a fixed grey that was unreadable on gold pads. The bottom side's declared `data-real-to-screen-transform` is mirrored with the drawing. The kernel cache version is 1.15.0.
