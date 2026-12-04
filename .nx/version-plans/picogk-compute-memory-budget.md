---
picogk: minor
---

PicoGK compute reuse sizes its cache from the host's memory instead of a fixed 256 MiB. Each build's native and encoded limits are half of the memory available to the process over the worker memory one cached native byte costs, capped at a quarter of total memory and at 1 GiB, and never below the previous 256 MiB. That cost is measured: the worker's reported working set after each build, against the native bytes it carried, refines a starting factor of 4 taken from rover-wheel. When available memory falls under a tenth of total, the limits return to 256 MiB and the oldest cached records are evicted until the rest fit, together with any record the worker could no longer decode under the smaller limits. Build spans carry the factor, the native bytes carried and the charge beside the worker's working set. Output bytes are unchanged, and the worker is unchanged, so this works with the PicoGK layer pinned today.
