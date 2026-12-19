---
tscircuit: patch
---

The PCB view paints copper in the order its electrical document hits it, so what is seen on top is what a pointer there finds. On each layer a pour is painted first, then traces, vias and pads; a trace inside its own net's pour is drawn over it instead of being masked out, and a pad is drawn over a via in it. Seen from one side, the nearer copper layer is painted last. Silkscreen, paste, mask over pads, pin numbers and check markers stay above all copper. The pour's and mask openings' own masks and clips are unchanged. On the JST programmer board the view now agrees with the document's hit test at 99.95 % of sampled points (gate G2 of the electronics viewer charter), up from 96.98 %. PCB views are drawn again once, as the kernel version changes. Kernel version 1.24.3.
