---
viewer: patch
---

A field whose new textures are refused over the viewer's texture budget now keeps showing the previous field whole. The presenter holds every replacement texture before it writes any value, bound or clock, and gives them back if one is refused. Private copies (a slot whose texture another slot of the same field already holds) now count toward the budget, and a swap counts the textures it replaces as given back, so replacing a texture with one of the same size at the budget is allowed.
