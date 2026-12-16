---
assimp: minor
---

Exports keep per-vertex colour (glTF `COLOR_0`). A 3MF now carries one 3MF Materials `colorgroup` per object with an sRGB colour per vertex, and each triangle's `pid`, `p1`, `p2` and `p3` point at its corners' colours; libassimp writes none, so the transcoder fills them from a PLY export of the same model and leaves the 3MF uncoloured, with a warning, when the two do not line up vertex for vertex or only some meshes are coloured. A PLY from an opaque (VEC3) colour source now writes vertex alpha 255 instead of 0. OBJ (`v x y z r g b`) was already coloured. Models without vertex colour export byte for byte as before.
