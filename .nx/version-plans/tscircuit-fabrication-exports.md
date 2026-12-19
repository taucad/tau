---
tscircuit: minor
runtime: minor
---

A tscircuit board exports its fabrication files. The `gerber` export is one zip of Gerber layers (copper, inner copper, solder mask, paste, silkscreen, outline and fabrication) and Excellon drill files (plated and unplated), named as KiCad writes them with Protel extensions (`board-F_Cu.gtl`, `board-PTH.drl`, …). The `pnp` export is the pick-and-place CSV (designator, position in millimetres, side and rotation) that JLCPCB's CPL upload reads. Both come from tscircuit's own exporters, `circuit-json-to-gerber` and `circuit-json-to-pnp-csv`, and the Gerber silkscreen is plotted from the same stroke font and metrics the PCB view and 3D board draw. Boards only: a circuit without a `pcb_board` offers neither.

`zip` joins the runtime's file-format catalog (`application/zip`). Because a board now has two CSV exports, a bare `csv` request on a board answers `EXPORT_AMBIGUOUS`; select the bill of materials with the export ID `bom` and the pick-and-place file with `pnp`.

Boards with up to ten copper layers export their drill files: `circuit-json-to-gerber`'s Excellon writer is patched to number every inner layer the board declares (it accepted `inner1` to `inner6` only), and blind and buried vias keep their own `board-L<a>-L<b>-PTH.drl` spans.
