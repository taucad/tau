---
picogk: patch
---

The browser PicoGK runtime now ships the whole .NET framework untrimmed, so a model can use any framework API the compiler offers, including `Regex`, LINQ to XML, PLINQ, immutable and frozen collections, compression and `System.Data`. Before, the runtime kept only what the host itself used plus a short list, and a model reaching anything else failed with "Could not load file or assembly" or a missing member. APIs a browser cannot run, such as starting a process or opening a socket, still throw `PlatformNotSupportedException` when called. The browser runtime download grows by several megabytes.
