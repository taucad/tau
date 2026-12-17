---
field-core: minor
---

`@taucad/field-core/mesh` extracts a closed, 2-manifold triangle mesh from a field sampled on a grid. `planFieldGrid` applies the mesher's grid rule (cubic cells over the longest side, 128 by default, two cells of padding) and `extractFieldMesh` runs manifold dual contouring over the samples, with vertices placed from the sampler's gradients, normals split at creases (30 degrees by default) and the sampler's materials baked into vertex colour, roughness and metallic. Repeat runs on the same samples give byte-identical arrays. A job above 20 million grid nodes or 2.5 million triangles is refused with a `FieldMeshError` whose code is `RESOURCE_LIMIT`.
