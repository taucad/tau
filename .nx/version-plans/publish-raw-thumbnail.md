---
revisions: patch
---

Publishing sends the project's thumbnail to Tau Cloud as its own bytes in a form, instead of base64 inside JSON. On an API that does not read forms yet, the version is published without the thumbnail.
