---
viewer: minor
---

The BRep table view draws parts that let light through as the mesh view does. An authored material with an opacity below 1 is blended over what is behind it, back faces before front ones, and the component menu of a table pane now offers the opacity actions, with focus dimming the other components. The matcap setting applies to the table view too. A model with only opaque parts draws the same pixels with the same number of draws, passes and pipelines as before. In the mesh view's matcap look, a glTF material with the alpha mode `MASK` is opaque from its cutoff up and not drawn below it.
