Route-key cloud identity W2. `runtime/project-library-commands.ts` now types the project id it hands to `ProjectNaming.generate`, and the private `#projectName` step, as a branded `ProjectId` in place of `string`, so a working-copy route key cannot be passed where the cloud project id is meant. The value passed is the one the create already minted; only its type changed.

The model abstracts naming away and does not distinguish id kinds. The create's lock, journal write, commit and failure paths are unchanged. No action, guard, invariant or verdict of LibraryCatalog.tla changes.

```sha256
f69407b78392ed8e5bbbb15ecb25172aa10c2c4deb8d54efe39899613616c003  apps/libs/project-library/src/runtime/project-library-commands.ts
```
