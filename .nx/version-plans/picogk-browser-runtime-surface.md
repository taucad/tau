---
picogk: patch
---

A PicoGK model now builds in the browser when it uses common framework APIs that the trimmed browser runtime used to drop: `List<T>` collection expressions (which compile to `CollectionsMarshal`), `NativeMemory`, `Vector128`/`Vector256`, `ConcurrentDictionary` and the other concurrent collections, every `Parallel.For`/`Parallel.ForEach` overload, `ThreadPool`, `UTF8Encoding`, `DescriptionAttribute`, `ObservableCollection` and `StackTrace`. Before, such a model compiled and then failed with "Could not load file or assembly 'System.Runtime.InteropServices, Version=11.0.0.0'" or a missing-member error. A model that still names framework code the browser runtime does not ship (for example `Regex.Matches`, `AsParallel` or `XDocument`) is now refused at compile time with a `CS_TAU_BROWSER_API` error at the line that uses it, instead of failing part way through a build. Desktop builds are unchanged.
