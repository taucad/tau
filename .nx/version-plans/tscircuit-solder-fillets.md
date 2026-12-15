---
tscircuit: minor
---

The 3D board's mask bevels down over the edges of the copper under it, so a glossy board catches a highlight along each trace, and an assembled board's populated pads carry reflowed solder joints: a concave meniscus sized to the pad's paste volume that wets up each part's termination or lead, and a concave cone around a through-hole lead. The `board` view and export take a `solder` option (on by default) that turns the joints off; a bare board (`assembly: 'bare'`) has no solder whatever it says.
