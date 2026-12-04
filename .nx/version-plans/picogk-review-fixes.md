---
picogk: patch
---

PicoGK compute reuse holds less memory between builds and no longer lets one bad stored record switch it off. The worker now drops the records it held after a failed, cancelled or compute-off build, and keeps at most the request's encoded budget of them, evicting the oldest first as the plugin's resident set does. The plugin refuses a stored record whose media type or determinism does not match its codec, and evicts any resident record its preload self-check would refuse instead of building without reuse. Output bytes are unchanged. The worker change takes effect once the Tau PicoGK layer is rebuilt and re-pinned.
