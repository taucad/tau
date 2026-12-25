---
viewer: minor
---

The section tool works on the BRep table view. The same cuts, handles and controls as in the mesh view cut the traced surfaces, the edge lines and what the pointer finds, with up to eight convex pieces, and each closed part is capped with the mesh view's hatch and outline, computed per pixel from the surface itself. A part whose surface is not closed is cut and left open, and the viewer names it (`TABLE_PART_NOT_CLOSED`). When a table's frames with caps take longer than a 60 Hz frame, its caps are drawn once the view rests. A table without a section compiles and draws nothing more than before. In both views, a cut that lies exactly on a face no longer mottles it: a solid behind the cut is capped, and an open part keeps its face.
