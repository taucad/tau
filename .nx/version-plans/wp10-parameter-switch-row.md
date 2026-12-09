---
viewer: patch
---

A boolean parameter's switch row is the switch's target through its label: the label's `::after` covers the row, so a tap anywhere in it toggles the switch (the reset and hint buttons stay their own targets above it). The switch's own `::after` used to be stretched instead, which only covered the switch, because the switch is positioned. Under a coarse pointer the row is a 44px touch row (`min-h-touch-row`); the switch keeps its own box, and nothing moves under a fine pointer.
