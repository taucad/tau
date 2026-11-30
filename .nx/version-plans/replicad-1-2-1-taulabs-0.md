---
replicad: patch
---

Use the stable `@taulabs/replicad` 1.2.1-taulabs.0 and `@taulabs/replicad-opencascadejs` 1.2.1-taulabs.0, now on npm's `latest` tag. They replace the betas 1.2.1-beta.1 and 1.2.1-beta.0. The native WebAssembly is unchanged. The library adds one fix: a compound whose cast fails is now freed instead of leaking its OpenCascade handle.
