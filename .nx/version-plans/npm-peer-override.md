---
bundler-core: minor
cli: minor
---

Install resolves peers as npm does, so a project npm installs no longer fails in Tau when an upstream release's peer range lags its own dependency.

- A peer that cannot be met between two packages the project does not list keeps the version already installed and reports the new `peer-override` warning beside the written lock, matching npm's "ERESOLVE overriding peer dependency". A peer declared by a dependency the project lists is still a `peer-conflict` refusal.
- Placement no longer puts a copy in a package's own `node_modules` that changes what that package already resolves: Node resolves a peer from the importing package's folder too, so the old layout could make `npm ci` install a tree whose package loaded the wrong version.
- `packageWarningCodes` is exported: the codes that come with a written lock (`install-script-skipped`, `peer-override`). `tau install` reads it.
