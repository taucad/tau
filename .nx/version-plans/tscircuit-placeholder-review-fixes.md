---
tscircuit: patch
---

Placeholder and generic bodies sit where the footprint is. The kernel version is now 1.5.1, so earlier cached renders are not reused.

- A placeholder body, and the generic body of a part with no model, is sized in its footprint's frame and placed at its courtyard: a bottom-layer part's body is no longer mirrored to the other side of an authored model offset, and a model turned 45° no longer leaves an oversized box.
- When one passed-on model fails to parse (a malformed inline glTF), only that part gets a placeholder; the other parts keep their authored models.
- `<cadmodel model="…">` no longer raises an `ignored-prop` warning: a prop the engine's schema accepts and renames counts as supported. A prop the schema does not accept still warns.
- A non-base64 `data:` model URL decodes its percent escapes as bytes, so `%80` reads as byte 128 instead of failing the model.
- The skill reference lists each variant of a union prop type (`<solderpaste>`, `<hole>`, `<platedhole>`, `<smtpad>`): the `shape` values and which props each shape takes. It also names the props that must be given together (`targetLength` with `lengthTolerance`, `lengthMatchTo` with `maxLengthSkew`) and that `<cadmodel>` takes exactly one of `model` or `modelUrl`.
