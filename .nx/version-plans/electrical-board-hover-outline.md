---
viewer: patch
---

Hovering the 3D board's copper no longer turns it black. A hovered pad, trace, via or pour is now outlined in the emphasis colour, as a hovered part is, over a faint additive glow that only brightens the copper. The outline follows only the face the camera looks at, so a through hole no longer shows a second outline from its far side. The selected feature's and a highlighted net's tints draw after the frame instead of in the model's pass, so ambient occlusion no longer reads them as floating surfaces and darkens the board under them when it is seen from below.

- **`@taucad/viewer`**: `setModelEmphasisSet` takes an optional owner, and the emphasis overlay draws the union of every owner's set. `electricalHoverSource` builds the hovered copper's outline source and `showElectricalHoverFace` keeps it to the face in view; `electricalHoverGlow` is the hover tint's strength; `electricalEmphasisPriority` and `electricalEmphasisOwner` name the board overlay's pass and share.
