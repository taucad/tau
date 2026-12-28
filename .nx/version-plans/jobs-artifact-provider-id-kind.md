---
jobs: minor
---

`JobProvider.id` and `JobArtifactProvenance.providerId` are a `JobProviderId`. A provider's author still writes the id as plain text in `defineJobProvider`, which parses it.
