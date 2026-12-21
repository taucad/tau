---
viewer: patch
---

PCB view measure and inspect hand the pointer over cleanly and measure to one micrometre in every unit.

- **`@taucad/viewer`**: a measurement reads in mil to 2 decimals and in inches to 5, so it never rounds away more than 1 µm (the pointer readout keeps 1 and 4). Snapping uses the board the drawing shows: the first board when it names none, and no snapping when it names a board its document lacks. The snap radius is 10 CSS pixels on screen, also on a view stretched more one way than the other. A polygon pad snaps at the centre of its area, whether or not its ring repeats its first vertex. A measure press that travelled past the click slop, or began on a drawing since replaced, places no point. Turning Measure on ends inspect's press in progress, which then selects nothing, and turning it off hovers the object under the pointer again without the pointer leaving it first.
