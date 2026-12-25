---
brep-table-core: patch
replicad: patch
---

`normalizeFrames` keeps a plane's `reversed` flag when it makes a left-handed frame right-handed, so the flat faces of mirrored and revolved shapes face outwards. In the Replicad BRep view an authored material's opacity follows its `alphaMode`, as in glTF: an opaque material ignores its alpha and a masked one is drawn or not by its cutoff. A material without `pbrMetallicRoughness` is written with glTF's defaults, not as unauthored grey. The kernel version moves to 1.11.0, so cached tables and programs are made again.
