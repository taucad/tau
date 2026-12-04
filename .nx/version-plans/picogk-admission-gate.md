---
picogk: patch
---

PicoGK compute reuse no longer hashes the inputs of an operation that no stored record could match. The worker now runs such an operation first and keys it afterwards. Below the 1 ms admission floor it is keyed from lineage only, so author meshes and lattices are not serialized or hashed for transforms that are never stored. A normals or UV layout is digested only when a record of its shape is resident or when it is stored. The admission floor, the budgets and the output bytes are unchanged. The change takes effect once the Tau PicoGK layer is rebuilt and re-pinned.
