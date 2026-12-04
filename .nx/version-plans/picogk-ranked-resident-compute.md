---
picogk: patch
---

PicoGK compute reuse keeps more of a heavy build for the next edit, with the same budgets. A delivered record now stays resident for the next build even when the store declines to publish it. When a build's records exceed a byte budget, the records that save the most native time are kept and the rest are dropped, instead of refusing the whole result; the worker ranks its captures the same way and stops encoding the records it would drop. Resident and preload budgets are charged the native bytes each record actually uses, not its decode allowance, which stays the per-record bound the worker checks when it loads a record. The worker change takes effect once the Tau PicoGK layer is rebuilt and re-pinned; until then the plugin keeps its current charges.
