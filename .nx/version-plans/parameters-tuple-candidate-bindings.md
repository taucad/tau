---
parameters: patch
---

The JSON Schema adapter collapses a tuple (and a schema-valued `additionalItems` rest) to one `/*` binding only when every item binds the same. Each item now binds independently, so an item without a binding no longer inherits the previous item's: `items: [{ 'x-tau-unit': 'deg', 'x-tau-space': 'linear' }, { 'x-tau-unit': 'deg' }]` is refused with `NATIVE_PROJECTION_UNSUPPORTED: heterogeneous tuple items` in either order, rather than binding `linear` to every element.
