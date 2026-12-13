---
picogk: patch
---

The desktop PicoGK worker is recycled once a build is delivered when the working set it reports is over the compute budget's own target: half of what it could reach (the memory available plus its working set), and at most half of total memory. The browser worker is already recycled above its WebAssembly heap threshold; a native worker's memory does not return to the operating system when the compute budget shrinks, and a restarted worker returns it. Recycling never interrupts a build, compute reuse stays on, and the cached results stay in the host, so the next build sends them to the new worker as files and hits them. The build span carries `recycled` when a recycle follows it. Output bytes are unchanged, and the worker is unchanged, so this works with the PicoGK layer pinned today.
