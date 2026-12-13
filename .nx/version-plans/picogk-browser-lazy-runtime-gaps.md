---
picogk: patch
---

A PicoGK model that names framework code the browser runtime does not ship, such as `System.Diagnostics.Process`, now builds in the browser as long as the run never reaches that code, for example a desktop-only fallback behind a cache. The `CS_TAU_BROWSER_API` error, with the API and the line that uses it, is now reported when the run actually reaches the missing code instead of refusing the model at compile time.
