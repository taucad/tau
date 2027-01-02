---
brep-table-core: minor
replicad: minor
viewer: minor
---

The joints of a model move in the BRep table view as in the mesh view. A face table's header can carry its mechanism, `mechanism: { ref, value? }`: `mechanismReference` makes it, and a reader refuses a table whose `ref` is not the hash of its `value`. A reader also refuses a header nested deeper than 64 lists and objects, where it threw before. The Replicad kernel writes the model's `mechanism` export there, in the table's frame, and reports the same issues for an invalid one as the mesh view does; its version is 1.14.0. The viewer poses the table's parts by writing their transforms, so a clip, a slider and a drag on a part run no kernel, build no table and compile no shader, and the pick, the edge lines, the section and, once the joints rest, the measure tool follow. The joints keep their places in a change of view. A parameter drag sends them back to the committed pose.
